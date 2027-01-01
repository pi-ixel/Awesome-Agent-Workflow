/** 首页问用户的那一句：看了就知道是哪个项目的哪件事、要他说什么。 */
import { expect, it } from "vitest";
import {
  askQueue,
  askText,
  isAsked,
  needsUser,
  plainAsk,
} from "../../../src/plugins/supervisor/matters/asks.ts";
import { noResultNote } from "../../../src/plugins/supervisor/matters/migrate.ts";
import {
  listed,
  listedAs,
  type Matter,
  type Waiting,
} from "../../../src/plugins/supervisor/matters/model.ts";
import {
  createView,
  serializeView,
} from "../../../src/plugins/supervisor/ui/view.ts";
import { web } from "./harness.ts";

const matter = (extra: Partial<Matter> = {}): Matter => ({
  id: "m-1",
  title: "大促满减",
  goal: "满 300 减 50，退款不多退",
  criteria: [],
  decisions: [],
  sources: [],
  unsure: [],
  works: [],
  origin: { kind: "user", text: "做个满减" },
  project: web,
  taskId: null,
  result: "",
  changes: [],
  trace: [],
  next: 1,
  createdAt: 1,
  updatedAt: 1,
  approved: { at: 1, basis: "开始吧" },
  ...extra,
});
const asking = (
  kind: Waiting["kind"],
  text = "",
  extra: Partial<Waiting> = {},
) => matter({ waiting: { kind, text, at: 1, ...extra } });

it("侧栏列的是用户交代的每一件，不管谁在办；转给 Bot 的那几份算在原来那件里", () => {
  const own = matter({ id: "m-own", owner: "bot-dev" });
  const lead = matter({ id: "m-lead" });
  const part = matter({
    id: "m-part",
    owner: "bot-dev",
    parent: { matterId: "m-lead", workId: "w1" },
  });
  const all = [own, lead, part];
  expect(listed(all)).toEqual([own, lead]);
  expect(listedAs(part, all)).toBe(lead);
  // 原来那件结束了、这一份又重新打开的，不能没有地方可去。
  const ended = { ...lead, outcome: "completed" as const };
  expect(listed([ended, part])).toEqual([ended, part]);
  expect(listed([ended, { ...part, outcome: "completed" }])).toEqual([ended]);
  expect(listed([part])).toEqual([part]);
});

it("按什么分组记得住；没选过的按项目，旧的「工作」页回到对话", () => {
  const view = createView(null);
  expect(view.getState().groupBy).toBe("project");
  view.setState({ groupBy: "owner" });
  expect(createView(serializeView(view.getState())).getState().groupBy).toBe(
    "owner",
  );
  expect(createView('{"page":"works"}').getState().page).toBe("chat");
});

it("没写清是哪件事的在前面补上；写清了的照原话", () => {
  const ask = (
    item: Matter,
    request?: {
      readonly kind: "permission" | "questions";
      readonly text: string;
    },
  ) => askText(item, { projectName: () => "商城", request });
  expect(ask(asking("question", "券能叠加吗？"))).toBe(
    "商城 的[[大促满减]]，券能叠加吗？",
  );
  const written = "商城的[[大促满减]]，券打算不叠加，行吗？";
  expect(ask(asking("question", written))).toBe(written);
  // 只说了哪件事、没说在哪个项目的，补上项目。
  expect(ask(asking("question", "[[大促满减]]，券打算不叠加，行吗？"))).toBe(
    "商城 的[[大促满减]]，券打算不叠加，行吗？",
  );
  expect(ask(asking("start"))).toBe(
    "商城 的[[大促满减]]，我打算做成这样：满 300 减 50，退款不多退。可以开始吗？",
  );
  // 没按问话写的验收，也要说清要他做什么。
  expect(ask(asking("review", "下单和退款都对得上。"))).toBe(
    "商城 的[[大促满减]]做好了：下单和退款都对得上。你看一眼，没问题我就收尾，行吗？",
  );
  expect(ask(asking("review", "商城的[[大促满减]]做好了，去下单页看。"))).toBe(
    "商城的[[大促满减]]做好了，去下单页看。你看一眼，没问题我就收尾，行吗？",
  );
  // 以前写成一大段的，首页只摆第一句。
  expect(
    ask(asking("review", "下单和退款都对得上。旧订单按 0 算，改动没提交。")),
  ).toBe(
    "商城 的[[大促满减]]做好了：下单和退款都对得上。你看一眼，没问题我就收尾，行吗？",
  );
  expect(
    ask(asking("review", "说明里只加了一句「满 200 减 30。」，没动别的。")),
  ).toContain("只加了一句「满 200 减 30。」，没动别的。你看一眼");
  // 旧数据里没写结果的，不说成做好了。
  expect(ask(asking("review", noResultNote))).toBe(
    "商城 的[[大促满减]]停下来了，你看看结果，没问题我就收尾，行吗？",
  );
  expect(
    ask(
      asking("review", "下单和退款都对得上。\n- 改动还没提交\n- 旧订单按 0 算"),
    ),
  ).not.toContain("提交");
  expect(ask(asking("failed", "网络断了。"))).toContain(
    "没做下去：网络断了。要再试一次吗？",
  );
  // 要授权的写出是哪一步，反引号不能把后面的字也带进代码里。
  expect(
    ask(asking("session"), { kind: "permission", text: "运行 echo `date`" }),
  ).toContain("你允许吗？\n\n`运行 echo 'date'`");
  expect(ask(matter())).toContain("有一步要你允许");
  // 停下的是它自己的对话：写要允许什么，不写成那件事原来在等的。
  const own = (request?: Parameters<typeof askText>[1]["request"]) =>
    askText(asking("handed", "写好了"), {
      projectName: () => "商城",
      request,
      isOwn: true,
    });
  expect(own({ kind: "permission", text: "访问 D:/docs" })).toBe(
    "商城 的[[大促满减]]，要做这一步，你允许吗？\n\n`访问 D:/docs`",
  );
  expect(own()).toBe("商城 的[[大促满减]]，有一步要你允许才能接着做。");
  expect(plainAsk(written)).toBe("商城的大促满减，券打算不叠加，行吗？");
});

it("一次问一件，先等的先问；回过话的、用户自己停下的不再问", () => {
  const at = (id: string, since: number, extra: Partial<Waiting> = {}) => ({
    ...asking("question", "行吗？", { at: since, ...extra }),
    id,
  });
  const queue = askQueue(
    [
      at("late", 3),
      at("early", 1),
      at("heard", 0, { isHeard: true }),
      at("stopped", 0, { kind: "stopped" }),
      { ...at("ended", 0), outcome: "completed" },
      { ...matter(), id: "talking", updatedAt: 2 },
    ],
    ["talking"],
  );
  expect(queue.map(({ id }) => id)).toEqual(["early", "talking", "late"]);
  expect(needsUser(matter(), [])).toBe(false);
});

it("它最后那句已经在问他，就不再摆一遍", () => {
  const ask = "商城的[[大促满减]]，券打算不叠加，行吗？";
  expect(isAsked("看过了。商城的大促满减，券打算不叠加，行吗？", ask)).toBe(
    true,
  );
  expect(isAsked("**你想改成几折？**", ask)).toBe(true);
  expect(isAsked("好，我去安排。", ask)).toBe(false);
  expect(isAsked("", ask)).toBe(false);
});
