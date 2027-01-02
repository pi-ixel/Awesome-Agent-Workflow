/** 验收页里一份写着的新建 Bot 的稿子：管发版的，七块，有拿不准的，也有空着等用户填的。 */
import type { BotIdea } from "../../src/plugins/supervisor/bots/advisor.ts";
import type {
  BotPlan,
  PlanPart,
} from "../../src/plugins/supervisor/bots/plan.ts";

export const planThread = "new-bot-a1b2c3";

const part = (
  name: string,
  use: string,
  lines: readonly string[],
  isRule?: true,
): PlanPart => ({
  name,
  use,
  lines: lines.map((text) => ({ text })),
  ...(isRule ? { isRule } : {}),
});

type Given = Omit<BotPlan, "at" | "status" | "notes" | "settled" | "facts">;
export const releasePlan: Given = {
  threadId: planThread,
  name: "发版",
  duty: "商城和订单服务从检查、发布到盯线上，整套发版的事都归它。",
  look: { face: "goggles", tint: "yellow" },
  parts: [
    part("什么时候发", "安排一次发版时", [
      "{每周二、周四下午各一次|最近五次有四次在这两天}，两个项目一起发。",
      "没有改动就跳过，跟你说一声。",
      "周五和节假日前一天不发，除非你说要发。",
    ]),
    part("发之前检查", "发布之前", [
      "要发的改动都进了主分支，测试全部通过。",
      "数据库脚本要能退回去；退不回去的，{停下来问你|上次有一个删列的脚本，是你当场定的}。",
      "{改动超过 20 个文件|出问题的那两次都超过了 20 个}的，另外找人看一遍。",
      "有一条没过就不发，告诉你差在哪。",
    ]),
    part("怎么发", "检查都过了之后", [
      "先发到测试环境，走一遍下单、退款和优惠券。",
      "发线上之前，{等你点头|你没说能不能让它自己发，先按最稳的来}。",
    ]),
    part("发完盯着", "刚发到线上时", [
      "盯{一小时|上次的问题是发完四十分钟才出来的}，看报错、下单成功率和接口快慢。",
      "数据去{?哪里看线上数据|发布脚本里没写，会话里也没找到}看。",
    ]),
    part("出问题时", "线上不正常时", [
      "下单或支付不正常，{立刻退回上一版，再告诉你|等你回复的时候还在丢单；但这一步它没先问你}。",
      "联系不上你时，找{?找谁|不知道你们怎么值班}。",
    ]),
    part("发布说明", "发完之后", [
      "给同事的：改了什么、要注意什么。",
      "给用户的只写用得到的变化。",
    ]),
    part(
      "一直要守的",
      "每一步",
      ["不改业务代码，发现问题交给「开发」。", "不碰线上数据。"],
      true,
    ),
  ],
  takes: ["发版", "发布说明"],
  leaves: ["修改代码"],
  tools: ["sessions", "commands"],
  basics: ["verify"],
  sources: [],
  asks: ["发布"],
  timers: [
    {
      name: "看看有没有要发的",
      request: "看看有没有要发的改动",
      schedule: {
        kind: "weekly",
        weekdays: [2, 4],
        time: "14:00",
        timeZone: "local",
      },
    },
  ],
  said: 1,
  saidFirst: 1,
};

/** 用户写了「一周一次就够了，周三下午」之后，它改好的一版。 */
export const revisedPlan: Given = {
  ...releasePlan,
  said: 2,
  parts: releasePlan.parts.map((one) =>
    one.name === "什么时候发"
      ? {
          ...one,
          lines: [
            { text: "每周三下午一次，两个项目一起发。" },
            ...one.lines.slice(1),
          ],
        }
      : one.name === "发之前检查"
        ? {
            ...one,
            lines: one.lines.map(({ text }) => ({
              text: text.replace(
                /\{改动超过 20 个文件\|[^}]*\}/,
                "改动超过 40 个文件",
              ),
            })),
          }
        : one,
  ),
};

export const ideas: readonly BotIdea[] = [
  {
    id: "weekly",
    title: "整理周报",
    seen: "每周五，最近 4 次",
    say: "建一个专门整理周报的 Bot：把各项目这周的进展汇总成一份周报",
  },
  {
    id: "deps",
    title: "升级依赖",
    seen: "近 30 天 3 次",
    say: "建一个专门升级依赖的 Bot：看有没有安全更新，升级后跑测试",
  },
  {
    id: "flaky",
    title: "排查不稳定的用例",
    seen: "近 30 天 2 次",
    say: "建一个专门排查不稳定的用例的 Bot：找出时好时坏的用例和原因",
  },
];
