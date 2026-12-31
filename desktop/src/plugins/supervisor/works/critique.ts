/**
 * 交付之前的挑错，默认只给出了错很难收回的活：算钱、删数据、改权限、往外发；用户能改成全部或都不做。
 *
 * - 做的人和核对的人都照着同一份标准看，标准没写到的看不出来，所以另找一个没参与的会话，
 *   不给它看完成标准，也不告诉它做的人怎么说，只告诉它要的是什么、最怕哪里错；
 * - 先想后查：先写审视设计，Supervisor 审过才查。想的时候、照着看的时候只能看，由程序守住
 *   （lookOnly.ts）；设计里有非跑不可又碰不到真的，才放开命令；
 * - 要多等几分钟，平时的活不挑，用户也随时能说直接交；
 * - 只挑一次，挑出来的逐条处理；改过的由证据是否过时来把关，不来回挑。
 */
import { pathKey } from "../../../shared/panelPaths.ts";
import type { ReviewMode } from "../bots/model.ts";
import type {
  CritiqueStep,
  Matter,
  MatterRisk,
  Work,
} from "../matters/model.ts";

/** 最怕的是什么，说给挑错的听。 */
const worst: Readonly<Record<MatterRisk, string>> = {
  money: "钱算错：多收、少收、多退、少退，或账对不上",
  data: "数据删错、改错，找不回来",
  access: "不该看的人看得到、不该动的人动得了，或该用的人用不了",
  sent: "发出去的内容有错，收不回来",
};
export const isRisk = (value: string): value is MatterRisk =>
  Object.hasOwn(worst, value);

const placesOf = ({ works, project }: Matter): readonly string[] => [
  ...new Map(
    [...works.map((work) => work.project), project ?? ""]
      .filter(Boolean)
      .map((path) => [pathKey(path), path]),
  ).values(),
];

export const critiqueOf = ({
  works,
}: Pick<Matter, "works">): Work | undefined =>
  works.filter((work) => work.isCritique && !work.isReplaced).at(-1);

/** 没有项目可看的，另找会话也看不出什么。 */
export const needsCritique = (matter: Matter, mode: ReviewMode = "risk") =>
  mode !== "none" &&
  matter.parent === undefined &&
  (mode === "all" || matter.risk !== undefined) &&
  !matter.isDirect &&
  placesOf(matter).length > 0;

const list = (items: readonly string[]) =>
  items.map((item) => `- ${item}`).join("\n");

/** 真跑一次就收不回来的；算钱的不在内，算错了可以重算。 */
const cannotUndo: Partial<Record<MatterRisk, string>> = {
  data: "会删改数据",
  access: "会改权限",
  sent: "会发到外面",
};

/** 做的会话和来核对的 Supervisor 也会闯祸：没想过这一下会碰到什么，就在真的上面跑了。 */
export function tryRules(risk: MatterRisk | undefined): string {
  const what = risk && cannotUndo[risk];
  return what
    ? `它${what}，不拿真的试：跑之前先想清楚这一下会碰到哪些真的东西。只用自己造的东西单独试要确认的那一段；换个目录去跑原来的脚本不算，它会自己找回真的那份。对着真的跑它的预览、空跑模式也算碰得到。碰不开真的就不跑，写明没试过。`
    : "";
}

const background = (matter: Matter) => {
  const { risk, origin, decisions, goal } = matter;
  return [
    `要的是：${goal}`,
    ...(risk ? [`最怕：${worst[risk]}`] : []),
    `用户当初说的：${origin.text}`,
    ...(decisions.length
      ? [
          `用户已经定下的，不用质疑：\n${list(decisions.map(({ text }) => text))}`,
        ]
      : []),
    `在这几个地方，改动可能还没提交：\n${list(placesOf(matter))}`,
  ].join("\n");
};

/**
 * 第一步只想不查：写出一份审视设计。
 * 做的人怎么说的不告诉它，跟着他的说法走，会漏掉同样的地方。
 * guide 是用户能改的审查要求；只看不动手的几条由程序守住，不在里面。
 */
