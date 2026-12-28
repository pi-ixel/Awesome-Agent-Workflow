/** 节庆：哪天过什么节、到点换装和脱下、别的地方不知道有节日。 */
import { readdirSync, readFileSync } from "node:fs";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  festivalOn,
  untilTomorrow,
} from "../../../src/plugins/festival/calendar/calendar.ts";
import * as festivalPlugin from "../../../src/plugins/festival/index.ts";
import { createCostumeRack } from "../../../src/plugins/project/conversation/costume.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import type { ComposerCostume } from "../../../src/plugins/project/types.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("按本地日期算：起止当天都算，元旦跨年，平常没有", () => {
  const on = (month: number, day: number, hour = 12) =>
    festivalOn(new Date(2026, month - 1, day, hour));
  expect(on(12, 19, 23)).toBeNull();
  expect(on(12, 20, 0)).toBe("christmas");
  expect(on(12, 27, 23)).toBe("christmas");
  expect(on(12, 28, 0)).toBeNull();
  expect(on(12, 30, 23)).toBeNull();
  expect(on(12, 31, 0)).toBe("new-year");
  expect(on(1, 1, 23)).toBe("new-year");
  expect(on(1, 2, 0)).toBeNull();
  expect(on(6, 15)).toBeNull();
  expect(untilTomorrow(new Date(2026, 11, 27, 23, 59, 30))).toBe(31_000);
});

async function start(now: Date) {
  vi.setSystemTime(now);
  const rack = createCostumeRack();
  const ctx = new Context();
  ctx.provide("project", {
    conversation: { costume: rack.store, wearCostume: rack.wear },
  } as unknown as ProjectService);
  const fiber = ctx.plugin(festivalPlugin);
  await fiber;
  return { rack, fiber, worn: () => rack.store.getState().worn?.id ?? null };
}

it("过了午夜自动换装，节过完换回平常；停用时马上脱下", async () => {
  const { fiber, worn } = await start(new Date(2026, 11, 30, 23, 59, 30));
  expect(worn()).toBeNull();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(worn()).toBe("new-year");
  await vi.advanceTimersByTimeAsync(2 * 86_400_000);
  expect(worn()).toBeNull();
  vi.setSystemTime(new Date(2026, 11, 31, 9));
  window.dispatchEvent(new Event("focus"));
  expect(worn()).toBe("new-year");
  await fiber.dispose();
  expect(worn()).toBeNull();
});

it("电脑睡过去又醒来，回到窗口就按今天的来", async () => {
  const { fiber, worn } = await start(new Date(2026, 11, 19, 9));
  expect(worn()).toBeNull();
  vi.setSystemTime(new Date(2026, 11, 24, 9));
  window.dispatchEvent(new Event("focus"));
  expect(worn()).toBe("christmas");
  await fiber.dispose();
});

it("脱下只脱自己那身，别人后来换上的留着", () => {
  const { store, wear } = createCostumeRack();
  const first = { id: "first" } as ComposerCostume;
  const second = { id: "second" } as ComposerCostume;
  const takeOff = wear(first);
  const takeOffSecond = wear(second);
  takeOff();
  expect(store.getState().worn).toBe(second);
  takeOffSecond();
  expect(store.getState().worn).toBeNull();
});

it("节日只在自己的插件里：别的源码和共用样式都不提它", () => {
  const mentions = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter(
      (file) =>
        /\.(?:css|tsx?)$/.test(file) && !file.startsWith("plugins/festival/"),
    )
    .filter((file) =>
      /festival|christmas|santa|new-year|holiday|圣诞|元旦|节日|节庆/i.test(
        readFileSync(`src/${file}`, "utf8"),
      ),
    );
  // 启动装配只写一行装上它。
  expect(mentions).toEqual(["bootstrap/bootstrap.ts"]);
});
