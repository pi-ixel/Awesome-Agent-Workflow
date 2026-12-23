/** 按时间找会话、读会话（迭代 3 第一步）。 */
import { describe, expect, it } from "vitest";
import type { SessionRecordTurn } from "../../../src/plugins/host/types.ts";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import { createHarness, ended, home, oldSession, web } from "./harness.ts";

const local = (...parts: [number, number, number, number?, number?]) =>
  new Date(
    parts[0],
    parts[1] - 1,
    parts[2],
    parts[3] ?? 0,
    parts[4] ?? 0,
  ).toISOString();
const turn = (
  number: number,
  extra: Partial<SessionRecordTurn> = {},
): SessionRecordTurn => ({
  turn: number,
  user: `第 ${number} 句`,
  assistant: "好了",
  toolCount: 0,
  failedTools: 0,
  ...extra,
});

describe("按时间找会话", () => {
  it("只写日期时按本地时间，终点包含那一整天，不限项目", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    await harness.tools.runChatTool("session_find", {
      from: "2026-12-14",
      to: "2026-12-14",
    });
    expect(harness.searches.at(-1)).toMatchObject({
      from: local(2026, 12, 14),
      to: local(2026, 12, 15),
    });
    expect(harness.searches.at(-1)?.projects).toBeUndefined();
    await harness.tools.runChatTool("session_find", {
      from: "2026-12-13 13:00",
      to: "2026-12-13 18:30",
    });
    expect(harness.searches.at(-1)).toMatchObject({
      from: local(2026, 12, 13, 13),
      to: local(2026, 12, 13, 18, 30),
    });
  });

  it("时间写错时说明原因，不猜", async () => {
    const { tools } = createHarness();
    for (const from of ["昨天", "2026-13-01", "2026-02-30", "2026-12-01 25:00"])
      await expect(tools.runChatTool("session_find", { from })).rejects.toThrow(
        "from 应为",
      );
    await expect(
      tools.runChatTool("session_find", {
        from: "2026-12-14",
        to: "2026-12-13",
      }),
    ).rejects.toThrow("from 要早于 to");
  });

  it("说明那段时间做了什么和归属，不说能不能接着用", async () => {
    const harness = createHarness({
      sessions: [
        oldSession("a", {
          span: { turns: 2, firstTurn: 4, lastTurn: 5, asks: ["补上测试"] },
        }),
        oldSession("b", {
          project: "d:/elsewhere/tool",
          span: { turns: 0, firstTurn: 0, lastTurn: 0, asks: [] },
        }),
      ],
    });
    const output = await harness.tools.runChatTool("session_find", {
      from: "2026-12-14",
    });
    expect(output).toContain("现在是 2026-12-14 15:20 周一");
    expect(output).toContain("这段时间有 2 轮对话（第 4～5 轮）");
    expect(output).toContain("用户说：补上测试");
    expect(output).toContain("没有带时间的对话记录");
    // 不在项目列表里的项目也看得到。
    expect(output).toContain("tool · ");
    expect(output).not.toContain("接着用");
  });

  it("外部历史没有搜完时说明可能有漏，没找到时也说明", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    expect(await harness.tools.runChatTool("session_find", {})).not.toContain(
      "没有搜完",
    );
    harness.flags.isSearchIncomplete = true;
    for (const query of ["", "不存在的词"])
      expect(
        await harness.tools.runChatTool("session_find", { query }),
      ).toContain("没有搜完，可能漏掉较早的会话");
  });

  it("放不下时给出总数，可以往下翻", async () => {
    const harness = createHarness({
      sessions: ["a", "b", "c"].map((id) => oldSession(id)),
    });
    const first = await harness.tools.runChatTool("session_find", { limit: 2 });
    expect(first).toContain("找到 3 个会话，这是第 1～2 个");
    expect(first).toContain("还有 1 个");
    const next = await harness.tools.runChatTool("session_find", {
      limit: 2,
      offset: 2,
    });
    expect(next).toContain("旧会话 c");
    expect(next).not.toContain("还有");
  });

  it("跟进项待查看时标明；项目不在列表里的不能接着用", async () => {
    const harness = createHarness({
      sessions: [
        oldSession("s-1"),
        oldSession("other", { project: "d:/elsewhere" }),
      ],
    });
    const id = await harness.begin("修登录页");
    harness.setItems("s-1", [
      { kind: "user", text: "修登录页" },
      { kind: "assistant", text: "修好了" },
    ]);
    harness.emit("s-1", ended("completed"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.item(id).status).toBe("review");
    const output = await harness.tools.runChatTool("session_find", {
      from: "2026-12-01",
    });
    expect(output).toContain("跟进项「修登录页」：待你查看");
    expect((await harness.finder.get("other"))?.blocked).toBe(
      "它的项目不在项目列表里",
    );
  });

  it("不是在 AAW 里开的会话写明来自哪里的历史记录，AAW 里开的不写", async () => {
    const harness = createHarness({
      sessions: [
        oldSession("mine"),
        oldSession("terminal", { sourceName: "Codex" }),
      ],
    });
    const output = await harness.tools.runChatTool("session_find", {
      from: "2026-12-01",
    });
    const block = (id: string) =>
      output
        .slice(output.indexOf(`[${id}]`))
        .split("\n")
        .slice(0, 2)
        .join("\n");
    expect(block("terminal")).toContain(
      "不是在 AAW 里开的，来自本机 Codex 的历史记录",
    );
    expect(block("mine")).not.toContain("不是在 AAW 里开的");
  });

  it("只看活跃的：运行中、等你处理、出错和没看的", async () => {
    const harness = createHarness({
      sessions: ["run", "idle", "unread"].map((id) => oldSession(id)),
    });
    harness.setActivity("run", "running");
    harness.setActivity("idle", "completed");
    harness.setActivity("unread", "completed", web, { unread: true });
    const output = await harness.tools.runChatTool("session_find", {
      isActive: true,
    });
    expect(output).toContain("找到 2 个会话");
    expect(output).toContain("有新回复没看");
    expect(output).not.toContain("旧会话 idle");
  });
});

