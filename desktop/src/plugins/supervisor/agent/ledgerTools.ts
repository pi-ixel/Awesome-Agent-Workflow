/** 账本工具：查许可和记录，申请许可，登记自己动手做的事；哪类事要先问人，照人说的原话改。 */
import { sameProject } from "../matters/model.ts";
import type { Caller } from "./caller.ts";
import { isQuoteOf, squash } from "./quotes.ts";
import {
  askRules,
  asksOf,
  decisionContent,
  fixedAsks,
  isFor,
  isGuardedPush,
  isSameAsk,
  isUsable,
  permissionText,
  pushAction,
  pushProjects,
  type Ledger,
  outcomeLabels,
  type LedgerRecord,
  type Outcome,
  type Permission,
} from "../ledger/ledger.ts";
import { speaker, type Recorder } from "../ledger/recorder.ts";

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
const clock = (at: number) =>
  new Date(at).toLocaleString("zh-CN", { hour12: false });
const statusLabel = {
  started: "没有记到结果",
  done: "完成",
  failed: "没做成",
} as const;
/** 太短的原话（“好”“可以”）说明不了允许了什么。 */
const minQuote = 4;
/** 不好收回的几样：拿用户的话当依据，那句话里要点到它，「没问题」「可以收尾了」不算。 */
const sensitive = [
  {
    name: "提交代码",
    does: /提交|commit/i,
    says: /提交|commit|入库|合入|合并/i,
  },
  { name: "推送", does: /推送|push/i, says: /推送|推上去|push|发版|发布/i },
  {
    name: "删除",
    does: /删除|删掉|清空|清理/,
    says: /删|清|去掉|移除|不要了/,
  },
] as const;
const oneLine = (value: string) => value.replace(/\s*\n\s*/g, " ");
const outcomeText = ({ outcome, decision, said }: LedgerRecord) =>
  outcome
    ? `${outcomeLabels[outcome].replace("你", "用户")}${said ? `，他说：${oneLine(said)}` : ""}`
    : decision === "ask_user"
      ? "用户还没处理"
      : "没有异议";
/** 它问的或定的、它的建议、用户的原话，摆在一起才看得出他要什么。 */
const exchangeText = (item: LedgerRecord): string => {
  const { text: content, suggestion } = decisionContent(item);
  return [
    `- ${item.category || "没写类别"}：${isHanded(item) ? "你问" : "你定的"}：${oneLine(content) || "没有记下"}`,
    ...(suggestion ? [`  你的建议：${oneLine(suggestion)}`] : []),
    `  他说：${oneLine(item.said ?? "")}`,
  ].join("\n");
};
const day = (at: number) =>
  new Date(at).toLocaleDateString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
  });

/** 用户处理过的都是交给他的；早先的记录会把请他验收也记成自己结束。 */
const isHanded = ({ decision, outcome }: LedgerRecord) =>
  decision === "ask_user" ||
  outcome === "accepted" ||
  outcome === "followed" ||
  outcome === "replied" ||
  outcome === "overridden";

/** 一类事在一段时间里的决定和用户的反应。 */
interface Tally {
  decided: number;
  handed: number;
  readonly outcomes: Partial<Record<Outcome | "none", number>>;
}

function tallyText({ decided, handed, outcomes }: Tally): string {
  const count = (key: Outcome | "none") => outcomes[key] ?? 0;
  const replied = count("replied") + count("overridden");
  const parts = (pairs: readonly (readonly [string, number])[]) =>
    pairs
      .filter(([, value]) => value)
      .map(([label, value]) => `${label} ${value}`)
      .join("、");
  return [
    decided
      ? `自己定 ${decided}（${parts([
          ["被撤回", count("withdrawn")],
          ["被纠正", count("corrected")],
          ["没有异议", decided - count("withdrawn") - count("corrected")],
        ])}）`
      : "",
    handed
      ? `交给用户 ${handed}（${parts([
          ["直接通过", count("accepted")],
          ["照你的建议回", count("followed")],
          ["自己回了话", replied],
          [
            "还没处理",
            handed - count("accepted") - count("followed") - replied,
          ],
        ])}）`
      : "",
  ]
    .filter(Boolean)
    .join("；");
}

