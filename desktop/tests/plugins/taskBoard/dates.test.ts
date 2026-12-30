import { describe, expect, it } from "vitest";
import {
  addDays,
  dateRangeText,
  daysBetween,
  dueMark,
  dueMarkText,
  isDateKey,
  monthWeeks,
  moveDueTo,
  normalizeDates,
  shiftDates,
  startOfWeek,
  weekSegments,
} from "../../../src/plugins/taskBoard/board/dates.ts";
import type { BoardTask } from "../../../src/plugins/taskBoard/board/state.ts";

const task = (
  id: string,
  startDate: string | null,
  dueDate: string | null,
  column: BoardTask["column"] = "todo",
): BoardTask => ({
  id,
  title: id,
  notes: "",
  column,
  order: 0,
  project: null,
  sessions: [],
  startDate,
  dueDate,
  createdAt: 0,
  updatedAt: 0,
});

describe("日期计算", () => {
  it("只认真实存在的日期，跨月跨年加减天数", () => {
    expect(isDateKey("2026-12-02")).toBe(true);
    expect(isDateKey("2026-02-30")).toBe(false);
    expect(isDateKey("2026-1-2")).toBe(false);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
    // 夏令时切换的那一周也按整天算。
    expect(daysBetween("2026-03-27", "2026-03-30")).toBe(3);
  });

  it("周从周一开始，月视图覆盖整月", () => {
    expect(startOfWeek("2026-12-06")).toBe("2026-11-30");
    expect(startOfWeek("2026-11-30")).toBe("2026-11-30");
    expect(monthWeeks("2026-12-15")).toEqual([
      "2026-11-30",
      "2026-12-07",
      "2026-12-14",
      "2026-12-21",
      "2026-12-28",
    ]);
    // 2027 年 2 月 1 日是周一，正好四周。
    expect(monthWeeks("2027-02-10")).toHaveLength(4);
  });

  it("规整起止：同一天只记截止日，开始晚于截止时按指定一方为准", () => {
    expect(normalizeDates("2026-12-01", null)).toEqual({
      startDate: null,
      dueDate: null,
    });
    expect(normalizeDates("2026-12-05", "2026-12-05").startDate).toBeNull();
    expect(normalizeDates("2026-12-09", "2026-12-05", "start")).toEqual({
      startDate: null,
      dueDate: "2026-12-09",
    });
    expect(normalizeDates("2026-12-09", "2026-12-05", "due")).toEqual({
      startDate: null,
      dueDate: "2026-12-05",
    });
  });

  it("平移与改截止日时保持天数", () => {
    const range = { startDate: "2026-12-01", dueDate: "2026-12-04" };
    expect(shiftDates(range, 7)).toEqual({
      startDate: "2026-12-08",
      dueDate: "2026-12-11",
    });
    expect(moveDueTo(range, "2026-12-02")).toEqual({
      startDate: "2026-11-29",
      dueDate: "2026-12-02",
    });
    expect(moveDueTo({ startDate: null, dueDate: null }, "2026-12-02")).toEqual(
      { startDate: null, dueDate: "2026-12-02" },
    );
  });

  it("到期提示：逾期、今天、明天；已完成和更远的不提示", () => {
    const today = "2026-12-02";
    const text = (due: string, column: BoardTask["column"] = "todo") => {
      const mark = dueMark({ column, dueDate: due }, today);
      return mark ? dueMarkText(mark) : null;
    };
    expect(text("2026-11-29")).toBe("逾期 3 天");
    expect(text("2026-12-02")).toBe("今天到期");
    expect(text("2026-12-03")).toBe("明天到期");
    expect(text("2026-12-04")).toBeNull();
    expect(text("2026-11-29", "done")).toBeNull();
    expect(
      dateRangeText({ startDate: "2026-12-30", dueDate: "2027-01-03" }, today),
    ).toBe("12月30日 – 2027年1月3日");
  });

  it("一周的横条：放不下时先保住有到期提示的，已完成的排最后", () => {
    const week = "2026-11-30";
    const segments = weekSegments(
      [
        task("long", "2026-11-20", "2026-12-20"),
        task("done", "2026-11-30", "2026-12-02", "done"),
        task("today", null, "2026-12-02"),
        task("later", "2026-12-04", "2026-12-05"),
        task("unscheduled", null, null),
        task("next-week", null, "2026-12-08"),
      ],
      week,
      "2026-12-02",
    );
    const byId = Object.fromEntries(
      segments.map((segment) => [segment.task.id, segment]),
    );
    expect(Object.keys(byId).sort()).toEqual(
      ["done", "later", "long", "today"].sort(),
    );
    expect(byId.today).toMatchObject({ from: 2, to: 2, lane: 0 });
    expect(byId.long).toMatchObject({
      from: 0,
      to: 6,
      lane: 1,
      continuesBefore: true,
      continuesAfter: true,
    });
    // 「later」能和「today」共用第一层。
    expect(byId.later).toMatchObject({ lane: 0 });
    expect(byId.done).toMatchObject({ lane: 2 });
  });
});
