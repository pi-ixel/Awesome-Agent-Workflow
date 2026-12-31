/**
 * 交出去之前的把关。平时的活做完直接交；只有出了错很难收回的（算钱、删数据、改权限、往外发），
 * 先另找一个没参与的会话来挑错；用户也可以在设置里改成每件都挑，或都不挑。用户说直接交就不挑，正在挑的也停下。
 */
import type { ReviewMode } from "../bots/model.ts";
import {
  critiqueOf,
  critiqueReason,
  critiqueWork,
  isRisk,
  needsCritique,
} from "../works/critique.ts";
import type { WorkRunner } from "../works/runner.ts";
import type { Matter, MatterRisk } from "../matters/model.ts";
import { nextNumber } from "../matters/numbers.ts";
import { traced, type MatterStore } from "../matters/store.ts";
import { text, type ToolArgs } from "./caller.ts";

/** 哪一种难收回的；都不是、没写的为空。 */
export function riskOf(value: unknown): MatterRisk | undefined {
  const risk = text(value);
  return isRisk(risk) ? risk : undefined;
}

export function createHandover(deps: {
  readonly matters: MatterStore;
  readonly runner: Pick<WorkRunner, "pump" | "stop">;
  readonly reviewMode: () => ReviewMode;
  /** 用户能改的审查要求。 */
  readonly inspectGuide: () => string;
}) {
  const { matters } = deps;

  /** 排进这件事，停下时像别的会话一样叫它来看。 */
  async function startCritique(matter: Matter) {
    await matters.change(matter.id, (current) => {
      if (critiqueOf(current)) return null;
      const work = critiqueWork(
        current,
        `w${nextNumber(current.works.map(({ id }) => id))}`,
        deps.inspectGuide(),
      );
      return {
        ...traced(current, {
          at: matters.now(),
          by: "supervisor",
          workId: work.id,
          text: critiqueReason(current),
        }),
        works: [...current.works, work],
      };
    });
    void deps.runner.pump();
  }

  /** 用户说不用挑错、直接交；依据已经核对过是他的原话。 */
  async function skip(matter: Matter, basis: string): Promise<Matter> {
    const critique = critiqueOf(matter);
    if (
      critique &&
      ["planned", "queued", "running", "waiting"].includes(critique.status)
    )
      await deps.runner.stop(
        matter.id,
        critique.id,
        "supervisor",
        "用户说直接交",
      );
    await matters.change(matter.id, (current) => ({
      ...traced(current, {
        at: matters.now(),
        by: "user",
        text: `跳过交付前审查：${basis}`,
      }),
      isDirect: true,
    }));
    return matters.get(matter.id) ?? matter;
  }

  /**
   * 能不能交。要先等挑错的，返回说给它听的话；可以交的，返回写给用户看的检查情况，平时的活为空。
   * Bot 分担的那一份由 Supervisor 在整件事上把关。
   */
  async function check(
    matter: Matter,
    args: ToolArgs,
  ): Promise<{ readonly wait: string } | { readonly checked: string }> {
    const risk = matter.risk ?? riskOf(args.risk);
    const mode = deps.reviewMode();
    if (matter.parent || (!risk && mode !== "all")) return { checked: "" };
    // 已经在审的照常走完，之后才按新的设置来。
    if (mode === "none" && !critiqueOf(matter))
      return { checked: "按你的设置，未进行交付前审查。" };
    if (matter.isDirect)
      return { checked: "你要求直接交付，未进行交付前审查。" };
    const current = risk ? { ...matter, risk } : matter;
    if (!critiqueOf(matter) && !needsCritique(current, mode))
      return { checked: "" };
    if (risk && risk !== matter.risk)
      await matters.change(matter.id, (current) => ({ ...current, risk }));
    const critique = critiqueOf(matter);
    if (!critique) {
      await startCritique(current);
      return {
        wait: `还没有交：${risk ? "这件事出了错很难收回" : "用户设置了每件工作都做交付前审查"}，已经另找一个没参与的会话做交付前审查。它先想清楚该查什么，想好了叫你来审。现在停下，用两三句话告诉用户：已经做好、正在做交付前审查、为什么这件要审查、一般要几分钟，不想等回复「直接交」。`,
      };
    }
    if (critique.status === "failed" || critique.status === "stopped")
      return { checked: "交付前审查未能完成。" };
    if (critique.critiqueStep === "design")
      throw new Error(
        `负责审查的会话只写了审视设计，还没查：先审它，用 work_say 回它，plan 写 redo、look 或 try。它的设计：\n${critique.reply || "（没有留下内容）"}`,
      );
    const handled = text(args.handled);
    if (!handled)
      throw new Error(
        `交付前审查只做一遍，这是当时的结论，之后改过的它没看到，不会再审：\n${critique.reply || critique.note || "（没有留下内容）"}\n\n逐条处理完再来交：是真的、由这次带来的，打回给做的会话改好并重新验过；要用户拿主意的，用 matter_ask 问；不成立的不用改。它说完以后改过的，你拿最后的样子自己再验一遍。然后在 handled 写清楚每一条最后怎么样了`,
      );
    return { checked: handled };
  }

  return { check, skip };
}
