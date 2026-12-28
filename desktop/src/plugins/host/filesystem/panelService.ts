import type {
  GitHistoryPage,
  GitHistoryQuery,
  GitInspect,
  GitAction,
  GitReply,
  GitBranch,
  GitChange,
  GitCommit,
  GitDiff,
  GitSnapshot,
} from "../types.ts";
import {
  invoke as defaultInvoke,
  type NativeInvoke,
} from "../adapters/invoke.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import { listen } from "@tauri-apps/api/event";
import { isTauriEnv } from "../adapters/host.ts";
import type {
  DirectoryResult,
  FileEntry,
  FilePreview,
  WatchPath,
} from "../types.ts";

export function guardPanelRequest<T>(
  isExiting: () => boolean,
  request: () => Promise<T>,
): Promise<T> {
  // 退出期间停止面板 RPC，避免进程收尾时再次启动 Git 等程序。
  if (isExiting())
    return Promise.reject(new DOMException("宿主正在退出", "AbortError"));
  return request();
}
export class NativePanelService {
  constructor(private readonly invoke: NativeInvoke = defaultInvoke) {}

  private async call<T>(
    command: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    if (!isTauriEnv()) throw new Error("此功能需要在 desktop 桌面客户端中使用");
    return this.invoke<T>(command, args);
  }

  saveMarkdown(
    path: string,
    expected: string,
    contents: string,
    force: boolean,
  ) {
    return this.call<void>("panel_save_markdown", {
      path,
      expected,
      contents,
      force,
    });
  }

  stat(path: string) {
    return this.call<FileEntry>("panel_stat", { path });
  }

  async directory(path: string, isCurrent = () => true): Promise<DirectoryResult> {
    const entries: FileEntry[] = [];
    let cursor: number | undefined;
    let truncated = false;
    let multiple = false;
    try {
      do {
        if (!isCurrent()) throw new DOMException("目录已切换", "AbortError");
        const page = await this.call<DirectoryResult & { cursor?: number | null }>(
          "panel_directory", { path, paged: true, cursor },
        );
        cursor = page.cursor ?? undefined;
        if (!isCurrent()) throw new DOMException("目录已切换", "AbortError");
        if (cursor !== undefined && !page.entries.length)
          throw new Error("目录游标未前进");
        multiple ||= cursor !== undefined;
        truncated ||= page.truncated;
        for (const entry of page.entries) entries.push(entry);
      } while (cursor !== undefined);
      if (multiple) {
        const keys = new Map(entries.map((entry) => [entry, entry.name.toLowerCase()]));
        entries.sort((a, b) => {
          if (a.directory !== b.directory) return a.directory ? -1 : 1;
          const x = keys.get(a)!;
          const y = keys.get(b)!;
          return x < y ? -1 : x > y ? 1 : 0;
        });
      }
      return { entries, truncated };
    } finally {
      if (cursor !== undefined) {
        await this.invoke("panel_directory", { path, cursor, close: true }).catch(() => {});
      }
    }
  }

  preview(path: string) {
    return this.call<FilePreview>("panel_preview", { path });
  }

  gitGraph(log: string, query: GitHistoryQuery) {
    return this.call<GitHistoryPage>("panel_ssh_git_graph", { log, query });
  }
  gitHistory(project: string, query: GitHistoryQuery) {
    return this.call<GitHistoryPage>("panel_git_history", { project, query });
  }
  gitInspect(project: string, request: GitInspect) {
    return this.call<string>("panel_git_inspect", { project, request });
  }
  gitAction(project: string, action: GitAction) {
    return this.call<GitReply>("panel_git_action", { project, action });
  }

  gitBranches(project: string) {
    return this.call<readonly GitBranch[]>("panel_git_branches", { project });
  }

  gitStatus(project: string) {
    return this.call<GitSnapshot>("panel_git_status", { project });
  }

  gitCommitsSince(project: string, since: string, limit: number) {
    return this.call<readonly GitCommit[]>("panel_git_commits_since", {
      project,
      since,
      limit,
    });
  }

  gitDiff(project: string, change: GitChange) {
    return this.call<GitDiff>("panel_git_diff", { project, change });
  }

  async watch(
    paths: WatchPath[],
    changed: () => void,
    failed: (error: string) => void,
    isExiting: () => boolean,
  ): Promise<() => void | Promise<void>> {
    if (isExiting()) return () => {};
    let id: number | null = null;
    const unlisten = await listen<{ id: number; error: string | null }>(
      "aaw://panel-files-changed",
      ({ payload }) => {
        if (payload.id !== id) return;
        if (payload.error) failed(payload.error);
        else changed();
      },
    );
    try {
      if (isExiting()) {
        unlisten();
        return () => {};
      }
      id = await this.call<number>("panel_watch", { paths });
    } catch (error) {
      unlisten();
      throw error;
    }
    const watchId = id;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      unlisten();
      return this.invoke<void>("panel_unwatch", { id: watchId }).catch(
        (error: unknown) => failed(describeUnknownError(error)),
      );
    };
  }
}

const standalone = new NativePanelService();
export const panelService = {
  saveMarkdown: (...args: Parameters<NativePanelService["saveMarkdown"]>) =>
    standalone.saveMarkdown(...args),
  stat: (path: string) => standalone.stat(path),
  directory: (...args: Parameters<NativePanelService["directory"]>) => standalone.directory(...args),
  preview: (path: string) => standalone.preview(path),
  gitGraph: (log: string, query: GitHistoryQuery) =>
    standalone.gitGraph(log, query),
  gitHistory: (project: string, query: GitHistoryQuery) =>
    standalone.gitHistory(project, query),
  gitInspect: (project: string, request: GitInspect) =>
    standalone.gitInspect(project, request),
  gitAction: (project: string, action: GitAction) =>
    standalone.gitAction(project, action),
  gitBranches: (project: string) => standalone.gitBranches(project),
  gitStatus: (project: string) => standalone.gitStatus(project),
  gitDiff: (project: string, change: GitChange) =>
    standalone.gitDiff(project, change),
  gitCommitsSince: (project: string, since: string, limit: number) =>
    standalone.gitCommitsSince(project, since, limit),
  watch: (...args: Parameters<NativePanelService["watch"]>) =>
    standalone.watch(...args),
};
