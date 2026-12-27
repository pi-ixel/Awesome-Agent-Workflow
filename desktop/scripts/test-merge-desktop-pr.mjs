import assert from "node:assert/strict";
import test from "node:test";
import { mergeDesktopPr } from "./merge-desktop-pr.mjs";

const sha = "4".repeat(40);
const args = ["718", sha];
const fixture = (isRelease = false) => {
  const check = (name, conclusion = "SUCCESS") => ({
    name,
    status: "COMPLETED",
    conclusion,
    completedAt: "2026-12-14T13:19:02Z",
    isRequired: false,
    checkSuite: {
      status: "COMPLETED",
      conclusion: "SUCCESS",
      branch: { name: "feature" },
      commit: { oid: sha },
      workflowRun: {
        databaseId: 49294637478,
        event: "pull_request",
        file: { path: ".github/workflows/desktop.yml" },
        workflow: { name: "Desktop Windows" },
      },
    },
  });
  const release = check("Check release bump");
  release.steps = {
    nodes: [
      { name: "Detect release-only changes", conclusion: "SUCCESS" },
      {
        name: "Validate release bump",
        conclusion: isRelease ? "SUCCESS" : "SKIPPED",
      },
    ],
  };
  const frontend = [
    "Typecheck",
    "ESLint",
    "Vitest 1/2",
    "Vitest 2/2",
    "Build and installer checks",
    ...Array.from({ length: 10 }, (_, i) => `Edge ${i + 1}/10`),
  ];
  const nodes = [
    release,
    check("Package Windows x64", "SKIPPED"),
    check("Verify Windows downloads", "SKIPPED"),
    check("Publish Desktop GitHub Release", "SKIPPED"),
    ...(isRelease
      ? [
          check("Check frontend (${{ matrix.label }})", "SKIPPED"),
          check("Check Rust (native)"),
        ]
      : [
          ...frontend.map((label) => check(`Check frontend (${label})`)),
          ...["workflow", "native", "presentation", "ops"].map((suite) =>
            check(`Check Rust (${suite})`),
          ),
        ]),
    check("Windows workbench gate"),
    {
      context: "外部检查",
      state: "SUCCESS",
      createdAt: "2026-12-14T13:19:03Z",
    },
  ];
  const contexts = { nodes, pageInfo: { hasNextPage: false } };
  const commit = {
    oid: sha,
    statusCheckRollup: { state: "SUCCESS", contexts },
  };
  const pr = {
    number: 718,
    headRefOid: sha,
    headRefName: "feature",
    baseRefName: "main",
    isDraft: false,
    state: "OPEN",
    createdAt: "2026-12-14T13:14:17Z",
    reviewDecision: null,
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
    commits: { nodes: [{ commit }] },
  };
  return { pr, nodes, commit, contexts };
};

// 所有测试只操作内存中的响应，并逐条核对允许执行的命令。
function simulate(...prs) {
  const commands = [];
  const gh = (...command) => {
    if (command[0] === "api") {
      assert.equal(command[1], "graphql");
      const pullRequest = prs.shift();
      assert.ok(pullRequest, "出现未预期的查询");
      return JSON.stringify({ data: { repository: { pullRequest } } });
    }
    commands.push(command);
    return "";
  };
  return { commands, result: mergeDesktopPr(args, gh, async () => {}) };
}

for (const isRelease of [false, true]) {
  test(
    isRelease
      ? "发版校验成功时接受跳过的占位作业"
      : "等待全部检查后仅合并指定提交一次",
    async () => {
      const { pr } = fixture(isRelease);
      const pending = fixture(isRelease);
      pending.nodes[0].status = "IN_PROGRESS";
      const { commands, result } = simulate(pending.pr, pr, {
        ...pr,
        state: "MERGED",
        mergedAt: "2026-12-14T13:19:05Z",
      });
      assert.match(await result, /创建至合并 288 秒，检查通过至合并 2 秒/);
      assert.deepEqual(commands, [
        [
          "pr",
          "merge",
          "718",
          "--repo",
          "github.com/pi-ixel/Awesome-Agent-Workflow",
          "--squash",
          "--match-head-commit",
          sha,
        ],
      ]);
    },
  );
}

