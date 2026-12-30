export function downloadText(
  filename: string,
  text: string,
  type = "text/csv;charset=utf-8",
): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 同步 revoke 会在 WebView2 里取消尚未开始的下载（下载 CSV 不生效的
  // 根因）：延迟释放，等下载管理器拿到 Blob 引用
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
