/** 账本：许可只能由人给，做过的事由程序记。 */
import { describe, expect, it, vi } from "vitest";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import type { Matter } from "../../../src/plugins/supervisor/matters/model.ts";
import type { Caller } from "../../../src/plugins/supervisor/agent/caller.ts";
import { createLedgerTools } from "../../../src/plugins/supervisor/agent/ledgerTools.ts";
import { webviewStorage } from "../../../src/plugins/host/storage/storage.ts";
import {
  askRules,
  asksOf,
  choicesOf,
  createLedger,
  decisionContent,
  isOwnChoice,
  needsAcceptance,
  parseLines,
  parsePermissions,
  permissionsKey,
  pushAction,
  pushProjects,
  type Permission,
} from "../../../src/plugins/supervisor/ledger/ledger.ts";
import {
  createRecorder,
  isOwnTool,
  ownToolTitle,
} from "../../../src/plugins/supervisor/ledger/recorder.ts";
import { createBoard } from "../../../src/plugins/taskBoard/board/state.ts";
import {
  reviewKey,
  seedReview,
} from "../../../src/plugins/supervisor/schedules/review.ts";
import { api, settle, web } from "./harness.ts";

const caller: Caller = {
  threadId: "main",
  target: { workspacePath: web, agentKey: "any", sessionId: "s" },
  matterId: null,
  isUnattended: false,
};
/** 定时任务自动开始的那段对话。 */
const scheduled: Caller = {
  ...caller,
  threadId: "run-1",
  turn: { kind: "schedule", id: "run-1", text: "写日报" },
  isUnattended: true,
};
const attended: Caller = {
  ...scheduled,
  turn: { kind: "user", text: "允许：删除 dist 目录（只这一次）" },
  isUnattended: false,
};

function setup(matters: () => readonly Matter[] = () => []) {
  const lines: string[] = [];
  const disk = { permissions: null as string | null, failure: "" };
  const open = () =>
    createLedger({
      append: (line) => {
        if (disk.failure) return Promise.reject(new Error(disk.failure));
        lines.push(line);
        return Promise.resolve();
      },
      read: () => Promise.resolve({ lines, hasMore: false }),
      readPermissions: () => disk.permissions,
      writePermissions: (raw) => {
        disk.permissions = raw;
        return Promise.resolve();
      },
    });
  const ledger = open();
  const said: string[] = ["看看进度"];
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const recorder = createRecorder({
    ledger,
    // 定时任务的要求是程序发的，不算用户说的话。
    userMessages: ({ isUnattended }) => (isUnattended ? [] : said),
    tasks: () => board.store.getState().tasks,
    matters,
    schedules: () => new Map(),
    agentId: () => "any",
  });
  const run = createLedgerTools({
    ledger,
    recorder,
    resolveProject: (input) => input || null,
    projectName: (path) => path,
  });
  return {
    lines,
    disk,
    open,
    ledger,
    said,
    board,
    recorder,
    scheduled: (name: string, args: Record<string, unknown> = {}) =>
      run(name, args, scheduled),
    /** 用户来到那段对话里说话之后。 */
    attended: (name: string, args: Record<string, unknown> = {}) =>
      run(name, args, attended),
    tool: (name: string, args: Record<string, unknown> = {}) =>
      run(name, args, caller),
    records: () => ledger.store.getState().records,
    permissions: () => ledger.store.getState().permissions,
    /** 申请过或给过的动手许可，不含先问他的几类。 */
    grants: () =>
      ledger.store.getState().permissions.filter(({ isAsk }) => !isAsk),
  };
}

