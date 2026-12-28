import { nativeEditorTools } from "./nativeEditorTools.ts";
import { navigationScope } from "./codeNavigation.ts";
import { createEditorRecovery } from "./editorRecovery.ts";
import { dialogHost } from "../window/dialogs.ts";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type {
  DocumentFileHost,
  TextChunk,
  FileSearchPage,
  RemoteDocumentFileProvider,
} from "../types.ts";
import { isTauriEnv } from "../adapters/host.ts";
import {
  invoke as defaultInvoke,
  type NativeInvoke,
} from "../adapters/invoke.ts";
import { guardPanelRequest, panelService } from "./panelService.ts";
import { devBridgePost } from "../dev/bridgeClient.ts";
import {
  isRemoteProjectPath,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";

export function createDocumentFileHost(
  isExiting: () => boolean,
  panel: Pick<
    typeof panelService,
    "stat" | "directory" | "preview" | "saveMarkdown" | "watch"
  > &
    Partial<typeof panelService> = panelService,
  invoke: NativeInvoke = defaultInvoke,
  getRemoteProvider: () => RemoteDocumentFileProvider | undefined = () =>
    undefined,
): DocumentFileHost {
  const rules = <T,>(project: string, path: string, kind: "config" | "exclusions") =>
    guardPanelRequest(isExiting, async () => {
      if (isRemoteProjectPath(project) || isRemoteProjectPath(path))
        throw new Error("仅支持读取本地项目规则");
      return invoke<T>("editor_rules", { project, path, kind });
    });
  const requireRemote = (): RemoteDocumentFileProvider => {
    const provider = getRemoteProvider();
    if (!provider) {
      throw new Error("远程项目文件服务尚未就绪");
    }
    return provider;
  };
  const textWindow: DocumentFileHost["textWindow"] = isTauriEnv()
    ? (path, action) =>
        guardPanelRequest(isExiting, async () => {
          const remote =
            isRemoteProjectPath(path) &&
            (action.op === "read" || action.op === "begin")
              ? await requireRemote().resolveBinarySource?.(path)
              : null;
          if (isRemoteProjectPath(path) && remote === undefined)
            throw new Error("远程文件服务不可用");
          try {
            return await invoke<TextChunk | null>("panel_window", {
              path,
              remote,
              action,
            });
          } catch (error) {
            // 开发模式前端热更新时，旧进程可能还没有分段命令。仅初次探测可退回普通预览。
            const message =
              error instanceof Error ? error.message : String(error);
            if (
              action.op === "read" &&
              action.offset === 0 &&
              message === "Command panel_window not found"
            )
              return null;
            throw error;
          }
        })
    : undefined;
  const scope = isTauriEnv() ? navigationScope(invoke) : undefined;
  return {
    textWindow,
    recovery: isTauriEnv() ? createEditorRecovery(invoke) : undefined,
    navigationScope: scope,
    editorTools: scope && nativeEditorTools(scope, invoke, isExiting),
    saveWindowCopy:
      textWindow &&
      (async (path) => {
        const destination = await dialogHost.saveFile({
          filters: [],
          defaultPath: path.split(/[\\/]/).at(-1) ?? "copy.txt",
        });
        if (!destination) return false;
        await textWindow(path, { op: "save", destination });
        return true;
      }),
    fileClipboard: isTauriEnv()
      ? {
          read: () => invoke("read_file_clipboard"),
          write: (reference, path) =>
            invoke("write_file_clipboard", { reference, path }),
          listenDrop: (receive) =>
            getCurrentWebview().onDragDropEvent(({ payload }) => {
              if (payload.type !== "drop") return;
              const scale = window.devicePixelRatio;
              receive({
                paths: payload.paths,
                x: payload.position.x / scale,
                y: payload.position.y / scale,
              });
            }),
        }
      : undefined,
    assetUrl: (path) =>
      isRemoteProjectPath(path)
        ? undefined
        : isTauriEnv()
          ? convertFileSrc(path)
          : undefined,
    openInFileManager: (path, action) =>
      guardPanelRequest(isExiting, () => {
        if (isRemoteProjectPath(path)) {
          return Promise.reject(
            new Error("远端项目文件暂不支持在本地文件管理器中打开"),
          );
        }
        if (!isTauriEnv())
          return Promise.reject(
            new Error("此功能需要在 desktop 桌面客户端中使用"),
          );
        return invoke<void>("panel_open_file_manager", { path, action });
      }),
    stat: (path) =>
      guardPanelRequest(isExiting, () =>
        isRemoteProjectPath(path)
          ? requireRemote().stat(path)
          : panel.stat(path),
      ),
    directory: (path, isCurrent) =>
      guardPanelRequest(isExiting, () =>
        isRemoteProjectPath(path)
          ? requireRemote().directory(path)
          : isCurrent
            ? panel.directory(path, () => !isExiting() && isCurrent())
            : panel.directory(path),
      ),
    openFileSearch: isTauriEnv()
      ? (path) =>
          guardPanelRequest(isExiting, async () => {
            if (isRemoteProjectPath(path))
              throw new Error("远端目录不能启动本地文件搜索");
            const id = await invoke<number>("panel_file_search_start", {
              path: projectFolderPath(path),
            });
            return {
              page: (query, cursor) =>
                guardPanelRequest(isExiting, () =>
                  invoke<FileSearchPage>("panel_file_search_page", {
                    id,
                    query,
                    cursor,
                  }),
                ),
              close: () => invoke<void>("panel_file_search_stop", { id }),
            };
          })
      : undefined,
    preview: (path) =>
      guardPanelRequest(isExiting, () =>
        isRemoteProjectPath(path)
          ? requireRemote().preview(path)
          : panel.preview(path),
      ),
    editorConfig: !isTauriEnv() ? undefined : (project, path) => rules(project, path, "config"),
    editorExclusions: !isTauriEnv() ? undefined : (project, path) => rules(project, path, "exclusions"),
    saveText: !isTauriEnv() ? undefined : (root, path, expected, contents) =>
      guardPanelRequest(isExiting, async () => {
        if (isRemoteProjectPath(path) || isRemoteProjectPath(root)) {
          throw new Error("远端服务尚未提供文本写入授权，已保留修改");
        }
        return invoke<void>("panel_save_text", {
          root,
          path,
          expected,
          contents,
        });
      }),
    saveMarkdown: (path, expected, contents, force) =>
      guardPanelRequest(isExiting, () => {
        if (isRemoteProjectPath(path)) {
          const remote = requireRemote();
          if (!remote.saveMarkdown) {
            return Promise.reject(
              new Error("远端项目当前为只读浏览模式，暂不支持直接保存"),
            );
          }
          return remote.saveMarkdown(path, expected, contents, force);
        }
        return panel.saveMarkdown(path, expected, contents, force);
      }),
    watch: (paths, changed, failed) => {
      if (paths.some((item) => isRemoteProjectPath(item.path))) {
        // 远端项目首版通过手动刷新发现外部变更，不启用本地文件系统 watch。
        return Promise.resolve(() => {});
      }
      return panel.watch(paths, changed, failed, isExiting);
    },
    async listWorkspaceFiles(root) {
      if (isExiting()) return null;
      if (isRemoteProjectPath(root)) {
        const provider = getRemoteProvider();
        return provider ? provider.listWorkspaceFiles(root) : null;
      }
      if (isTauriEnv()) {
        const paths = await invoke<unknown>("list_workspace_files", { root });
        return Array.isArray(paths)
          ? paths.filter((path): path is string => typeof path === "string")
          : [];
      }
      if (import.meta.env.DEV && !import.meta.env.VITEST) {
        const { paths } = await devBridgePost<{ paths?: unknown }>(
          "/list-workspace-files",
          { root },
        );
        return Array.isArray(paths)
          ? paths.filter((path): path is string => typeof path === "string")
          : [];
      }
      return null;
    },
  };
}
