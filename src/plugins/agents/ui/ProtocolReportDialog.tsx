import { useMemo } from "react";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { Badge, Spinner } from "../../../shared/ui/controls.tsx";
import { ActivityIcon, XIcon } from "../../../shared/ui/icons.tsx";
import type { AgentProbeResult } from "../probe/types.ts";
import {
  deriveProtocolChecks,
  reportSummary,
  type CheckStatus,
} from "./protocolChecks.ts";

const toneOf = (status: CheckStatus) =>
  status === "unobserved" ? "neutral" : status;

/** 协议自检报告：最近一次自检的完整检查表，要看时才打开；深度探查在此发起。 */
export function ProtocolReportDialog({
  result,
  step,
  canProbe,
  onDeepProbe,
  onClose,
}: {
  readonly result: AgentProbeResult;
  /** 正在探查这个 Agent 时的当前步骤。 */
  readonly step: string | null;
  readonly canProbe: boolean;
  readonly onDeepProbe: () => void;
  readonly onClose: () => void;
}) {
  const groups = useMemo(() => deriveProtocolChecks(result), [result]);
  return (
    <ModalShell label="协议自检报告" size="form" onDismiss={onClose}>
      <header className="flex items-start gap-1 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-ui-base font-semibold text-ink">
            {result.agentLabel} 自检报告
          </h2>
          <div className="mt-1 text-ui-caption text-ink-mute">
            {result.depth === "deep" ? "深度探查 · " : ""}
            {reportSummary(result)}
          </div>
        </div>
        {step ? (
          <span className="flex min-h-8 items-center gap-1.5 text-xs text-ink-faint">
            <Spinner className="ui-icon-12" />
            {step}
          </span>
        ) : null}
        <IconButton
          iconSize="dialog"
          aria-label="深度探查"
          data-hint="深度探查：和它真实对话两轮，坐实「待验证」的行（消耗两次模型调用）"
          disabled={!canProbe}
          onClick={onDeepProbe}
        >
          <ActivityIcon className="ui-icon-16" />
        </IconButton>
        <IconButton iconSize="dialog" aria-label="关闭" onClick={onClose}>
          <XIcon className="ui-icon-16" />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        {groups.map((group) => (
          <section key={group.key} aria-label={group.title}>
            <h3 className="pt-4 pb-1.5 text-sm font-medium text-ink">
              {group.title}
            </h3>
            {group.rows.map((row) => (
              <div key={row.key} className="py-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={toneOf(row.status)}>{row.badge}</Badge>
                  <span className="text-sm text-ink">{row.label}</span>
                </div>
                {row.detail ? (
                  <p className="mt-1 pl-1 text-xs text-ink-mute">
                    {row.detail}
                  </p>
                ) : null}
                {row.impact ? (
                  <p className="mt-0.5 pl-1 text-xs text-warn-ink">
                    影响：{row.impact}
                  </p>
                ) : null}
              </div>
            ))}
          </section>
        ))}
      </div>
    </ModalShell>
  );
}
