/** 会话状态标记：与项目侧栏会话行同形同义。 */
import { Badge, Spinner, StatusDot } from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import type { LinkStatus } from "../board/sessionStatus.ts";

const statusText: Readonly<Record<LinkStatus, string>> = {
  running: "运行中",
  waiting: "待处理",
  failed: "失败",
  unread: "已完成，未查看",
  cancelled: "已停止",
};

export function LinkStatusMark({
  status,
}: {
  readonly status: LinkStatus | null;
}) {
  switch (status) {
    case "running":
      return (
        <span
          role="img"
          aria-label={statusText.running}
          {...hintTooltipProps(statusText.running)}
          className="flex ui-icon-14 shrink-0 items-center justify-center"
        >
          <Spinner className="ui-icon-14 text-ink-mute" />
        </span>
      );
    case "waiting":
      return (
        <Badge tone="ok" compact>
          {statusText.waiting}
        </Badge>
      );
    case "failed":
      return (
        <StatusDot
          tone="danger"
          label={statusText.failed}
          hint={statusText.failed}
        />
      );
    case "unread":
      return (
        <StatusDot
          tone="info"
          label={statusText.unread}
          hint={statusText.unread}
          className="ui-icon-7"
        />
      );
    case "cancelled":
      return (
        <span className="shrink-0 text-ui-caption text-ink-mute">
          {statusText.cancelled}
        </span>
      );
    default:
      return null;
  }
}
