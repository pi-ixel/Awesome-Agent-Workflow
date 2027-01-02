/** Bot 的配置：怎么存、怎么改、怎么撤回，建一个和去掉一个时各处都跟着变。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import {
  createBotAdvisor,
  parseIdeas,
  seenText,
  type BotIdea,
} from "../../../src/plugins/supervisor/bots/advisor.ts";
import {
  createBotConfig,
  editText,
  inSettings,
  ruleSource,
  tabOf,
  applyTo,
} from "../../../src/plugins/supervisor/bots/config.ts";
import { toolsFor } from "../../../src/plugins/supervisor/agent/definitions.ts";
import { stepSkills } from "../../../src/plugins/supervisor/bots/library.ts";
import { createBotLifecycle } from "../../../src/plugins/supervisor/bots/lifecycle.ts";
import {
  calledBots,
  mainBot,
  type Bot,
  type BotConfig,
} from "../../../src/plugins/supervisor/bots/model.ts";
import {
  createBots,
  mainFrom,
} from "../../../src/plugins/supervisor/bots/store.ts";
import { createMatterStore } from "../../../src/plugins/supervisor/matters/store.ts";
import { defaultSettings } from "../../../src/plugins/supervisor/settings/settings.ts";
import { createMemoryDocs } from "../../../src/plugins/supervisor/storage/docs.ts";
import { createCreation } from "../../../src/plugins/supervisor/ui/create/creation.ts";
import type { ScheduledTask } from "../../../src/plugins/scheduledTasks/service.ts";
import { seeded } from "./pluginRuntime.ts";

let legacy = {
  ...defaultSettings,
  rules: "提交信息用中文\n\n  测试跑全量  ",
  disabled: ["report"],
  isAuto: false,
  dailyLimit: 20,
};
const draft = (name: string, extra: Partial<BotConfig> = {}): BotConfig => ({
  ...mainFrom(defaultSettings),
  name,
  skills: [],
  isOpen: true,
  ...extra,
});

let docs = createMemoryDocs();
let bots = createBots({ docs, legacy: () => legacy });
const reload = async () => {
  bots = createBots({ docs, legacy: () => legacy });
  await bots.load();
};
beforeEach(async () => {
  docs = createMemoryDocs();
  await reload();
});

it("点名要谁来做的才算；只是说到这个词的不算", () => {
  const team = ["测试", "文案", "QA Bot"].map(
    (name) => ({ name }) as unknown as Bot,
  );
  const called = (said: string) =>
    calledBots(said, team).map(({ name }) => name);
  expect(called("改完直接叫测试测一遍")).toEqual(["测试"]);
  expect(called("做完交给「文案」写公告，再请 QA Bot 过一遍")).toEqual([
    "文案",
    "QA Bot",
  ]);
  for (const said of ["补一条测试", "测试都要过", "页面文案改一下"])
    expect(called(said)).toEqual([]);
});

describe("存下来", () => {
  it("没改过时照原来的设置，改过一次之后以这里的为准", async () => {
    expect(bots.main()).toMatchObject({
      name: "Supervisor",
      isAuto: false,
      dailyLimit: 20,
    });
    expect(bots.main().rules.map(({ text }) => text)).toEqual([
      "提交信息用中文",
      "测试跑全量",
    ]);
    expect(
      bots
        .main()
        .skills.filter(({ isOn }) => !isOn)
        .map(({ id }) => id),
    ).toEqual(["report"]);
    await bots.change(mainBot, () => ({ dailyLimit: 5 }));
    legacy.dailyLimit = 99;
    await reload();
    expect(bots.main().dailyLimit).toBe(5);
  });

  it("Supervisor 没单独选过 Agent 时跟着应用；以前自动记下的不算选过", async () => {
    const before = legacy;
    legacy = { ...legacy, agentId: "antigravity" };
    try {
      await reload();
      expect(bots.main().agentId).toBe("");
    } finally {
      legacy = before;
    }
    // 上一版记在这里的，也不算。
    await bots.change(mainBot, () => ({ agentId: "antigravity" }));
    await reload();
    expect(bots.main().agentId).toBe("");
    // 在设置里选的，一直用它；改回跟着应用也行。
    const pick = async (after: string) => {
      const patch = applyTo(bots.main(), {
        kind: "value",
        field: "agentId",
        before: bots.main().agentId,
        after,
      });
      await bots.change(mainBot, () => patch);
      await reload();
      return bots.main().agentId;
    };
    expect(await pick("codex")).toBe("codex");
    expect(await pick("")).toBe("");
  });

  it("名字不能空、不能重；Supervisor 去不掉", async () => {
    const { id } = await bots.create(draft("文案"));
    await expect(bots.create(draft(" 文案 "))).rejects.toThrow("已经有一个叫");
    await expect(bots.create(draft("  "))).rejects.toThrow("名字不能空着");
    await expect(
      bots.change(id, () => ({ name: "supervisor" })),
    ).rejects.toThrow("已经有一个叫");
    await expect(bots.remove(mainBot)).rejects.toThrow("不能删除");
    await reload();
    expect(bots.others().map(({ name }) => name)).toEqual(["文案"]);
  });

  it("有一份读不出来时只能看，不覆盖原数据", async () => {
    await docs.put("bot", [{ id: "bot-bad", at: 1, data: { name: "坏了" } }]);
    await reload();
    expect(bots.store.getState().error).toContain("读不出来");
    await expect(bots.create(draft("新的"))).rejects.toThrow("读不出来");
  });
});

describe("改和撤回", () => {
  const setAsk = vi.fn(() => Promise.resolve());
  const removeTimer = vi.fn(() => Promise.resolve());
  const open = () => {
    let at = 1_000;
    return createBotConfig({
      docs,
      bots,
      setAsk,
      removeTimer,
      now: () => (at += 1),
    });
  };
  beforeEach(() => vi.clearAllMocks());

  it("撤回只撤那一条，后来改的别的都在；那一条又改过的不盖掉", async () => {
    const { id } = await bots.create(draft("文案", { takes: ["公告"] }));
    const config = open();
    const source = { basis: "以后标题都短一点", threadId: id };
    const rule = await config.addRule(id, "标题不超过 15 个字", source);
    await config.edit(
      id,
      { kind: "item", field: "takes", after: "活动稿" },
      source,
    );
    expect(ruleSource(bots.get(id)!.rules[0]!)).toMatch(
      /依据：“以后标题都短一点”$/,
    );
    await config.undo(rule.id);
    expect(bots.get(id)).toMatchObject({
      rules: [],
      takes: ["公告", "活动稿"],
    });
    // 撤过的再撤没有反应。
    await config.undo(rule.id);
    const duty = await config.edit(
      id,
      { kind: "value", field: "duty", before: "", after: "写稿" },
      { basis: inSettings },
    );
    await bots.change(id, () => ({ duty: "写稿和改稿" }));
    await expect(config.undo(duty.id)).rejects.toThrow("之后又改过");

    // 重开之后还看得到，也还能撤。
    const again = open();
    await again.load();
    expect(again.store.getState().map(({ edit }) => editText(edit))).toEqual([
      "职责改为：写稿",
      "负责：活动稿",
      "规则：标题不超过 15 个字",
    ]);
  });

  it("权限和定时任务归别处管，这里请那边改，撤回也一样", async () => {
    const { id } = await bots.create(draft("文案"));
    const config = open();
    const source = { basis: "提到客户先问我", threadId: id };
    const ask = await config.edit(
      id,
      { kind: "ask", after: "提到客户" },
      source,
    );
    expect(setAsk).toHaveBeenLastCalledWith(
      id,
      undefined,
      "提到客户",
      "提到客户先问我",
    );
    await config.undo(ask.id);
    expect(setAsk).toHaveBeenLastCalledWith(id, "提到客户", undefined, "撤回");
    const timer = await config.edit(
      id,
      { kind: "timer", taskId: "t1", name: "写周报" },
      source,
    );
    await config.undo(timer.id);
    expect(removeTimer).toHaveBeenCalledWith("t1");
    expect([ask, timer].map(({ edit }) => tabOf(edit))).toEqual([
      "asks",
      "auto",
    ]);
  });

  it("共用的规则记一处，谁都看得到", async () => {
    const { id } = await bots.create(draft("文案"));
    const config = open();
    const { id: changeId } = await config.addRule(
      id,
      "先写结论",
      { basis: inSettings },
      true,
    );
    expect(bots.store.getState().common.map(({ text }) => text)).toEqual([
      "先写结论",
    ]);
    expect(bots.get(id)!.rules).toEqual([]);
    await config.undo(changeId);
    expect(bots.store.getState().common).toEqual([]);
  });
});

describe("建一个、去掉一个", () => {
  const open = async () => {
    const tasks: ScheduledTask[] = [];
    const matters = createMatterStore({ docs });
    await matters.load();
    const allow = vi.fn(() => Promise.resolve());
    const finish = vi.fn(() => Promise.resolve());
    const registered = new Set<string>();
    const lifecycle = createBotLifecycle({
      bots,
      ledger: { allow } as never,
      scheduledTasks: {
        store: { getState: () => ({ tasks }) },
        save: (task: Omit<ScheduledTask, "id" | "deleted">) => {
          tasks.push({
            ...task,
            id: `t${tasks.length + 1}`,
            deleted: false,
          });
          return Promise.resolve();
        },
        change: (id: string, patch: Partial<ScheduledTask>) => {
          const index = tasks.findIndex((task) => task.id === id);
          tasks[index] = { ...tasks[index]!, ...patch };
          return Promise.resolve();
        },
        registerExecutor: ({ id, name }: { id: string; name: string }) => {
          registered.add(`${id} ${name}`);
          return () => registered.delete(`${id} ${name}`);
        },
      } as never,
      matters,
      actions: { finish },
      threads: { ensure: () => Promise.resolve({} as never) },
      executorFor: ({ id, name }) =>
        ({ id: `supervisor:${id}`, name }) as never,
    });
    return { lifecycle, tasks, matters, allow, finish, registered };
  };
  const weekly = {
    name: "写周报",
    prompt: "汇总这周的进展",
    schedule: { kind: "daily", time: "16:00", timeZone: "local" },
  } as const;

  it("一次建全：配置、先问的事、定时任务都是它自己的；改名后定时任务那边跟着变", async () => {
    const { lifecycle, tasks, allow, registered } = await open();
    const { id } = await lifecycle.create({
      config: draft("周报"),
      asks: ["结果验收"],
      timers: [weekly],
    });
    expect(allow).toHaveBeenCalledWith({
      action: "结果验收",
      isAsk: true,
      project: null,
      bot: id,
    });
    expect(tasks).toMatchObject([
      { name: "写周报", executor: `supervisor:${id}` },
    ]);
    await bots.change(id, () => ({ name: "汇报" }));
    expect([...registered]).toEqual([`supervisor:${id} 汇报`]);
  });

  it("去掉后不悬着：定时任务停掉，用户交代的归回 Supervisor，交来的告诉它不做了", async () => {
    const { lifecycle, tasks, matters, finish, registered } = await open();
    const { id } = await lifecycle.create({
      config: draft("周报"),
      asks: [],
      timers: [weekly],
    });
    const own = seeded({ owner: id, title: "用户交代的" });
    const given = seeded({
      owner: id,
      title: "交来的",
      parent: { matterId: "m-x", workId: "w1" },
    });
    await matters.create(own);
    await matters.create(given);
    await lifecycle.remove(id);
    expect(tasks[0]!.deleted).toBe(true);
    expect(matters.get(own.id)!.owner).toBeUndefined();
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(
      given.id,
      "dropped",
      "「周报」已经删除",
      "supervisor",
    );
    expect(bots.get(id)).toBeUndefined();
    expect(registered.size).toBe(0);
  });
});

describe("最近反复做的几类", () => {
  const reply = `看了一遍，结果如下：
\`\`\`json
{"kinds":[{"title":"整理周报","say":"把这周的进展汇总成周报","sessions":[1,2,3,"x"],},{"say":"没写叫什么"}]}
\`\`\``;

  it("多写了几句、多了逗号也读得出来；没写叫什么的不要", () => {
    expect(parseIdeas(reply, (indexes) => `${indexes.length} 次`)).toEqual([
      {
        id: "k-0-整理周报",
        title: "整理周报",
        seen: "3 次",
        say: "建一个专门整理周报的 Bot：把这周的进展汇总成周报",
      },
    ]);
    expect(() => parseIdeas("没有", () => "")).toThrow("没有归纳出来");
  });

  const day = 86_400_000;
  const friday = new Date(2026, 11, 25, 16).getTime();
  const hit = (at: number, title = "写周报") =>
    ({
      sessionId: `s${at}`,
      workspacePath: "D:/dev/web",
      agentId: "agent",
      title,
      updatedAt: new Date(at).toISOString(),
      previews: [{ role: "user", text: "把这周的进展汇总一下" }],
    }) as never;

  it("做过几次按它举出的会话数：固定在星期几的写出来，举不出两次的不算", () => {
    const hits = [0, 7, 14].map((ago) => hit(friday - ago * day));
    expect(seenText(hits, [1, 2, 3, 3])).toBe("每周五，最近 3 次");
    expect(seenText([...hits, hit(friday - day)], [1, 2, 4])).toBe(
      "近 30 天 3 次",
    );
    expect(seenText(hits, [1, 9])).toBe("");
  });

  it("同一天只问一次；没问成的下次再问；没有几个会话时不问", async () => {
    const ask = vi
      .fn<(text: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error("断网"))
      .mockResolvedValue(reply);
    let hits = [hit(friday)];
    const advisor = createBotAdvisor({
      search: () => Promise.resolve({ hits } as never),
      excludedProjects: () => [],
      copies: () => [],
      projectName: () => "web",
      bots: () => bots.others(),
      ask,
      now: () => friday,
    });
    expect(await advisor.recent()).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
    hits = [0, 7, 14].map((ago) => hit(friday - ago * day));
    await bots.create(draft("文案"));
    await expect(advisor.recent()).rejects.toThrow("断网");
    expect((await advisor.recent())[0]!.seen).toBe("每周五，最近 3 次");
    await advisor.recent();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1]![0]).toContain("已经有这些 Bot 了");
  });

  it("看出来的存下来：重启后不用再问；存坏了就重新看", async () => {
    let raw: string | null = null;
    const ask = vi.fn(() => Promise.resolve(reply));
    const advisorOf = () =>
      createBotAdvisor({
        search: () =>
          Promise.resolve({
            hits: [0, 7, 14].map((ago) => hit(friday - ago * day)),
          } as never),
        excludedProjects: () => [],
        copies: () => [],
        projectName: () => "web",
        bots: () => bots.others(),
        ask,
        saved: { read: () => raw, write: (next) => (raw = next) },
        now: () => friday,
      });
    const first = advisorOf();
    expect(first.known()).toBeUndefined();
    const [idea] = await first.recent();
    const second = advisorOf();
    expect(second.known()).toEqual([idea]);
    expect(await second.recent()).toEqual([idea]);
    expect(ask).toHaveBeenCalledOnce();
    raw = '{"key":"x","found":[{"id":"k"}]}';
    expect(advisorOf().known()).toBeUndefined();
  });
});

describe("新建的对话", () => {
  const idea: BotIdea = { id: "k", title: "周报", seen: "3 次", say: "建" };
  const open = ({
    threads = {},
    plans = {},
    known,
    recent = () => Promise.resolve([idea]),
    isSent = true,
  }: {
    readonly threads?: Readonly<Record<string, number>>;
    readonly plans?: Readonly<Record<string, "open" | "made" | "dropped">>;
    readonly known?: readonly BotIdea[];
    readonly recent?: () => Promise<readonly BotIdea[]>;
    readonly isSent?: boolean;
  } = {}) => {
    const opened: string[] = [];
    const ensure = vi.fn(() => Promise.resolve({} as never));
    const unsend = vi.fn();
    const creation = createCreation({
      threads: {
        store: createStore(() => ({
          threads: Object.fromEntries(
            Object.entries(threads).map(([id, updatedAt]) => [
              id,
              { id, updatedAt },
            ]),
          ),
        })) as never,
        ensure,
      },
      plans: {
        latest: (id) => (plans[id] && { status: plans[id] }) as never,
        send: () => "- 周报：「周五」改成「周四」",
        unsend,
        make: () => bots.create(draft("周报")),
      },
      lifecycle: { create: ({ config }) => bots.create(config) },
      bots: bots.others,
      openThread: (id) => void opened.push(id),
      send: () => Promise.resolve(isSent),
      advisor: { recent, known: () => known },
    });
    return { creation, opened, ensure, unsend };
  };

  it("接着最近一段没谈完的；建成了、不要了的不再接，另开一段", async () => {
    const threads = { main: 9, "new-bot-a": 1, "new-bot-b": 2 };
    const going = open({ threads });
    await going.creation.open();
    expect(going.opened).toEqual(["new-bot-b"]);
    for (const status of ["made", "dropped"] as const) {
      const over = open({ threads, plans: { "new-bot-b": status } });
      await over.creation.open();
      expect(over.ensure).toHaveBeenCalledWith(over.opened[0], "新建 Bot");
      expect(over.opened[0]).toMatch(/^new-bot-\w{6}$/);
    }
  });

  it("自己填的先建一个空的，重名的加数字；没写负责什么之前不列给 Supervisor 派活", async () => {
    const { creation } = open();
    expect((await creation.blank()).name).toBe("新 Bot");
    expect((await creation.blank()).name).toBe("新 Bot2");
    expect(bots.roster().map(({ name }) => name)).not.toContain("新 Bot");
  });

  it("写的几处没送到时还算没交", async () => {
    const { creation, unsend } = open({ isSent: false });
    await expect(creation.submit("new-bot-a")).rejects.toThrow("没有送到");
    expect(unsend).toHaveBeenCalledWith("new-bot-a");
  });

  it("上次看出来的马上列出来，在后台重新看，不当面换掉；没有时看出来再列", async () => {
    const newer = { ...idea, id: "newer" };
    const recent = vi.fn(() => Promise.resolve([newer]));
    const { creation } = open({ recent, known: [idea] });
    creation.read();
    await Promise.resolve();
    expect(recent).toHaveBeenCalledOnce();
    expect(creation.store.getState().recent).toEqual([idea]);
    const { creation: first } = open({ recent });
    first.read();
    await vi.waitFor(() =>
      expect(first.store.getState().recent).toEqual([newer]),
    );
  });
});

it("处理一件事的步骤一直都在：以前停用过的重新启用，改写的留着；其他工作照旧停用", () => {
  const main = mainFrom({
    ...defaultSettings,
    disabled: ["discuss", "report"],
  });
  const isOn = (id: string) =>
    main.skills.find((skill) => skill.id === id)?.isOn;
  expect(stepSkills.map(isOn)).toEqual(stepSkills.map(() => true));
  expect(isOn("report")).toBe(false);
  // 停用的工作，工具也收起来。
  const names = (skills: Bot["skills"]) =>
    toolsFor({ ...main, skills }).map(({ name }) => name);
  expect(names(main.skills)).toContain("bot_create");
  expect(
    names(
      main.skills.map((skill) =>
        skill.id === "create" ? { ...skill, isOn: false } : skill,
      ),
    ),
  ).not.toContain("bot_create");
});
