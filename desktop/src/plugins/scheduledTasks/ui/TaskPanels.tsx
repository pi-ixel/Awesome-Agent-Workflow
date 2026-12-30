/** 任务页右侧：让 AI 修改脚本，或看监听日志。 */
import { useEffect } from "react";
import { useStore } from "zustand";
import type { TriggerLogLine } from "../../../contracts/taskTriggers/types.ts";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { SparklesIcon, XIcon } from "../../../shared/ui/icons.tsx";
import type { ProjectService } from "../../project/service.ts";
import type { ScriptAssistant } from "../events/scriptAssistant.ts";
import { formatTime } from "./taskText.ts";

const panel = "flex w-[420px] max-w-[45%] shrink-0 flex-col border-l border-line bg-surface";

const CloseButton = ({ label, onClose }: { readonly label: string; readonly onClose: () => void }) => (
  <IconButton iconSize="compact" aria-label={label} data-hint="收起" onClick={onClose}><XIcon className="ui-icon-14" /></IconButton>
);

export function LogPanel({ log, onClose }: { readonly log: readonly TriggerLogLine[]; readonly onClose: () => void }) {
  return (
    <aside className={panel} aria-label="监听日志">
      <header className="flex min-h-10 shrink-0 items-center justify-between border-b border-line px-4">
        <span className="text-ui-sm font-medium text-ink">监听日志</span>
        <CloseButton label="收起日志" onClose={onClose} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-ui-sm">
        {log.length ? (
          <ol className="grid gap-1.5">
            {[...log].reverse().map((line, index) => (
              <li key={`${line.at}-${index}`} className="flex gap-3">
                <time className="shrink-0 text-ink-mute tabular-nums">{formatTime(line.at)}</time>
                <span className={`min-w-0 wrap-anywhere ${line.tone === "error" ? "text-danger-ink" : line.tone === "event" ? "font-medium text-ink" : "text-ink-soft"}`}>{line.text}</span>
              </li>
            ))}
          </ol>
        ) : <p className="text-ink-mute">这次启动后还没有监听过</p>}
      </div>
    </aside>
  );
}

export function ScriptPanel({ taskId, assistant, project, onClose }: {
  readonly taskId: string;
  readonly assistant: ScriptAssistant;
  readonly project: ProjectService;
  readonly onClose: () => void;
}) {
  const session = useStore(assistant.store, (state) => state.session?.taskId === taskId ? state.session : null);
  const error = useStore(assistant.store, (state) => state.error);
  useEffect(() => { void assistant.open(taskId).catch(() => {}); }, [assistant, taskId]);
  const { EmbeddedView } = project.conversation;
  return (
    <aside className={panel} aria-label="让 AI 修改脚本">
      {error && <Callout tone="danger" title={error} className="m-3" />}
      {session?.target && EmbeddedView ? (
        <EmbeddedView
          target={session.target}
          header={<span className="inline-flex items-center gap-1.5 text-ui-sm font-medium text-ink"><SparklesIcon className="ui-icon-14 text-accent-ink" />让 AI 写脚本</span>}
          headerActions={<CloseButton label="收起 AI" onClose={onClose} />}
          runningText="正在写…"
          emptyText="想怎么改？比如只看某个发件人、换一个来源、改成每 30 分钟一次。"
          placeholder="描述要改的地方"
          onSend={assistant.send}
        />
      ) : (
        <>
          <header className="flex min-h-10 shrink-0 items-center justify-end px-4"><CloseButton label="收起 AI" onClose={onClose} /></header>
          {!error && <div className="grid flex-1 place-items-center"><Spinner className="ui-icon-16" /></div>}
        </>
      )}
    </aside>
  );
}
