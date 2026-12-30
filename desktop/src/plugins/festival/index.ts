/**
 * 节庆氛围：到了日子，给项目会话的输入框和小狐狸换一身打扮，过了自动换回来。
 *
 * 日期、素材、配色和挂饰都在这里，项目插件只知道“可以换装扮”，不知道有节日；
 * 不装这个插件，输入框就是平常的样子。加一个节日：calendar 里写日期，costumes 里写装扮。
 */
import type { Context } from "cordis";
import { createCalendar } from "./calendar/calendar.ts";
import { costumes } from "./costumes/costumes.ts";
import type { FestivalService } from "./service.ts";

export const name = "festival";
export const inject = ["project"];

export function apply(ctx: Context) {
  const { conversation } = ctx.project;
  const calendar = createCalendar();
  ctx.provide("festival", {
    current: calendar.current,
  } satisfies FestivalService);
  ctx.effect(() => {
    let takeOff: (() => void) | undefined;
    const stop = calendar.watch((festival) => {
      takeOff?.();
      takeOff = festival
        ? conversation.wearCostume(costumes[festival])
        : undefined;
    });
    return () => {
      stop();
      takeOff?.();
    };
  }, "festival:resources");
}
