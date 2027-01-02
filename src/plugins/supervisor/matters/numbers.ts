/** 接着用过的最大编号往下排：原来有 c1 到 c8，新的就是 c9。 */
export const nextNumber = (ids: readonly string[]) =>
  1 + Math.max(0, ...ids.map((id) => Number(/\d+$/.exec(id)?.[0] ?? 0)));