describe("自己的对话", () => {
  it("标明是自己的，只能参考；正在进行的这段不列", async () => {
    const own = { project: pathKey(home), isSupervisor: true };
    const harness = createHarness({
      sessions: [
        oldSession("past", { ...own, title: "坦克大战接着做" }),
        oldSession("now", { ...own, title: "坦克大战接着做完吧" }),
      ],
    });
    harness.setActivity("now", "running", home);
    const output = await harness.tools.runChatTool("session_find", {
      query: "坦克大战",
    });
    expect(output).toContain("找到 1 个会话");
    expect(output).toContain("[past] 坦克大战接着做\n  你自己和用户的对话");
    expect(output).toContain("只能参考，不能接着用或分出");
    expect(output).not.toContain("[now]");
    await expect(
      harness.tools.runChatTool("follow_up_propose", {
        title: "做完坦克大战",
        goal: "做完",
        criteria: "能玩",
        request: "接着做完",
        basis: "坦克大战接着做：之前的进度",
        sessionId: "past",
      }),
    ).rejects.toThrow("这是 Supervisor 自己的对话，只能参考");
  });
});

describe("读会话", () => {
  it("几个会话一起读，只取指定时间，显示本地时间", async () => {
    const harness = createHarness({
      sessions: [oldSession("a"), oldSession("b")],
      turns: [
        turn(3, {
          createdAt: local(2026, 12, 14, 9, 5),
          editedFiles: ["src/a.ts"],
        }),
      ],
      taskSessions: { task: ["b"] },
    });
    const output = await harness.tools.runChatTool("session_read", {
      sessionIds: ["a", "missing"],
      taskIds: ["task"],
      from: "2026-12-14",
    });
    expect(harness.reads[0]).toMatchObject({
      scopes: ["a", "b"].map((id) =>
        JSON.stringify(["agent", `${pathKey(web)}#${id}`]),
      ),
      from: local(2026, 12, 14),
    });
    expect(output).toContain("[第 3 轮 2026-12-14 09:05] 改了 src/a.ts");
    expect(output).toContain("[missing]\n没有找到这个会话");
    expect(output).toContain("旧会话 b");
  });

  it("目录每轮一行，读整个会话；没有记录时说明", async () => {
    const harness = createHarness({
      sessions: [oldSession("a")],
      turns: [turn(1, { user: "第一行\n第二行" }), turn(2)],
    });
    const output = await harness.tools.runChatTool("session_read", {
      sessionIds: ["a"],
      detail: "outline",
    });
    expect(output).toContain("[第 1 轮] 用户：第一行 第二行 → 回复：好了");
    expect(harness.reads[0]?.recentTurns).toBe(80);
    const empty = createHarness({ sessions: [oldSession("a")] });
    expect(
      await empty.tools.runChatTool("session_read", { sessionIds: ["a"] }),
    ).toContain("本机没有它的对话记录");
  });
});