describe("许可", () => {
  it("没有依据不能登记；人允许后才行，允许一次的只能用一次", async () => {
    const test = setup();
    const action = { action: "运行 npm install", project: web };
    await expect(test.tool("ledger_record", action)).rejects.toThrow(
      "还没有依据",
    );
    await test.tool("ledger_request_permission", {
      ...action,
      reason: "缺依赖",
    });
    const id = test.permissions()[0]!.id;
    await expect(
      test.tool("ledger_record", { ...action, permissionId: id }),
    ).rejects.toThrow("还没有决定");
    // 同样的申请不重复问。
    expect(
      await test.tool("ledger_request_permission", {
        ...action,
        reason: "缺依赖",
      }),
    ).toContain("还在等");
    expect(test.grants()).toHaveLength(1);

    await test.ledger.decide(id, "once");
    const saved = await test.tool("ledger_record", {
      ...action,
      permissionId: id,
    });
    const recordId = saved.split("登记 ID：")[1]!;
    await test.tool("ledger_record", { id: recordId, result: "装好了" });
    expect(test.records()[0]).toMatchObject({
      title: action.action,
      status: "done",
      output: "装好了",
      basis: `许可：${action.action}`,
    });
    await expect(
      test.tool("ledger_record", { ...action, permissionId: id }),
    ).rejects.toThrow("不能用了");
  });

  it("一直允许的只限那个项目，撤回后不能再用，重启后还在", async () => {
    const test = setup();
    const { id } = await test.ledger.allow({
      action: "运行测试",
      project: web,
    });
    const entry = { action: "运行测试", permissionId: id };
    await test.tool("ledger_record", { ...entry, project: web });
    await test.tool("ledger_record", { ...entry, project: web });
    await expect(
      test.tool("ledger_record", { ...entry, project: api }),
    ).rejects.toThrow("只限项目");
    expect(test.open().store.getState().permissions[0]).toMatchObject({
      id,
      status: "allowed",
    });
    await test.ledger.revoke(id);
    await expect(
      test.tool("ledger_record", { ...entry, project: web }),
    ).rejects.toThrow("不能用了");
  });

  it("收不回来的只能一次一次给；推送一直允许只放开这个项目的功能分支", async () => {
    const test = setup();
    const ask = async (action: string, project: string | null = web) => {
      await test.ledger.request({ action, project, reason: "要用" });
      return test.permissions()[0]!;
    };
    for (const action of ["删除 dist", "发邮件给客户", "推送到 main 分支"]) {
      const { id } = await ask(action);
      expect(choicesOf(test.ledger.permission(id))).toHaveLength(2);
      await expect(test.ledger.decide(id, "always")).rejects.toThrow(
        "只能允许一次",
      );
      await test.ledger.decide(id, "deny");
    }
    const { id } = await ask("git push origin feature/a");
    await test.ledger.decide(id, "always");
    expect(pushProjects(test.permissions())).toMatchObject([
      { id, action: pushAction, project: web },
    ]);
    const push = (action: string, project = web) =>
      test.tool("ledger_record", { action, project, permissionId: id });
    expect(await push("推送 feature/b")).toContain("可以动手");
    await expect(push("推送到主分支")).rejects.toThrow("只限功能分支");
    await expect(push("强制推送 feature/b")).rejects.toThrow("只限功能分支");
    await expect(push("推送 feature/b", api)).rejects.toThrow("只限项目");
    expect(askRules(test.permissions())).toContain(web);
    await test.ledger.revoke(id);
    await expect(push("推送 feature/b")).rejects.toThrow("不能用了");
  });

  it("用户的原话以对话里真说过为准，不能去掉前面的“不要”", async () => {
    const test = setup();
    test.said.push(
      "不要直接改配置文件\n测试你自己跑一下",
      "拒绝：推送代码到远端",
    );
    const record = (userSaid: string) =>
      test.tool("ledger_record", { action: "动手", userSaid });
    for (const quote of [
      "你可以直接提交",
      "直接改配置文件",
      "推送代码到远端",
      "改",
    ])
      await expect(record(quote)).rejects.toThrow("没有说过");
    expect(await record("测试你自己跑一下")).toContain("可以动手");
    // 点按钮给的许可走许可 ID，不能当原话反复用。
    test.said.push("允许：推送代码（只这一次）");
    await expect(record("允许：推送代码（只这一次）")).rejects.toThrow(
      "permissionId",
    );
  });

  it("提交、推送、删除要用户的话里点到它，「可以收尾了」不能当依据", async () => {
    const test = setup();
    test.said.push("看过了，没问题，可以收尾了", "帮我把改动提交一下");
    const record = (action: string, userSaid: string) =>
      test.tool("ledger_record", { action, userSaid });
    await expect(
      record(
        "把三个项目的改动各做一次 git commit",
        "看过了，没问题，可以收尾了",
      ),
    ).rejects.toThrow("没有点到提交代码");
    await expect(
      record("提交并推送到远端", "帮我把改动提交一下"),
    ).rejects.toThrow("没有点到推送");
    expect(
      await record("提交三个项目的改动，不推送", "帮我把改动提交一下"),
    ).toContain("可以动手");
  });

  it("没人在场时只认长期许可，定时任务里的要求不算；人来说话后照常", async () => {
    const test = setup();
    const action = { action: "删除 dist 目录", project: web };
    await expect(
      test.scheduled("ledger_record", {
        ...action,
        userSaid: "清理 dist 目录然后写日报",
      }),
    ).rejects.toThrow("没有说过");

    expect(
      await test.scheduled("ledger_request_permission", {
        ...action,
        reason: "要求里提到",
      }),
    ).toContain("用户现在不在");
    const pending = test.permissions()[0]!;
    expect(pending.sessionId).toBe("s");
    expect(test.records()[0]).toMatchObject({
      trigger: { text: "写日报", isScheduled: true, id: "run:run-1" },
    });
    await test.ledger.decide(pending.id, "once");
    expect(await test.scheduled("ledger_list")).toContain(
      "没有另外允许你亲自动手做",
    );
    await expect(
      test.scheduled("ledger_record", { ...action, permissionId: pending.id }),
    ).rejects.toThrow("用户在场时");

    const always = await test.ledger.allow({
      action: "运行测试",
      project: web,
    });
    expect(
      await test.scheduled("ledger_record", {
        action: "运行测试",
        project: web,
        permissionId: always.id,
      }),
    ).toContain("可以动手");

    expect(
      await test.attended("ledger_record", {
        ...action,
        permissionId: pending.id,
      }),
    ).toContain("可以动手");
  });

  it("许可记录损坏时不覆盖，也不能给出新许可", async () => {
    const test = setup();
    test.disk.permissions = "{";
    const ledger = test.open();
    expect(ledger.store.getState().error).toContain("无法读取");
    await expect(
      ledger.allow({ action: "运行测试", project: null }),
    ).rejects.toThrow("无法读取");
    expect(test.disk.permissions).toBe("{");
  });

  it("没存下时不生效，账本写明没做成；配置键已登记", async () => {
    const lines: string[] = [];
    const ledger = createLedger({
      append: (line) => {
        lines.push(line);
        return Promise.resolve();
      },
      read: () => Promise.resolve({ lines, hasMore: false }),
      readPermissions: () => null,
      writePermissions: () => Promise.reject(new Error("磁盘已满")),
    });
    await expect(
      ledger.allow({ action: "运行测试", project: null }),
    ).rejects.toThrow("磁盘已满");
    expect(
      ledger.store.getState().permissions.filter(({ isAsk }) => !isAsk),
    ).toEqual([]);
    expect(parseLines(lines)).toMatchObject([
      { title: "允许：运行测试", status: "failed", output: "磁盘已满" },
    ]);
    await webviewStorage.setConfigurationItems!({ [permissionsKey]: "{}" });
    localStorage.removeItem(permissionsKey);
  });
});

