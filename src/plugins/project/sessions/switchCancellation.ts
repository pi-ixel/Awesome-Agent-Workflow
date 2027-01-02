export const SWITCH_CANCELLED = "已取消切换";

/**
 * 切换在提交前的等待都可被用户取消。被取消的任务继续在后台结束，
 * onAbandoned 收到它以便清理迟到的结果。
 */
export function untilCancelled<T>(
  task: Promise<T>,
  signal: AbortSignal | undefined,
  onAbandoned?: (task: Promise<T>) => void,
): Promise<T> {
  if (!signal) return task;
  if (signal.aborted) {
    onAbandoned?.(task);
    return Promise.reject(new Error(SWITCH_CANCELLED));
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      onAbandoned?.(task);
      reject(new Error(SWITCH_CANCELLED));
    };
    signal.addEventListener("abort", abort, { once: true });
    task.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
