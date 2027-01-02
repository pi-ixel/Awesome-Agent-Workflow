/**
 * 一件事按发生的时间排在第几项后面：开始时间不晚于它的最后一项；-1 是排在最前。
 * times 是各项开始的时间，不知道的为 0，不拿来比；都不知道时排在最后。
 */
export function placeByTime(times: readonly number[], at: number): number {
  const before = times.reduce(
    (found, time, index) => (time > 0 && time <= at ? index : found),
    -1,
  );
  if (before >= 0) return before;
  const after = times.findIndex((time) => time > at);
  return after >= 0 ? after - 1 : times.length - 1;
}
