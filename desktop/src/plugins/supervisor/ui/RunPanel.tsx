/** 定时任务交来的一份结果，当成文件在右边看。 */
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { MessageCircleIcon, RefreshIcon } from "../../../shared/ui/icons.tsx";
import type { TaskRun } from "../../scheduledTasks/service.ts";
import { DocPanel } from "./DocPanel.tsx";
import { iconClass } from "./parts.tsx";
import { timeText, useRun, useSupervisor } from "./supervisorHooks.ts";

export function RunPanel({
  run: item,
  name,
}: {
  readonly run: TaskRun;
  readonly name: string;
}) {
  const { scheduledTasks, openRunChat } = useSupervisor();
  const run = useRun();
  const { result, error, status } = item;
  const isStopped = status === "failed" || status === "interrupted";
  return (
    <DocPanel
      name={name}
      note={timeText(item.at)}
      actions={
        <>
          {result && <CopyButton iconOnly size="md" getText={() => result} />}
          {isStopped && (
            <IconButton
              iconSize="compact"
              aria-label="重新运行"
              data-hint="重新运行"
              className={iconClass}
              onClick={() =>
                void run(scheduledTasks.runNow(item.taskId, item.at))
              }
            >
              <RefreshIcon className="ui-icon-14" />
            </IconButton>
          )}
          {item.session && (
            <IconButton
              iconSize="compact"
              aria-label="打开对话"
              data-hint="打开对话"
              className={iconClass}
              onClick={() => void run(openRunChat(item))}
            >
              <MessageCircleIcon className="ui-icon-14" />
            </IconButton>
          )}
        </>
      }
      onClose={() => scheduledTasks.closeRunDetails()}
    >
      {result ? (
        <MarkdownView text={result} />
      ) : (
        <p className="text-ui-base text-ink-soft [overflow-wrap:anywhere]">
          {error ||
            (status === "waiting"
              ? "停在一次授权上，打开对话处理。"
              : status === "running"
                ? "正在运行。"
                : "结果在对话里。")}
        </p>
      )}
    </DocPanel>
  );
}
