import { useProjectView } from "./bindings/projectView.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import {
  useWorkspaceService,
  useWorkspaceValue,
} from "./bindings/workspaceView.ts";
import {
  useConversation,
  useSessionValue,
} from "./bindings/conversationView.ts";
import { ConversationDocumentContext } from "../conversation/ui/documentView.ts";
import { useContext, useState } from "react";
import {
  insidePath,
  normalizePath,
  parseRemoteProjectPath,
  projectFolderPath,
  resolveFileReference,
  workspaceTargetPath,
} from "../../../shared/panelPaths.ts";
import { formatCopyablePath } from "../../../shared/workspaceText.ts";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { describeUnknownError } from "../../../shared/errors.ts";

export function FilePathButton({
  path,
  line,
  label,
}: {
  path: string;
  line?: number;
  label?: string;
}) {
  const navigation = useProjectView()?.navigation;
  const context = useContext(ConversationDocumentContext);
  const workspace = useWorkspaceService(),
    session = useConversation()?.session;
  const project = useWorkspaceValue((s) => s.activePath);
  const cwd = useSessionValue((s) => s.workingDirectory);
  const id = useSessionValue((s) => s.activeSessionId ?? s.openingSessionId);
  const agent = useSessionValue((s) => s.agentKey);
  const { menu, open, dismiss } = useMenuController();
  const [error, setError] = useState<string | null>(null);
  const root = project && cwd && insidePath(project, cwd) ? cwd : project;
  const ref =
    project && root ? resolveFileReference(project, path, root) : null;
  const target = project && ref ? workspaceTargetPath(project, ref.path) : null;
  const display = target ? formatCopyablePath(target) : path;
  const current = () => {
    const s = session?.getState();
    return (
      workspace?.getState().activePath === project &&
      (!s ||
        ((s.activeSessionId ?? s.openingSessionId) === id &&
          s.agentKey === agent &&
          s.workingDirectory === cwd))
    );
  };
  function fail(e: unknown) {
    const message = describeUnknownError(e);
    if (context?.showToast) context.showToast({ message, variant: "warn" });
    else setError(message);
  }
  async function navigate(anchor: HTMLElement, tree = false) {
    if (!target || !project || !context?.openPath || !current()) return;
    setError(null);
    try {
      const opened = await context.openPath(
        project,
        target,
        line ?? ref?.line,
        current,
        { anchor, root: cwd && insidePath(cwd, target) ? cwd : undefined },
      );
      if (opened && tree && current()) navigation?.openFiles(project);
    } catch (e) {
      if (current()) fail(e);
    }
  }
  function copy(text: string) {
    async function write() {
      try {
        await navigator.clipboard.writeText(text);
        context?.showToast?.({ message: "已复制", variant: "ok" });
      } catch (e) {
        fail(e);
      }
    }
    return () => void write();
  }
  const dot = label?.lastIndexOf(".") ?? -1;
  return (
    <span className="min-w-0">
      <TextLink
        disabled={!label && (!target || !context?.openPath)}
        data-hint={display}
        className={
          label
            ? "inline-flex! max-w-full items-center text-inherit!"
            : "max-w-full truncate"
        }
        onClick={(e) => void navigate(e.currentTarget)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const inside = project && target && insidePath(project, target);
          const manager = context?.fileReferences?.openInFileManager;
          const anchor = e.currentTarget;
          open(
            "tool-file",
            label ?? display,
            [
              { id: "path", label: "复制文件路径", onSelect: copy(display) },
              ...(inside && project && target
                ? [
                    {
                      id: "relative",
                      label: "复制相对路径",
                      onSelect: copy(
                        normalizePath(target).slice(
                          normalizePath(projectFolderPath(project)).replace(
                            /\/$/,
                            "",
                          ).length + 1,
                        ),
                      ),
                    },
                  ]
                : []),
              ...(target
                ? [
                    {
                      id: "name",
                      label: "复制文件名",
                      onSelect: copy(normalizePath(target).split("/").pop()!),
                    },
                  ]
                : []),
              ...(inside && navigation && context?.openPath
                ? [
                    {
                      id: "tree",
                      label: "在文件树中定位",
                      onSelect: () => void navigate(anchor, true),
                    },
                  ]
                : []),
              ...(manager && target && !parseRemoteProjectPath(target)
                ? [
                    {
                      id: "reveal",
                      label: "在系统文件管理器中显示",
                      onSelect: () => {
                        if (current())
                          void manager(target, "reveal").catch(fail);
                      },
                    },
                  ]
                : []),
            ],
            e.clientX || e.clientY
              ? { x: e.clientX, y: e.clientY, side: "bottom" }
              : { trigger: anchor },
          );
        }}
      >
        {label ? (
          <>
            <span className="truncate">
              {dot > 0 ? label.slice(0, dot) : label}
            </span>
            {dot > 0 && label.slice(dot)}
          </>
        ) : (
          path
        )}
        {!label && line !== undefined ? `:${line}` : ""}
      </TextLink>
      {menu && (
        <ContextMenu
          entries={menu.entries}
          placement={menu.placement}
          trigger={menu.trigger}
          label={menu.label}
          closing={menu.closing}
          onDismiss={dismiss}
        />
      )}
      {error && (
        <span role="alert" className="block text-danger-ink">
          {error}
        </span>
      )}
    </span>
  );
}
