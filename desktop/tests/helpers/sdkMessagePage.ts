/** 对齐 CodeAgent 1.2616.01。游标指向本页边界，翻页请求不含该条。 */
export function sdkMessagePage(
  data: unknown[] = [],
  previous: string | null = null,
  next: string | null = null,
) {
  return { data, cursor: { previous, next } };
}
