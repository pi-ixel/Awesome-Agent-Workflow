import { useState } from "react";
import { describeUnknownError } from "../../../shared/errors.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../shared/ui/TreeMotion.tsx";
import { ChevronRightIcon, ForkArrowIcon } from "../../../shared/ui/icons.tsx";
import type { SessionSummary } from "../sessions/indexTypes.ts";
import { useProject } from "./bindings/projectView.tsx";

/** 子会话可能来自后台任务。先按原生 ID 打开核对，用户确认以后才进入普通会话列表。 */
export function SessionChildren({
  path,
  agentKey,
  parent,
  activeIds,
}: {
  readonly path: string;
  readonly agentKey: string;
  readonly parent: SessionSummary;
  readonly activeIds: readonly string[];
}) {
  const sessions = useProject()?.sessions;
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string>();
  const [isSaving, setSaving] = useState(false);
  const { pendingFork, children = [] } = parent;
  const known = pendingFork?.sessionId;
  if (!sessions || (!pendingFork && !children.length)) return null;
  const review = async (childId?: string) => {
    if (!sessions.reviewFork || isSaving) return;
    setSaving(true);
    setError(undefined);
    try {
      await sessions.reviewFork(
        { workspacePath: path, agentKey, sessionId: parent.id },
        childId,
      );
    } catch (reason) {
      setError(describeUnknownError(reason));
    } finally {
      setSaving(false);
    }
  };
  const open = (id: string) => {
    setError(undefined);
    void sessions
      .openSessionFromEntry(path, id)
      .catch((reason: unknown) => setError(describeUnknownError(reason)));
  };
  return (
    <li className="ml-5 min-w-0 text-ui-sm text-ink-subtle">
      {known && (
        <NavigationRow
          layout="tree"
          aria-label={`重新打开分支 ${known}`}
          data-hint={known}
          onClick={() => open(known)}
        >
          <ForkArrowIcon className="ui-icon-14 shrink-0" />
          重新打开已创建的分支
        </NavigationRow>
      )}
      {(!known || children.length > 0) && (
        <NavigationRow
          layout="tree"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronRightIcon
            className={`ui-icon-14 shrink-0 ${treeChevronClass} ${expanded ? "rotate-90" : ""}`}
          />
          {pendingFork && !known ? "分支待核对" : "子会话"}
          <span className="text-ui-xs tabular-nums text-ink-mute">
            {children.length}
          </span>
        </NavigationRow>
      )}
      <TreeBranch open={expanded}>
        <div className="ml-2 border-l border-line pl-2">
          {pendingFork && !known && (
            <p className="py-1">
              创建结果未知。请打开候选会话核对历史，确认后再标为分支。
            </p>
          )}
          <ul>
            {children.map((child) => {
              const isActive = activeIds.includes(child.id);
              return (
                <li key={child.id}>
                  <NavigationRow
                    layout="tree"
                    aria-label={`打开 ${child.title} ${child.id}`}
                    aria-current={isActive ? "page" : undefined}
                    data-hint={child.id}
                    onClick={() => open(child.id)}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-ink">
                        {child.title}
                      </span>
                      <span className="block truncate font-mono text-ui-xs">
                        {child.id}
                      </span>
                    </span>
                  </NavigationRow>
                  {isActive && sessions.reviewFork && !known && (
                    <ActionButton
                      tone="secondary"
                      size="compact"
                      disabled={isSaving}
                      onClick={() => void review(child.id)}
                    >
                      确认是分支
                    </ActionButton>
                  )}
                  {child.children?.length || child.pendingFork ? (
                    <ul>
                      <SessionChildren
                        path={path}
                        agentKey={agentKey}
                        parent={child}
                        activeIds={activeIds}
                      />
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {pendingFork && !known && (
            <div className="flex flex-wrap gap-1 py-1">
              <ActionButton
                tone="secondary"
                size="compact"
                onClick={() => void sessions.preloadSessionList(path, true)}
              >
                刷新候选
              </ActionButton>
              {sessions.reviewFork && (
                <ActionButton
                  tone="ghost"
                  size="compact"
                  disabled={isSaving}
                  onClick={() => void review()}
                >
                  已核对，无匹配
                </ActionButton>
              )}
            </div>
          )}
        </div>
      </TreeBranch>
      {error && (
        <p role="alert" className="text-danger-ink">
          {error}
        </p>
      )}
    </li>
  );
}
