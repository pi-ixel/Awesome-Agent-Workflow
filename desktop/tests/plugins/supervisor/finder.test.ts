/** 找旧会话：能不能用要看事实，查不到的留空。 */
import { afterEach, expect, it } from "vitest";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import {
  api,
  createHarness,
  oldSession,
  settle,
  web,
  type Harness,
  type HarnessOptions,
} from "./harness.ts";

const opened: Harness[] = [];
const setup = async (options?: HarnessOptions) => {
  const sv = await createHarness(options);
  opened.push(sv);
  return sv;
};
afterEach(() => opened.splice(0).forEach((sv) => sv.dispose()));

it("返回命中片段和判断依据，不打开会话", async () => {
  const sv = await setup({
    sessions: [
      oldSession("a", {
        snippet: "令牌过期导致 500",
        turn: 2,
        editedFiles: ["src/login.ts", "src/other.ts"],
        isArchived: true,
      }),
    ],
    dirty: ["src/login.ts"],
  });
  const output = await sv.tool("session_find", { query: "令牌" });
  for (const part of [
    "令牌过期导致 500",
    "上下文已用 41%",
    "已归档",
    "其中还没提交：src/login.ts",
    "可以接着用",
  ])
    expect(output).toContain(part);
  expect(sv.opened).toEqual([]);
});

it("几种说法一次找完，写明每个会话对上了哪些", async () => {
  const sv = await setup({
    sessions: [oldSession("a", { matched: ["满减", "discount"] })],
  });
  const output = await sv.tool("session_find", {
    queries: ["满减", "discount"],
    query: "优惠",
  });
  expect(sv.searches.at(-1)?.queries).toEqual(["满减", "discount", "优惠"]);
  expect(output).toContain("对上了：满减、discount");
});

it("运行中的会话标明原因，不能选来接着用", async () => {
  const sv = await setup({ sessions: [oldSession("a")] });
  sv.setActivity("a", "running");
  expect((await sv.finder.find({})).sessions[0]).toMatchObject({
    blocked: "运行中",
    state: "运行中",
  });
  await expect(
    sv.plan({
      works: [
        {
          title: "写",
          task: "写",
          project: "web",
          how: "continue",
          sessionId: "a",
        },
      ],
    }),
  ).rejects.toThrow("运行中");
});

it("各个项目的会话都找得到", async () => {
  const sv = await setup({
    sessions: [oldSession("a"), oldSession("b", { project: pathKey(api) })],
  });
  const { sessions, total } = await sv.finder.find({});
  expect(total).toBe(2);
  expect(sessions.map(({ workspacePath }) => workspacePath).sort()).toEqual([
    api,
    web,
  ]);
});

it("工作流跑完的会话能接着用，没跑完的不能", async () => {
  const sv = await setup({ sessions: [oldSession("a")] });
  const publish = (status: "running" | "waiting" | "completed") =>
    sv.groups.setState({
      byPath: {
        [pathKey(web)]: [
          {
            id: "run",
            title: "登录改造",
            status,
            members: [{ sessionId: "a", title: "开发" }],
          },
        ],
      },
    });
  for (const status of ["running", "waiting"] as const) {
    publish(status);
    expect((await sv.finder.get("a"))?.blocked).toBe("所在的工作流还没结束");
  }
  publish("completed");
  expect(await sv.finder.get("a")).toMatchObject({
    blocked: "",
    run: { title: "登录改造", step: "开发" },
  });
});

it("正被一个事项接着用的，别的事项不能再用，指出是哪件；从它分出不受影响", async () => {
  const sv = await setup({ sessions: [oldSession("a")] });
  sv.forkSupport.agent = true;
  await sv.begin({
    works: [
      {
        title: "写",
        task: "写",
        project: "web",
        how: "continue",
        sessionId: "a",
        reason: "它做过",
      },
    ],
  });
  await settle();
  const found = await sv.finder.get("a");
  expect(found?.blocked).toContain("满减");
  expect(found?.forkBlocked).toBe("");
});

it("已知 Agent 不支持分出时说明", async () => {
  const sv = await setup({ sessions: [oldSession("a")] });
  sv.forkSupport.agent = false;
  expect(await sv.finder.get("a")).toMatchObject({
    blocked: "",
    forkBlocked: "Agent 不支持分出会话",
  });
});

it("旧会话停下后的提交、改到了它改过的文件，都说清", async () => {
  const sv = await setup({
    sessions: [oldSession("a", { editedFiles: ["src/login.ts"] })],
    commits: [
      { hash: "abc1234", subject: "改登录校验", files: ["src/login.ts"] },
    ],
  });
  const changes = await sv.finder.changesSince({
    workspacePath: web,
    agentId: "agent",
    sessionId: "a",
    title: "旧会话 a",
  });
  expect(changes).toContain("abc1234 改登录校验");
  expect(changes).toContain("src/login.ts");
});
