/** 今天过什么节：按本地日期算，跨过午夜、窗口回到前台时重新看一次。 */
import type { FestivalId } from "../types.ts";

/** 起止都含当天，可以跨年。 */
const festivals: readonly {
  readonly id: FestivalId;
  readonly from: readonly [month: number, day: number];
  readonly to: readonly [month: number, day: number];
}[] = [
  { id: "christmas", from: [12, 20], to: [12, 27] },
  { id: "new-year", from: [12, 31], to: [1, 1] },
];

const dayOf = ([month, day]: readonly [number, number]) => month * 100 + day;

export function festivalOn(date: Date): FestivalId | null {
  const today = dayOf([date.getMonth() + 1, date.getDate()]);
  const found = festivals.find(({ from, to }) => {
    const [start, end] = [dayOf(from), dayOf(to)];
    return start <= end
      ? today >= start && today <= end
      : today >= start || today <= end;
  });
  return found?.id ?? null;
}

/** 到明天零点过一秒还有多久。 */
export function untilTomorrow(now: Date): number {
  const tomorrow = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    1,
  );
  return tomorrow.getTime() - now.getTime();
}

export function createCalendar() {
  return {
    current: () => festivalOn(new Date()),
    /** 马上告知一次现在的节日，之后变了再告知。 */
    watch(listener: (festival: FestivalId | null) => void): () => void {
      let known: FestivalId | null | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const check = () => {
        const now = new Date();
        clearTimeout(timer);
        timer = setTimeout(check, untilTomorrow(now));
        const festival = festivalOn(now);
        if (festival === known) return;
        known = festival;
        listener(festival);
      };
      // 电脑睡过一夜时定时器不准，回来时补看。
      document.addEventListener("visibilitychange", check);
      window.addEventListener("focus", check);
      check();
      return () => {
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", check);
        window.removeEventListener("focus", check);
      };
    },
  };
}
