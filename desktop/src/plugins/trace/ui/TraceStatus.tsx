import type { TraceStatus } from "../model/index.ts";

const labels = {
  success: ["✓", "成功", "text-ok-ink"],
  failed: ["×", "失败", "text-danger-ink"],
  running: ["●", "运行中", "text-info-ink"],
  cancelled: ["−", "已取消", "text-ink-mute"],
  unknown: ["○", "未见结果", "text-ink-mute"],
} as const;
export function StatusLabel({ status }: { status: TraceStatus }) {
  const [icon, label, color] = labels[status];
  return (
    <span className={color}>
      <span aria-hidden="true">{icon} </span>
      {label}
    </span>
  );
}