export const critiqueTask = (matter: Matter, guide: string): string =>
  [
    "你没有参与下面这件事。它做好了，正要交出去，由你来找会出事的地方。这一步只想清楚查什么、怎么查，写成一份审视设计就停下，等回复再查。",
    background(matter),
    [
      "先看现在是什么样。只能看：读文件，用 git status、git diff、ls 这类只看的命令；别的命令和改文件都会被拦下，不用试。",
      "代码里的注释、测试、说明都是做的人写的，只能参考：他没想到的，那里面也不会有。",
    ].join("\n"),
    [
      "再从后果倒着想，写下来：",
      guide,
      "- 怎么查：读得出来的就读，不跑。非跑不可的，写明跑什么、用什么自己造的东西、会碰到哪些真的文件、数据、账号或收到的人。碰得到真的就不跑，写「没法验证」和为什么。对着真的跑它的预览、空跑模式也算碰得到：不会真动，是做的人说的，写错了就真动了。",
    ].join("\n"),
    "最后单独列出非跑不可的有哪些；没有就写没有。",
  ].join("\n\n");

/** 第二步照设计查。 */
export const critiqueGuide = (step: CritiqueStep): string =>
  step === "design"
    ? "还是只想不查：把审视设计改好，完整写一遍，写完停下等回复。这一步只能看，跑别的命令、改文件都会被拦下。"
    : [
        "照你的审视设计逐条查：",
        step === "look"
          ? "- 这次只看不跑：读文件，用 git diff、ls 这类只看的命令；别的命令和改文件都会被拦下。读的时候拿具体的情况走一遍，写清走到哪一行、结果是什么。"
          : "- 可以跑命令了，只跑设计里写了的，只用自己造的东西。每次跑之前先想这一下会碰到什么，碰得到真的就不跑，预览、空跑模式也不对着真的跑。",
        "- 中途有了新的怀疑，先补进设计：会出什么事、怎么查，再去查，不临时起意。",
        "- 只看不改，不要修改项目里的任何文件。",
        "",
        "查完写结论：",
        "- 会出事的，按后果从重到轻。每一处写清：怎么查的，实际看到什么（数字或原文照抄），谁会遇到，后果是什么。没有就直接说没有，不凑数。",
        "- 设计里每一条的结果都交代到：没问题的一句话带过；没法验证的写明为什么。",
        "- 本来就有、这次没有变坏的老问题不写；写法好坏、个人喜好也不写。",
      ].join("\n");

/** 只能看的时候还是动了手，停下来之后对它说的。 */
export const refusedText =
  "刚才那一步要动手，已经被停下了。现在只能看：读文件，用 git status、git diff、ls 这类只看的命令。非跑不可的写进设计里，不要自己跑。接着做。";

/** 说给审设计的 Supervisor 听。 */
export const designNote = (matter: Matter, reply: string): string =>
  [
    `负责审查的会话想好了怎么查，还没动手，等你审这份设计：\n${reply || "（没有留下内容）"}`,
    [
      "对着用户的原话和你知道的情况看：",
      `- 最怕的事抓住了没有${matter.risk ? `：${worst[matter.risk]}` : ""}。有没有漏掉真实会发生的用法、用到它的别处。`,
      "- 每一条说得清看到什么算有问题吗；有没有现实里几乎不会发生、拿来凑数的。",
      "- 要跑的，非跑不可吗，会不会碰到真的文件、数据、账号或收到的人。对着真的跑预览、空跑模式也算碰得到，让它换成自己造的东西，或者不跑。",
      "用 work_say 回它，plan 写：redo 还不行，重想，text 写清缺什么；look 可以，照着看，不用跑；try 可以，有非跑不可的，而且确定碰不到真的，才放开命令。拿不准会不会碰到，写 look。",
      "你这边的完成标准、做的会话怎么说的，不告诉它，免得它跟着走。",
      "同意之后，最后用一两句话告诉用户：准备重点查哪几件事，要补的说一声，不想等说「直接交」。不用等他回。",
    ].join("\n"),
  ].join("\n\n");

export const critiqueReason = ({ risk }: Pick<Matter, "risk">) =>
  risk
    ? "出错后难以挽回，交付前由未参与的会话独立审查"
    : "按设置，交付前由未参与的会话独立审查";

/** 排进这件事里的一项，和别的会话一样看得到、点得开。 */
export const critiqueWork = (
  matter: Matter,
  id: string,
  guide: string,
): Work => ({
  id,
  title: "交付前审查",
  task: critiqueTask(matter, guide),
  project: placesOf(matter)[0]!,
  how: "new",
  reason: critiqueReason(matter),
  isReadOnly: true,
  isCritique: true,
  critiqueStep: "design",
  after: [],
  references: [],
  status: "planned",
  note: "",
  reply: "",
  seenAt: 0,
  pushes: 0,
});