describe("记录", () => {
  it("改动记下前后和起因，重新读出来仍是一条", async () => {
    const test = setup();
    const id = await test.board.create({ title: "发布说明", project: web });
    const other = await test.board.create({ title: "别的", project: web });
    test.said.push("发布说明先放到进行中");
    await test.recorder.record(
      { name: "board_move_task", args: { taskId: id } },
      caller,
      async () => {
        // 这期间人改了别的任务，不算在它头上。
        await test.board.change(other, { notes: "人写的" });
        await test.board.move(id, "doing");
        return "好了";
      },
    );
    const reopened = test.open();
    await reopened.load();
    expect(reopened.store.getState().records).toHaveLength(1);
    expect(reopened.store.getState().records[0]).toMatchObject({
      title: "移动任务",
      status: "done",
      trigger: { text: "发布说明先放到进行中", agentId: "any" },
      changes: [
        {
          id,
          fields: [{ name: "状态", before: "待办", after: "进行中" }],
        },
      ],
    });
    expect(test.lines).toHaveLength(2);
  });

  it("没人在场时不改看板和定时任务，可以查看和记下事项", async () => {
    const test = setup();
    const execute = vi.fn(() => Promise.resolve("好了"));
    const call = (name: string, from = scheduled) =>
      test.recorder.record({ name, args: {} }, from, execute);
    for (const name of [
      "board_create_task",
      "board_move_task",
      "schedule_save",
    ])
      await expect(call(name)).rejects.toThrow("用户现在不在");
    expect(execute).not.toHaveBeenCalled();
    await call("session_find");
    await call("matter_open");
    await call("board_create_task", attended);
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("决定记下依据，交给决定的是这一条；人撤回后标在同一条上", async () => {
    const test = setup();
    let given: string | undefined;
    await test.recorder.record(
      {
        name: "matter_end",
        args: { outcome: "completed", basis: "完成标准", result: "做完了" },
      },
      caller,
      (started) => {
        given = started?.id;
        return Promise.resolve("已经结束");
      },
    );
    const [record] = test.records();
    expect(record).toMatchObject({
      id: given,
      title: "结束事项",
      basis: "完成标准",
      status: "done",
    });
    await test.ledger.markOutcome(given!, "withdrawn");
    const reopened = test.open();
    await reopened.load();
    expect(reopened.store.getState().records).toEqual([
      expect.objectContaining({ id: given, outcome: "withdrawn" }),
    ]);
  });

  it("留下用户的原话：同一句只记一次，反问后又说的接在后面", async () => {
    const test = setup();
    await test.recorder.record(
      {
        name: "matter_ask",
        args: {
          text: "**券**能不能叠加？",
          reply: "不能叠加",
          category: "规则",
        },
      },
      caller,
      () => Promise.resolve("已经放到「等你」"),
    );
    const { id } = test.records()[0]!;
    expect(await test.tool("ledger_list")).toContain("后来：用户还没处理");
    await test.ledger.markOutcome(id, "replied", "为什么不能？");
    await test.ledger.markOutcome(id, "replied", "为什么不能？");
    await test.ledger.markOutcome(id, "replied", "那最多叠两张");
    expect(test.records()[0]).toMatchObject({
      outcome: "replied",
      said: "为什么不能？\n那最多叠两张",
    });
    // 开始、做完各一行，两句话各一行；重复的那句不写。
    expect(test.lines).toHaveLength(4);
    const listed = await test.tool("ledger_list");
    expect(listed).toContain("请示");
    expect(listed).toContain("内容：**券**能不能叠加？");
    expect(listed).toContain("后来：用户回了，他说：为什么不能？ 那最多叠两张");
  });

  it("撤回或纠正之后，在那个事项里接着说的第一句记作原因", async () => {
    const test = setup();
    const inMatter = { ...caller, threadId: "m-1", matterId: "m-1" };
    for (const text of ["变量叫 total", "文案用「满减」"])
      await test.recorder.record(
        {
          name: "work_say",
          args: {
            id: "m-1",
            text: "接着做",
            ownChoice: { what: text, basis: "默认处理", category: "命名" },
          },
        },
        inMatter,
        () => Promise.resolve("说了"),
      );
    const [second, first] = test.records();
    await test.ledger.explain("m-1", "接着做");
    await test.ledger.markOutcome(first!.id, "corrected");
    await test.ledger.explain("m-2", "别的事");
    await test.ledger.explain("m-1", "应该叫 amount");
    await test.ledger.explain("m-1", "再跑一遍测试");
    expect(test.records().map(({ id, said }) => [id, said])).toEqual([
      [second!.id, undefined],
      [first!.id, "应该叫 amount"],
    ]);
  });

  it("核对完交给用户验收的算交给他；他说了通过的不算替他定", async () => {
    let waiting: string | undefined;
    const matter = {
      id: "m-1",
      title: "满减",
      goal: "满 300 减 50",
      criteria: [],
      works: [],
      decisions: [],
    } as unknown as Matter;
    const test = setup(() => [
      waiting
        ? {
            ...matter,
            waiting: { kind: "review", text: "", at: 0, recordId: waiting },
          }
        : matter,
    ]);
    const end = (extra: object, isHanded = false) =>
      test.recorder.record(
        {
          name: "matter_end",
          args: { id: "m-1", outcome: "completed", result: "好了", ...extra },
        },
        caller,
        (started) => {
          waiting = isHanded ? started?.id : undefined;
          return Promise.resolve("好了");
        },
      );
    await end({}, true);
    expect(test.records()[0]).toMatchObject({
      decision: "ask_user",
      category: "做完验收",
    });
    await end({ userSaid: "可以了" });
    expect(test.records()[0]!.decision).toBeUndefined();
    await end({});
    expect(test.records()[0]!.decision).toBe("complete");
  });

  it("账本写不进去时不执行改动，查看照常", async () => {
    const test = setup();
    test.disk.failure = "磁盘已满";
    const execute = vi.fn(() => Promise.resolve("好了"));
    await expect(
      test.recorder.record(
        { name: "board_create_task", args: { title: "a" } },
        caller,
        execute,
      ),
    ).rejects.toThrow("没有执行，账本写不进去：磁盘已满");
    expect(execute).not.toHaveBeenCalled();
    expect(
      await test.recorder.record(
        { name: "board_list_tasks", args: {} },
        caller,
        execute,
      ),
    ).toBe("好了");
  });

  it("Agent 自带工具的改动和命令也记，只看不改的和自己的工具不重复记", async () => {
    const test = setup();
    const emit = (event: Record<string, unknown>) =>
      test.recorder.observe(
        { sessionId: "s", ...event } as unknown as SessionEvent,
        caller,
      );
    emit({ type: "tool_call", toolCallId: "1", kind: "read", title: "a.ts" });
    emit({
      type: "tool_call",
      toolCallId: "2",
      kind: "execute",
      title: "mcp__aaw-supervisor__board_move_task",
    });
    emit({
      type: "tool_call",
      toolCallId: "3",
      kind: "edit",
      title: "edit",
      status: "pending",
      rawInput: {},
    });
    emit({
      type: "tool_call_update",
      toolCallId: "3",
      title: "src/a.ts",
      status: "in_progress",
      rawInput: { path: "src/a.ts" },
    });
    emit({ type: "tool_call_update", toolCallId: "3", status: "completed" });
    emit({ type: "tool_call_update", toolCallId: "3", status: "completed" });
    await settle();
    expect(test.records()).toHaveLength(1);
    expect(test.records()[0]).toMatchObject({
      source: "seen",
      title: "改文件：src/a.ts",
      input: '{"path":"src/a.ts"}',
      status: "done",
      isAction: true,
    });
  });

  it("问做过什么时能查到改动和起因，默认不列查看", async () => {
    const test = setup();
    const list = () => Promise.resolve("");
    await test.recorder.record(
      { name: "board_list_tasks", args: {} },
      caller,
      list,
    );
    test.said.push("记一条写周报");
    await test.recorder.record(
      { name: "board_create_task", args: { title: "写周报" } },
      caller,
      async () => {
        await test.board.create({ title: "写周报" });
        return "好了";
      },
    );
    const output = await test.tool("ledger_list");
    expect(output).toContain("新建任务");
    expect(output).toContain("「写周报」新建");
    expect(output).toContain("起因：记一条写周报");
    expect(output).not.toContain("查看任务看板");
    expect(await test.tool("ledger_list", { includeReads: true })).toContain(
      "查看任务看板",
    );
  });
});

describe("授权", () => {
  const names = (list: readonly Permission[]) =>
    asksOf(list).map(({ action }) => action);

  it("先问人的几类事从常见的几类起步，能加、改名、去掉；没列的由它自己定", async () => {
    const test = setup();
    expect(names(test.permissions())).toEqual([
      "功能取舍",
      "结果验收",
      "修改接口",
      "修改表结构",
      "安装依赖",
    ]);
    const { id } = await test.ledger.allow({
      isAsk: true,
      action: "发版",
      project: null,
    });
    await test.ledger.rename(id, "发布版本");
    const acceptance = asksOf(test.permissions()).find(
      ({ action }) => action === "结果验收",
    )!;
    expect(needsAcceptance(test.permissions())).toBe(true);
    await test.ledger.revoke(acceptance.id);
    expect(needsAcceptance(test.permissions())).toBe(false);
    const wanted = [
      "功能取舍",
      "修改接口",
      "修改表结构",
      "安装依赖",
      "发布版本",
    ];
    expect(names(test.permissions())).toEqual(wanted);
    // 收不回来的几类始终在，不靠人加。
    expect(askRules(test.permissions())).toContain(
      `先问用户的事：删除、推送、对外发送、花钱、${wanted.join("、")}。`,
    );
    // 去掉过的，重新打开也不会又冒出来。
    expect(names(test.open().store.getState().permissions)).toEqual(wanted);
  });

  it("以前的三档放手换成要先问的几类，不比原来更放手；写明不用问的照旧不问", () => {
    const item = (extra: object) => ({
      id: `p-${JSON.stringify(extra)}`,
      action: "",
      project: null,
      reason: "",
      status: "allowed",
      askedAt: 1,
      decidedAt: 2,
      ...extra,
    });
    const stance = (value: string, key?: string) =>
      item({
        scope: "stance",
        stance: value,
        ...(key ? { environment: { key, label: key } } : {}),
      });
    const read = (
      permissions: readonly object[],
      environments: readonly string[] = [],
    ) =>
      parsePermissions(
        JSON.stringify({
          version: 1,
          environments: environments.map((key) => ({ key, label: key })),
          permissions,
        }),
      );
    const strict = ["代码写法", "命名", "功能取舍", "结果验收"];
    expect(names(read([stance("ask")]))).toEqual(strict);
    expect(names(read([stance("routine")]))).toEqual(["功能取舍"]);
    expect(names(read([stance("free")]))).toEqual([]);
    // 更早按模型分别设的取最严的；用过没设的算都问。
    const both = [stance("free", "a"), stance("routine", "b")];
    expect(names(read(both, ["a", "b"]))).toEqual(["功能取舍"]);
    expect(names(read(both, ["a", "b", "c"]))).toEqual(strict);

    const upgraded = read([
      stance("ask"),
      item({ scope: "decision", action: "变量命名" }),
      item({ scope: "decision", action: "改接口", isAsk: true }),
      item({ action: "运行测试", isFree: true }),
      item({ scope: "decision", action: "写注释", status: "pending" }),
    ]);
    expect(names(upgraded)).toEqual([
      "改接口",
      "代码写法",
      "功能取舍",
      "结果验收",
    ]);
    expect(
      upgraded.filter(({ isAsk }) => !isAsk).map(({ action }) => action),
    ).toEqual(["运行测试"]);
  });

  it("人在对话里说了以后要不要先问，照原话改；编的话不行，收不回来的去不掉", async () => {
    const test = setup();
    const change = (category: string, isAsked: boolean, userSaid: string) =>
      test.tool("ledger_ask_first", { category, isAsked, userSaid });
    test.said.push("以后发版都要先问我", "命名和装依赖不用问我，推送也不用");
    await expect(change("发版", true, "以后什么都要问我")).rejects.toThrow(
      "没有说过",
    );
    expect(await change("发版", true, "以后发版都要先问我")).toContain(
      "已经记下",
    );
    expect(asksOf(test.permissions()).at(-1)).toMatchObject({
      action: "发版",
      reason: "你说：以后发版都要先问我",
    });
    expect(await change("发版", true, "以后发版都要先问我")).toContain(
      "本来就先问用户",
    );
    const said = "命名和装依赖不用问我，推送也不用";
    expect(await change("安装依赖", false, said)).toContain("去掉「安装依赖」");
    expect(names(test.permissions())).not.toContain("安装依赖");
    expect(await change("命名", false, said)).toContain("本来就由你自己定");
    await expect(change("删除", false, said)).rejects.toThrow("去不掉");
    // 推送只能按项目放开，没说哪个项目要问清楚。
    await expect(change("推送", false, said)).rejects.toThrow("哪个项目");
    await expect(change("推送到主分支", false, said)).rejects.toThrow();
    // 这不是动手做事的许可。
    await expect(
      test.tool("ledger_record", {
        action: "发版",
        permissionId: asksOf(test.permissions()).at(-1)!.id,
      }),
    ).rejects.toThrow("不是允许你动手");
    const listed = await test.tool("ledger_list");
    expect(listed).toContain("先问用户的事：");
    expect(listed).toContain("发版");
    expect(listed).toContain("用户没有另外允许你亲自动手做什么");

    const open = { category: "推送", isAsked: false, project: web };
    expect(
      await test.tool("ledger_ask_first", { ...open, userSaid: said }),
    ).toContain("不用先问");
    expect(pushProjects(test.permissions())).toMatchObject([{ project: web }]);
  });

  it("替人做的决定记下类别和环境，列出后来怎样了", async () => {
    const test = setup();
    const recorder = createRecorder({
      ledger: test.ledger,
      userMessages: () => [],
      tasks: () => [],
      matters: () => [],
      schedules: () => new Map(),
      agentId: () => "any",
      environmentOf: () => "OpenCode · GPT-5",
    });
    const look: Caller = {
      ...caller,
      threadId: "m-1",
      matterId: "m-1",
      turn: { kind: "work", text: "「加折扣」停下了，来核对" },
      isUnattended: true,
    };
    for (const id of ["a", "b"])
      await recorder.record(
        {
          name: "matter_end",
          args: {
            outcome: "completed",
            basis: "完成标准",
            category: `类别${id}`,
          },
        },
        look,
        () => Promise.resolve("已经结束"),
      );
    expect(test.records()[0]).toMatchObject({
      title: "结束事项",
      category: "类别b",
      environment: "OpenCode · GPT-5",
    });
    await test.ledger.markOutcome(test.records()[0]!.id, "withdrawn");
    const listed = await test.tool("ledger_list");
    expect(listed).toContain("类别：类别b；后来：用户撤回了");
    expect(listed).toContain("类别：类别a；后来：没有异议");
  });
});

describe("复盘", () => {
  it("按类别数好决定和人的反应，往回读到够早为止", async () => {
    const now = Date.now();
    const lines: string[] = [];
    const decision = (
      id: string,
      kind: "continue" | "complete" | "ask_user",
      category: string,
      outcome?: string,
      at = now - 3_600_000,
      extra: Readonly<Record<string, string>> = {},
    ) =>
      lines.push(
        JSON.stringify({
          id,
          at,
          by: "supervisor",
          source: "tool",
          title: "决定",
          status: "done",
          decision: kind,
          category,
          ...(outcome ? { outcome } : {}),
          ...extra,
        }),
      );
    decision(
      "old",
      "complete",
      "测试全过即可验收的改动",
      undefined,
      now - 9 * 86_400_000,
    );
    decision("a1", "ask_user", "测试全过即可验收的改动", "accepted");
    decision("a2", "ask_user", "测试全过即可验收的改动", "accepted");
    decision("a3", "ask_user", "测试全过即可验收的改动");
    decision("f1", "ask_user", "折扣比例", "followed");
    decision("o1", "ask_user", "折扣比例", "overridden");
    decision("o2", "ask_user", "折扣比例", "replied", undefined, {
      input: JSON.stringify({ text: "会员打几折？", reply: "按 85 折" }),
      said: "85 折吧\n新会员 9 折",
    });
    decision("c1", "continue", "变量命名");
    decision("c2", "continue", "变量命名", "corrected", undefined, {
      input: JSON.stringify({ text: "变量叫 total" }),
      said: "应该叫 amount",
    });
    decision("w1", "complete", "改动 README", "withdrawn");
    // 后面一大串查看，第一页读不到前面的决定。
    for (let index = 0; index < 500; index += 1)
      lines.push(
        JSON.stringify({
          id: `read-${index}`,
          at: now - 1000,
          by: "supervisor",
          source: "tool",
          title: "查看",
          status: "done",
        }),
      );
    const reads: number[] = [];
    const ledger = createLedger({
      append: () => Promise.resolve(),
      read: (limit) => {
        reads.push(limit);
        return Promise.resolve({
          lines: lines.slice(-limit),
          hasMore: limit < lines.length,
        });
      },
      readPermissions: () => null,
      writePermissions: () => Promise.resolve(),
    });
    const run = createLedgerTools({
      ledger,
      recorder: {
        triggerOf: () => undefined,
        userMessages: () => [],
        isUnattended: () => true,
      },
      resolveProject: () => null,
      projectName: (path) => path,
    });
    const report = await run("ledger_review", {}, caller);
    expect(reads).toEqual([400, 800]);
    expect(report).toContain("现在先问用户的事：删除、推送、对外发送、花钱");
    expect(report).toContain(
      "- 测试全过即可验收的改动：交给用户 3（直接通过 2、还没处理 1）",
    );
    expect(report).toContain(
      "- 折扣比例：交给用户 3（照你的建议回 1、自己回了话 2）",
    );
    expect(report).toContain("- 变量命名：自己定 2（被纠正 1、没有异议 1）");
    expect(report).toContain("- 改动 README：自己定 1（被撤回 1）");
    expect(report).toContain(
      "合计：自己定 3（被撤回 1、被纠正 1、没有异议 1）；交给用户 6（直接通过 2、照你的建议回 1、自己回了话 2、还没处理 1）",
    );
    expect(report).toContain(
      [
        "用户自己回了话的，逐条和你的建议比：意思一样的算照建议回，不一样的看他改了什么：",
        "- 折扣比例：你问：会员打几折？",
        "  你的建议：按 85 折",
        "  他说：85 折吧 新会员 9 折",
      ].join("\n"),
    );
    expect(report).toContain(
      [
        "你定的被用户撤回或纠正，他接着说了为什么：",
        "- 变量命名：你定的：变量叫 total",
        "  他说：应该叫 amount",
      ].join("\n"),
    );
  });

  it("每周复盘只建一次，周五 18:00；人删掉后不再建", async () => {
    const saved: unknown[] = [];
    let flag: string | null = null;
    const deps = {
      scheduledTasks: {
        store: { getState: () => ({ error: "" }) },
        save: (input: unknown) => {
          saved.push(input);
          return Promise.resolve("t-review");
        },
      } as unknown as Parameters<typeof seedReview>[0]["scheduledTasks"],
      read: () => flag,
      write: (raw: string) => {
        flag = raw;
      },
    };
    await seedReview(deps);
    await seedReview(deps);
    expect(saved).toEqual([
      expect.objectContaining({
        name: "每周复盘",
        executor: "supervisor",
        schedule: {
          kind: "weekly",
          time: "18:00",
          timeZone: "local",
          weekdays: [5],
        },
      }),
    ]);
    expect(JSON.parse(flag!)).toEqual({ taskId: "t-review" });
    await webviewStorage.setConfigurationItems!({ [reviewKey]: "{}" });
    localStorage.removeItem(reviewKey);
  });
});

it("让会话接着做、转达用户说过的话都不算替他定，写明定了什么的才算", async () => {
  const test = setup();
  const say = (args: Record<string, unknown>) =>
    test.recorder.record(
      { name: "work_say", args: { text: "改用整数分", ...args } },
      { ...caller, matterId: "m-1" },
      () => Promise.resolve("已经告诉它了"),
    );
  await say({ basis: "用户同意了", userSaid: "用整数分" });
  await say({ basis: "标准里写了要有测试输出" });
  await say({});
  await say({ ownChoice: { what: "", basis: " ", category: "" } });
  await say({
    ownChoice: {
      what: "金额用整数分",
      basis: "默认处理",
      category: "数值类型",
    },
  });
  const own = test.records().filter(isOwnChoice);
  expect(own).toHaveLength(1);
  expect(own[0]).toMatchObject({ basis: "默认处理", category: "数值类型" });
  expect(test.records().filter(({ decision }) => decision)).toEqual(own);
  // 列给他看的是定了什么，不是对会话说的整段话。
  expect(decisionContent(own[0]!).text).toBe("金额用整数分");
});

it.each([
  "session_read",
  "session read",
  "mcp__aaw-supervisor__session_read",
  "aaw-supervisor_session_read",
  "aaw_supervisor.session_read",
  "MCP Tool session_read",
  "session_read (aaw-supervisor MCP Server)",
])("各 Agent 写法不同，都认得出是应用给的工具：%s", (name) => {
  expect(ownToolTitle(name)).toBe("读会话内容");
  expect(isOwnTool(name)).toBe(true);
});

it.each([
  "rg session_read src",
  "Read session_read.ts",
  "session_readme",
  "constructor",
  "",
  null,
])("命令和文件里提到工具名的不算：%s", (name) => {
  expect(ownToolTitle(name)).toBeUndefined();
  expect(isOwnTool(name)).toBe(false);
});