export function createLedgerTools(deps: {
  readonly ledger: Ledger;
  readonly recorder: Pick<
    Recorder,
    "triggerOf" | "userMessages" | "isUnattended"
  >;
  readonly resolveProject: (input: string) => string | null;
  readonly projectName: (path: string) => string;
  /** 有新的申请等人决定。 */
  readonly onRequested?: (permission: Permission) => void;
  /** 改哪类事要先问用户，和他在设置里改的走同一处：对话里看得到，也能撤回。 */
  readonly setAsk?: (
    caller: Caller,
    before: string | undefined,
    after: string | undefined,
    basis: string,
  ) => Promise<void>;
}) {
  const { ledger, recorder } = deps;
  const line = (item: Permission) =>
    `- [${item.id}] ${permissionText(item)}${item.isAsk ? "" : `（${item.project === null ? "不限项目" : deps.projectName(item.project)}${item.isOnce ? " · 只有一次" : ""}）`}`;

  /** 允许一次的要用户在场才用；没人在场时只认长期许可。 */
  const isUsableIn = (permission: Permission, caller: Caller) =>
    isUsable(permission) &&
    isFor(permission, caller.bot?.id) &&
    !(permission.isOnce && recorder.isUnattended(caller));

  function list(
    args: Readonly<Record<string, unknown>>,
    caller: Caller,
  ): string {
    const { permissions, records, error } = ledger.store.getState();
    const query = text(args.query).toLowerCase();
    const limit = Math.min(
      Math.max(typeof args.limit === "number" ? args.limit : 20, 1),
      100,
    );
    const own = permissions.filter((item) => isFor(item, caller.bot?.id));
    const usable = own.filter(
      (item) => !item.isAsk && isUsableIn(item, caller),
    );
    const pending = own.filter(({ status }) => status === "pending");
    const denied = own.filter(({ status }) => status === "denied").slice(0, 5);
    const matched = records.filter(
      (item) =>
        // Bot 只看自己做过的；Supervisor 都能看。
        (!caller.bot || item.bot?.id === caller.bot.id) &&
        (args.includeReads === true || item.isAction) &&
        (!query ||
          [
            item.title,
            item.input,
            item.trigger?.text,
            ...(item.changes ?? []).map(({ title }) => title),
          ].some((value) => value?.toLowerCase().includes(query))),
    );
    const shown = matched.slice(0, limit);
    return [
      ...(error ? [error] : []),
      askRules(permissions, caller.bot?.id),
      usable.length
        ? `用户允许你亲自动手做的：\n${usable.map(line).join("\n")}`
        : "用户没有另外允许你亲自动手做什么。",
      ...(pending.length
        ? [`等用户决定的申请：\n${pending.map(line).join("\n")}`]
        : []),
      ...(denied.length
        ? [`用户最近拒绝过：\n${denied.map(line).join("\n")}`]
        : []),
      shown.length
        ? `做过的事（新的在前，${matched.length} 条中的 ${shown.length} 条）：\n${shown
            .map((item) =>
              [
                `- ${clock(item.at)} ${item.by === "user" ? "用户" : item.bot && !caller.bot ? `「${item.bot.name}」` : "你"} ${item.source === "tool" ? item.title.replace("你", "用户") : item.title}（${statusLabel[item.status]}）${item.source === "self" ? ` [${item.id}]` : ""}`,
                ...(item.decision && decisionContent(item).text
                  ? [`  内容：${oneLine(decisionContent(item).text)}`]
                  : []),
                ...(item.category
                  ? [`  类别：${item.category}；后来：${outcomeText(item)}`]
                  : []),
                ...(item.changes ?? []).map(
                  (change) =>
                    `  「${change.title}」${change.isNew ? "新建" : change.fields.map((field) => `${field.name}：${field.before || "空"} → ${field.after || "空"}`).join("；")}`,
                ),
                ...(item.trigger ? [`  起因：${item.trigger.text}`] : []),
              ].join("\n"),
            )
            .join("\n")}`
        : "没有找到做过的事。",
    ].join("\n\n");
  }

  /** 复盘用：按类别数好，数字由程序算。 */
  async function review(args: Readonly<Record<string, unknown>>) {
    const days = Math.min(
      Math.max(typeof args.days === "number" ? Math.round(args.days) : 7, 1),
      31,
    );
    const to = Date.now();
    const from = to - days * 86_400_000;
    const records = await ledger.recordsSince(from);
    const { permissions } = ledger.store.getState();
    const decisions = records.filter(
      (item) => item.decision && item.status === "done",
    );
    const categories = new Map<string, Tally>();
    const total: Tally = { decided: 0, handed: 0, outcomes: {} };
    for (const item of decisions) {
      const category = item.category || "没写类别";
      const tally = categories.get(category) ?? {
        decided: 0,
        handed: 0,
        outcomes: {},
      };
      categories.set(category, tally);
      for (const target of [tally, total]) {
        if (isHanded(item)) target.handed += 1;
        else target.decided += 1;
        const key = item.outcome ?? "none";
        target.outcomes[key] = (target.outcomes[key] ?? 0) + 1;
      }
    }
    const replies = decisions.filter(
      ({ outcome, said }) => outcome === "replied" && said,
    );
    const objections = decisions.filter(
      ({ outcome, said }) =>
        (outcome === "withdrawn" || outcome === "corrected") && said,
    );
    return [
      `${day(from)} 到 ${day(to)}（${days} 天），替用户做的决定：`,
      decisions.length
        ? [...categories]
            .map(([category, tally]) => `- ${category}：${tallyText(tally)}`)
            .join("\n")
        : "没有决定。",
      ...(decisions.length ? [`合计：${tallyText(total)}`] : []),
      ...(replies.length
        ? [
            `用户自己回了话的，逐条和你的建议比：意思一样的算照建议回，不一样的看他改了什么：\n${replies.map(exchangeText).join("\n")}`,
          ]
        : []),
      ...(objections.length
        ? [
            `你定的被用户撤回或纠正，他接着说了为什么：\n${objections.map(exchangeText).join("\n")}`,
          ]
        : []),
      `现在先问用户的事：${[...fixedAsks, ...asksOf(permissions).map(({ action }) => action)].join("、")}`,
    ].join("\n\n");
  }

  const notSaid =
    "用户在这段对话里没有说过这句话，或者没有引全。请从一句的开头照抄原话";
  const isSaid = (quote: string, caller: Caller) => {
    const said = squash(quote);
    return (
      said.length >= minQuote &&
      recorder.userMessages(caller).some((message) => isQuoteOf(message, said))
    );
  };

  const waitText = (caller: Caller) =>
    recorder.isUnattended(caller)
      ? "用户现在不在：先做完不需要许可的部分，在结果里写明在等什么许可，然后结束。"
      : "请停下等回复。";

  async function request(
    args: Readonly<Record<string, unknown>>,
    caller: Caller,
  ): Promise<string> {
    const reason = text(args.reason);
    const action = text(args.action);
    if (!action) throw new Error("请写明要做什么");
    if (!reason) throw new Error("请写明为什么要做");
    const project = deps.resolveProject(text(args.project));
    const same = ledger.store
      .getState()
      .permissions.find(
        (item) =>
          !item.isAsk &&
          isFor(item, caller.bot?.id) &&
          item.action === action &&
          (item.project === null || sameProject(item.project, project)) &&
          (item.status === "pending" || isUsableIn(item, caller)),
      );
    if (same)
      return same.status === "pending"
        ? `同样的申请还在等用户决定，${waitText(caller)}`
        : `用户已经允许，登记后就可以做。许可 ID：${same.id}`;
    const permission = await ledger.request(
      {
        action,
        project,
        reason,
        ...(caller.bot ? { bot: caller.bot.id } : {}),
      },
      recorder.triggerOf(caller),
    );
    deps.onRequested?.(permission);
    return `已经向用户申请，没有允许之前不要做，${waitText(caller)}`;
  }

  /** 照用户说的，把一类事放进或拿出先问他的几类。 */
  async function askFirst(
    args: Readonly<Record<string, unknown>>,
    caller: Caller,
  ): Promise<string> {
    const category = text(args.category);
    const quote = text(args.userSaid);
    if (!category || typeof args.isAsked !== "boolean")
      throw new Error("请写 category 和 isAsked");
    const said = recorder.userMessages(caller);
    if (!quote || !said.some((message) => isQuoteOf(message, quote)))
      throw new Error(notSaid);
    const asks = asksOf(ledger.store.getState().permissions, caller.bot?.id);
    const setAsk =
      deps.setAsk ??
      (async (_caller, before, after, basis) => {
        const old = asks.find((item) => item.action === before);
        if (old) await ledger.revoke(old.id);
        if (after)
          await ledger.allow({
            action: after,
            isAsk: true,
            project: null,
            reason: `你说：${basis}`,
            ...(caller.bot ? { bot: caller.bot.id } : {}),
          });
      });
    const same =
      asks.find(({ action }) => action === category) ??
      asks.find(({ action }) => isSameAsk(action, category));
    if (args.isAsked) {
      if (same || fixedAsks.some((fixed) => isSameAsk(fixed, category)))
        return `「${category}」本来就先问用户`;
      await setAsk(caller, undefined, category, quote);
      return `已经记下，以后「${category}」先问用户。用一句话告诉他`;
    }
    if (isSameAsk("推送", category) && !isGuardedPush(category)) {
      const project = deps.resolveProject(text(args.project));
      if (!project)
        throw new Error(
          "推送只能按项目放开，而且只限功能分支：在 project 写是哪个项目；他没说是哪个，问清楚再改",
        );
      const { permissions } = ledger.store.getState();
      if (
        !pushProjects(permissions, caller.bot?.id).some((item) =>
          sameProject(item.project, project),
        )
      )
        await ledger.allow({
          action: pushAction,
          project,
          reason: `你说：${quote}`,
          ...(caller.bot ? { bot: caller.bot.id } : {}),
        });
      return `以后在「${deps.projectName(project)}」推送功能分支不用先问。告诉他：推主分支、强制推送、合入和发布仍然会先问，要收回可以在设置的「权限」里改`;
    }
    if (fixedAsks.some((fixed) => isSameAsk(fixed, category)))
      throw new Error(
        `「${category}」收不回来，始终要先问用户，去不掉。跟他说明白`,
      );
    if (!same)
      return `「${category}」本来就由你自己定。先问用户的是：${asks.map(({ action }) => action).join("、")}`;
    await setAsk(caller, same.action, undefined, quote);
    return `已经去掉「${same.action}」，以后由你自己定。用一句话告诉他；正等着问他的那件要是这一类，不用再等，直接接着做`;
  }

  /** 凭什么可以做；依据不成立时说明原因。 */
  function basisOf(
    args: Readonly<Record<string, unknown>>,
    project: string | null,
    caller: Caller,
  ): { readonly basis: string; readonly permission?: Permission } {
    const permissionId = text(args.permissionId);
    const quote = text(args.userSaid);
    if (permissionId) {
      const permission = ledger.permission(permissionId);
      if (!isFor(permission, caller.bot?.id))
        throw new Error("这条许可不是给你的，需要自己申请");
      if (permission.isAsk)
        throw new Error("这条写的是哪类事要先问用户，不是允许你动手做事的许可");
      if (!isUsable(permission))
        throw new Error(
          permission.status === "pending"
            ? "用户还没有决定，不能做，请停下等回复"
            : "这条许可已经不能用了，需要重新申请",
        );
      if (!isUsableIn(permission, caller))
        throw new Error(
          "这条许可只允许一次，要用户在场时才能用；现在请重新申请",
        );
      if (
        permission.project !== null &&
        !sameProject(permission.project, project)
      )
        throw new Error(
          `这条许可只限项目「${deps.projectName(permission.project)}」：project 填它，别的项目要另外申请`,
        );
      if (permission.action === pushAction && isGuardedPush(text(args.action)))
        throw new Error(
          "这条许可只限功能分支；推主分支、强制推送、合入和发布要另外用 ledger_request_permission 申请",
        );
      return { basis: `许可：${permission.action}`, permission };
    }
    if (!quote)
      throw new Error(
        "还没有依据：填许可 ID 或用户的原话；都没有就用 ledger_request_permission 申请",
      );
    // 以用户真的在这段对话里说过为准，会话记录和文件里的话不算。
    const said = squash(quote);
    // 点按钮给出的许可有自己的 ID 和次数，不能当原话反复用。
    if (said.startsWith("允许："))
      throw new Error(
        "这是一条许可，请用 ledger_list 查到 ID 填进 permissionId",
      );
    if (!isSaid(quote, caller))
      throw new Error(`${notSaid}，或用 ledger_request_permission 申请`);
    // 写着「不推送」的，不算要推送。
    const action = text(args.action).replace(
      /(?:不|别|不要)\s*\S{0,2}(?:提交|commit|推送|push|删除)/gi,
      "",
    );
    const unnamed = sensitive.find(
      ({ does, says }) => does.test(action) && !says.test(quote),
    );
    if (unnamed)
      throw new Error(
        `用户说「${quote}」没有点到${unnamed.name}，不能当依据：用 ledger_request_permission 申请，他允许了再做`,
      );
    return { basis: `你说：${quote}` };
  }

  async function record(
    args: Readonly<Record<string, unknown>>,
    caller: Caller,
  ): Promise<string> {
    const result = text(args.result);
    const id = text(args.id);
    if (id) {
      const found = ledger.store
        .getState()
        .records.find((item) => item.id === id && item.source === "self");
      if (!found) throw new Error(`没有找到这条登记：${id}`);
      if (!result) throw new Error("请写明结果");
      await ledger.finish(found, {
        output: result,
        status: args.isFailed === true ? "failed" : "done",
      });
      return "结果已记下";
    }
    const action = text(args.action);
    if (!action) throw new Error("请写明要做什么");
    const project = deps.resolveProject(text(args.project));
    const { basis, permission } = basisOf(args, project, caller);
    const trigger = recorder.triggerOf(caller);
    if (permission?.isOnce) await ledger.use(permission.id, trigger);
    const saved = await ledger.create({
      by: "supervisor",
      ...speaker(caller),
      source: "self",
      title: action,
      status: "started",
      isAction: true,
      project,
      trigger,
      basis,
      ...(permission ? { permissionId: permission.id } : {}),
    });
    return `已登记，可以动手。做完用这个 ID 补上结果。\n登记 ID：${saved.id}`;
  }

  return (
    name: string,
    args: Readonly<Record<string, unknown>>,
    caller: Caller,
  ): Promise<string> => {
    switch (name) {
      case "ledger_list":
        return Promise.resolve(list(args, caller));
      case "ledger_request_permission":
        return request(args, caller);
      case "ledger_ask_first":
        return askFirst(args, caller);
      case "ledger_review":
        return review(args);
      case "ledger_record":
        return record(args, caller);
      default:
        return Promise.reject(new Error(`未知工具：${name}`));
    }
  };
}

export const isLedgerTool = (name: string) => name.startsWith("ledger_");
