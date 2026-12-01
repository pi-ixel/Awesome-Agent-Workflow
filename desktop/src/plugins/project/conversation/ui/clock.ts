/** 回合头「已工作」行的长耗时格式（对齐 ZCode）：`X 小时 Y 分` / `X 分 Y 秒` / `X 秒`。 */
export function formatWorkDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  if (minutes > 0) return `${minutes} 分 ${seconds} 秒`;
  return `${seconds} 秒`;
}

/** 时间戳按本地时区显示完整日期。悬浮提示显示秒，动作行显示到分钟。 */
export function formatClock(
  input: string | number | null,
  withSeconds = true,
): string | null {
  const date =
    typeof input === "number"
      ? new Date(input)
      : input !== null && input.length > 0
        ? new Date(input)
        : null;
  if (date === null || Number.isNaN(date.getTime())) {
    return null;
  }
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const clock = `${year}-${month}-${day} ${hh}:${mm}`;
  if (!withSeconds) return clock;
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${clock}:${ss}`;
}
