/** 账本（迭代 3 第二步）：许可只能由人给，做过的事由程序记。 */
import { describe, expect, it, vi } from "vitest";
import type { AcpSessionEvent } from "../../../src/plugins/acpRuntime/events.ts";
import { createLedgerTools } from "../../../src/plugins/supervisor/agent/ledgerTools.ts";
import { webviewStorage } from "../../../src/plugins/host/storage/storage.ts";
import {
  createLedger,
  decisionRules,
  parseLines,
  permissionsKey,
  stanceOf,
} from "../../../src/plugins/supervisor/ledger/ledger.ts";
import { createRecorder } from "../../../src/plugins/supervisor/ledger/recorder.ts";
import { createBoard } from "../../../src/plugins/taskBoard/board/state.ts";
import {
  reviewKey,
  seedReview,
} from "../../../src/plugins/supervisor/schedules/review.ts";
import { api, settle, web } from "./harness.ts";

const target = { workspacePath: web, agentKey: "any", sessionId: "s" };
const scheduledTarget = { ...target, origin: { id: "run-1", title: "写日报" } };

function setup() {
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
    sessions: {
      readLiveSession: () =>
        ({
          items: said.map((text) => ({ kind: "user", text })),
        }) as never,
    },
    tasks: () => board.store.getState().tasks,
    followUps: () => [],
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
    /** 定时任务自动开始的那段对话，said 的第一句是任务的要求。 */
    scheduled: (name: string, args: Record<string, unknown> = {}) =>
      run(name, args, scheduledTarget),
    tool: (name: string, args: Record<string, unknown> = {}) =>
      run(name, args, target),
    records: () => ledger.store.getState().records,
    permissions: () => ledger.store.getState().permissions,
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
    expect(test.permissions()).toHaveLength(1);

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

  it("没人在场时只认长期许可，定时任务里的要求不算；人来说话后照常", async () => {
    const test = setup();
    test.said.splice(0, 1, "清理 dist 目录然后写日报");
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
    expect(await test.scheduled("ledger_list")).toContain("还没有另外允许你做");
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

    test.said.push("允许：删除 dist 目录（只这一次）");
    expect(
      await test.scheduled("ledger_record", {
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
    expect(ledger.store.getState().permissions).toEqual([]);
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
      target,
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

  it("没人在场时不改看板和定时任务，可以查看和提跟进项", async () => {
    const test = setup();
    const execute = vi.fn(() => Promise.resolve("好了"));
    const call = (name: string) =>
      test.recorder.record({ name, args: {} }, scheduledTarget, execute);
    for (const name of [
      "board_create_task",
      "board_move_task",
      "schedule_save",
    ])
      await expect(call(name)).rejects.toThrow("用户现在不在");
    expect(execute).not.toHaveBeenCalled();
    await call("session_find");
    await call("follow_up_propose");
    test.said.push("那就帮我建上");
    await call("board_create_task");
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("决定记下依据，交给决定的是这一条；人撤回后标在同一条上", async () => {
    const test = setup();
    let given: string | undefined;
    await test.recorder.record(
      {
        name: "follow_up_decide",
        args: { decision: "complete", basis: "完成标准", text: "做完了" },
      },
      target,
      (started) => {
        given = started?.id;
        return Promise.resolve("已经结束");
      },
    );
    const [record] = test.records();
    expect(record).toMatchObject({
      id: given,
      title: "结束跟进项",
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

  it("账本写不进去时不执行改动，查看照常", async () => {
    const test = setup();
    test.disk.failure = "磁盘已满";
    const execute = vi.fn(() => Promise.resolve("好了"));
    await expect(
      test.recorder.record(
        { name: "board_create_task", args: { title: "a" } },
        target,
        execute,
      ),
    ).rejects.toThrow("没有执行，账本写不进去：磁盘已满");
    expect(execute).not.toHaveBeenCalled();
    expect(
      await test.recorder.record(
        { name: "board_list_tasks", args: {} },
        target,
        execute,
      ),
    ).toBe("好了");
  });

  it("Agent 自带工具的改动和命令也记，只看不改的和自己的工具不重复记", async () => {
    const test = setup();
    const emit = (event: Record<string, unknown>) =>
      test.recorder.observe(
        { sessionId: "s", ...event } as unknown as AcpSessionEvent,
        target,
      );
    emit({ type: "tool_call", toolCallId: "1", kind: "read", title: "a.ts" });
    emit({
      type: "tool_call",
      toolCallId: "2",
      kind: "execute",
      title: "mcp__aaw-task-board__board_move_task",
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
      target,
      list,
    );
    test.said.push("记一条写周报");
    await test.recorder.record(
      { name: "board_create_task", args: { title: "写周报" } },
      target,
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

describe("授权（迭代 4）", () => {
  const environment = { key: "opencode/gpt-5", label: "OpenCode · GPT-5" };

  it("默认处理按环境存在账本里，新设的替掉旧的；用过的环境记下来", async () => {
    const test = setup();
    expect(stanceOf(test.permissions(), environment.key)).toBe("ask");
    await test.ledger.noteEnvironment(environment);
    await test.ledger.noteEnvironment(environment);
    const setTo = (stance: "routine" | "free") =>
      test.ledger.allow({
        scope: "stance",
        environment,
        stance,
        action: stance,
        project: null,
      });
    await setTo("routine");
    await setTo("free");
    expect(stanceOf(test.permissions(), environment.key)).toBe("free");
    expect(stanceOf(test.permissions(), "other")).toBe("ask");
    expect(
      test.permissions().filter(({ status }) => status === "allowed"),
    ).toHaveLength(1);
    expect(test.records()[0]!.title).toBe(
      "设定：OpenCode · GPT-5 默认处理：尽量别找我",
    );
    const reopened = test.open().store.getState();
    expect(reopened.environments).toEqual([environment]);
    expect(stanceOf(reopened.permissions, environment.key)).toBe("free");
  });

  it("它能申请一类事自己定、要问人、调整默认处理；人批准后才生效，不能只允许一次", async () => {
    const test = setup();
    await test.ledger.noteEnvironment(environment);
    await expect(
      test.tool("ledger_request_permission", {
        kind: "stance",
        environment: "nope",
        stance: "free",
        reason: "验收都直接通过",
      }),
    ).rejects.toThrow("执行环境");
    expect(
      await test.tool("ledger_request_permission", {
        kind: "stance",
        environment: environment.key,
        stance: "routine",
        reason: "最近 12 次验收都直接通过",
      }),
    ).toContain("批准后才生效");
    await test.tool("ledger_request_permission", {
      kind: "decision",
      action: "变量命名",
      reason: "你每次都照我的建议",
    });
    await test.tool("ledger_request_permission", {
      kind: "ask",
      action: "改动数据库结构",
      reason: "上周被撤回两次",
    });
    expect(
      await test.tool("ledger_request_permission", {
        kind: "decision",
        action: "变量命名",
        reason: "再申请一次",
      }),
    ).toContain("还在等");
    expect(stanceOf(test.permissions(), environment.key)).toBe("ask");
    const [ask, decision, stance] = test.permissions();
    await expect(test.ledger.decide(stance!.id, "once")).rejects.toThrow(
      "不能只允许一次",
    );
    for (const item of [ask, decision, stance])
      await test.ledger.decide(item!.id, "always");
    expect(stanceOf(test.permissions(), environment.key)).toBe("routine");
    const rules = decisionRules(test.permissions());
    expect(rules.allowed.map(({ action }) => action)).toEqual(["变量命名"]);
    expect(rules.asks.map(({ action }) => action)).toEqual(["改动数据库结构"]);
    // 决定类授权不能当作动手做事的许可。
    await expect(
      test.tool("ledger_record", {
        action: "改文件",
        permissionId: decision!.id,
      }),
    ).rejects.toThrow("不是允许你动手");

    const listed = await test.tool("ledger_list");
    expect(listed).toContain("[opencode/gpt-5] OpenCode · GPT-5：常规的自己定");
    expect(listed).toContain("这几类事你自己定：");
    expect(listed).toContain("这几类事要问用户：");
    expect(listed).toContain("用户还没有另外允许你做什么");
  });

  it("替人做的决定记下类别和环境，列出后来怎样了", async () => {
    const test = setup();
    const recorder = createRecorder({
      ledger: test.ledger,
      sessions: { readLiveSession: () => undefined },
      tasks: () => [],
      followUps: () => [],
      schedules: () => new Map(),
      agentId: () => "any",
      environmentOf: () => environment.label,
    });
    const look = {
      ...target,
      origin: { id: "look-1", title: "加折扣", followUpId: "f1" },
    };
    for (const id of ["a", "b"])
      await recorder.record(
        {
          name: "follow_up_decide",
          args: {
            decision: "complete",
            basis: "完成标准",
            category: `类别${id}`,
          },
        },
        look,
        () => Promise.resolve("已经结束"),
      );
    expect(test.records()[0]).toMatchObject({
      title: "结束跟进项",
      category: "类别b",
      environment: environment.label,
    });
    await test.ledger.markOutcome(test.records()[0]!.id, "withdrawn");
    const listed = await test.tool("ledger_list");
    expect(listed).toContain(
      "类别：类别b；环境：OpenCode · GPT-5；后来：用户撤回了",
    );
    expect(listed).toContain(
      "类别：类别a；环境：OpenCode · GPT-5；后来：没有异议",
    );
  });
});

describe("复盘（迭代 4）", () => {
  const environment = { key: "opencode/gpt-5", label: "OpenCode · GPT-5" };

  it("按环境和类别数好决定和人的反应，往回读到够早为止", async () => {
    const now = Date.now();
    const lines: string[] = [];
    const decision = (
      id: string,
      kind: "continue" | "complete" | "ask_user",
      category: string,
      outcome?: string,
      at = now - 3_600_000,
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
          environment: environment.label,
          ...(outcome ? { outcome } : {}),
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
    decision("c1", "continue", "变量命名");
    decision("c2", "continue", "变量命名", "corrected");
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
      readPermissions: () =>
        JSON.stringify({
          version: 1,
          environments: [environment],
          permissions: [
            {
              id: "p-no",
              action: "改动 README",
              scope: "decision",
              project: null,
              reason: "都直接通过了",
              status: "denied",
              askedAt: 0,
            },
          ],
        }),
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
    const report = await run("ledger_review", {}, target);
    expect(reads).toEqual([400, 800]);
    expect(report).toContain(
      "## OpenCode · GPT-5（替你定多少：都问我，key opencode/gpt-5）",
    );
    expect(report).toContain(
      "- 测试全过即可验收的改动：交给用户 3（直接通过 2、还没处理 1）",
    );
    expect(report).toContain(
      "- 折扣比例：交给用户 2（照你的建议回 1、另有安排 1）",
    );
    expect(report).toContain("- 变量命名：自己定 2（被纠正 1、没有异议 1）");
    expect(report).toContain("- 改动 README：自己定 1（被撤回 1）");
    expect(report).toContain(
      "合计：自己定 3（被撤回 1、被纠正 1、没有异议 1）；交给用户 5（直接通过 2、照你的建议回 1、另有安排 1、还没处理 1）",
    );
    expect(report).toContain("当时的理由：都直接通过了");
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