test("拒绝未指定完整提交或传入多个 PR", async () => {
  for (const invalid of [
    [],
    ["718", sha.slice(0, 7)],
    ["-1", sha],
    [...args, "719"],
  ]) {
    await assert.rejects(
      mergeDesktopPr(invalid, () => assert.fail("不应访问 GitHub")),
      /用法/,
    );
  }
});

test("重查期间提交变化立即停止", async () => {
  const { pr, nodes } = fixture();
  nodes.at(-1).state = "PENDING";
  const { commands, result } = simulate(pr, {
    ...pr,
    headRefOid: "a".repeat(40),
  });
  await assert.rejects(result, /提交已变化/);
  assert.deepEqual(commands, []);
});

for (const [name, mutate] of Object.entries({
  草稿: ({ pr }) => (pr.isDraft = true),
  已关闭: ({ pr }) => (pr.state = "CLOSED"),
  合入非主分支: ({ pr }) => (pr.baseRefName = "dev"),
  审批未通过: ({ pr }) => (pr.reviewDecision = "CHANGES_REQUESTED"),
  受保护分支阻塞: ({ pr }) => (pr.mergeStateStatus = "BLOCKED"),
  检查属于旧提交: ({ commit }) => (commit.oid = "f".repeat(40)),
  检查被分页截断: ({ contexts }) => (contexts.pageInfo.hasNextPage = true),
  缺少矩阵作业: ({ nodes }) => nodes.splice(5, 1),
  重复作业: ({ nodes }) => nodes.push(nodes[4]),
  矩阵意外跳过: ({ nodes }) => (nodes[4].conclusion = "SKIPPED"),
  来自不同运行: ({ nodes }) => nodes[4].checkSuite.workflowRun.databaseId++,
  运行关联的提交不符: ({ nodes }) =>
    (nodes[4].checkSuite.commit.oid = "b".repeat(40)),
  来自手动运行: ({ nodes }) =>
    (nodes[4].checkSuite.workflowRun.event = "workflow_dispatch"),
  工作流整体未通过: ({ nodes }) => (nodes[4].checkSuite.conclusion = "FAILURE"),
  来自不同工作流: ({ nodes }) =>
    (nodes[4].checkSuite.workflowRun.file.path = "foreign.yml"),
  外部状态失败: ({ nodes }) => (nodes.at(-1).state = "FAILURE"),
  外部检查跳过: ({ nodes }) =>
    nodes.push({
      name: "额外检查",
      status: "COMPLETED",
      conclusion: "SKIPPED",
    }),
  必需检查跳过: ({ nodes }) => (nodes[1].isRequired = true),
  发版未验证: ({ nodes }) => (nodes[0].steps.nodes[1].conclusion = "SKIPPED"),
})) {
  test(`拒绝${name}`, async () => {
    const data = fixture(name === "发版未验证");
    mutate(data);
    const { commands, result } = simulate(data.pr);
    await assert.rejects(result, (error) => error.code !== "ERR_ASSERTION");
    assert.deepEqual(commands, []);
  });
}

for (const release of [false, true]) {
  for (const state of ["MISSING", "SKIPPED", "CANCELLED", "FAILURE"]) {
    test(`工作台验收必须通过（release=${release}，${state}）`, async () => {
      const { pr, nodes } = fixture(release);
      const index = nodes.findIndex(
        (job) => job.name === "Windows workbench gate",
      );
      assert.ok(index >= 0);
      if (state === "MISSING") nodes.splice(index, 1);
      else nodes[index].conclusion = state;
      const { commands, result } = simulate(pr);
      await assert.rejects(result, (error) => error.code !== "ERR_ASSERTION");
      assert.deepEqual(commands, []);
    });
  }
}
