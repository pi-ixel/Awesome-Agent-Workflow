import type { TraceStatus } from "../model/index.ts";

const labels = {
  success: ["✓", "成功", "text-ok-ink"],
  failed: ["×", "失败", "text-danger-ink"],
  running: ["●", "运行中", "text-info-ink"],
  cancelled: ["−", "已取消", "text-ink-mute"],
  unknown: ["○", "未见结果", "text-ink-mute"],
} as const;
export function statusText(status: TraceStatus) {
  return labels[status][1];
}
export function StatusLabel({
  status,
  compact = false,
}: {
  status: TraceStatus;
  compact?: boolean;
}) {
  const [icon, label, color] = labels[status];
  return (
    <span className={color}>
      <span aria-hidden="true">{icon} </span>
      <span className={compact ? "sr-only" : undefined}>{label}</span>
    </span>
  );
}
