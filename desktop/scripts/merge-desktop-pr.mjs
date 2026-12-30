// 仅在已获准合并该 PR 和指定提交后手动执行，使用可信检出中的脚本和矩阵。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const repository = "github.com/pi-ixel/Awesome-Agent-Workflow";
const workflow = readFileSync(
  new URL("../../.github/workflows/desktop.yml", import.meta.url),
  "utf8",
);
const frontend = Array.from(
  workflow.matchAll(/^\s*- \{ task: \w+, label: ([^,}]+)[,}]/gm),
  ([, label]) => `Check frontend (${label.trim()})`,
);
const rust = workflow
  .match(/^\s+suite: \[(.+)\]$/m)?.[1]
  .split(",")
  .map((suite) => `Check Rust (${suite.trim()})`);
const native = workflow
  .match(/^\s+group: \[(.+)\]$/m)?.[1]
  .split(",")
  .map((group) => `Check native (${group.trim()})`);
const packaging = [
  "Package Windows x64",
  "Verify Windows downloads",
  "Publish Desktop GitHub Release",
];
const placeholders = [
  "Check frontend (${{ matrix.label }})",
  "Check Rust (${{ matrix.suite }})",
];
const reusedJobs = [
  "Prepare native tests",
  "Check native (${{ matrix.group }})",
];

// 单次读取同一提交的合并条件、检查和工作流。超过查询上限时拒绝使用不完整的结果。
const query = `query($number: Int!) {
  repository(owner: "pi-ixel", name: "Awesome-Agent-Workflow") {
    pullRequest(number: $number) {
      number headRefOid headRefName baseRefName state isDraft mergeStateStatus reviewDecision createdAt mergedAt mergeable
      commits(last: 1) { nodes { commit { oid statusCheckRollup {
        state contexts(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            ... on StatusContext { context state createdAt }
            ... on CheckRun {
              name status conclusion completedAt isRequired(pullRequestNumber: $number)
              steps(first: 10) { nodes { name conclusion } }
              checkSuite {
                status conclusion branch { name } commit { oid }
                workflowRun { databaseId event file { path } workflow { name } }
              }
            }
          }
        }
      } } } }
    }
  }
}`;

function requireCondition(ok, message) {
  if (!ok) throw new Error(message);
}

function checkDesktop(jobs, pr) {
  const classifier = jobs.find((job) => job.name === "Check release bump");
  const id = classifier?.checkSuite.workflowRun.databaseId;
  requireCondition(
    id &&
      jobs.every(
        ({ checkSuite: suite }) =>
          suite.workflowRun.databaseId === id &&
          suite.workflowRun.event === "pull_request" &&
          suite.workflowRun.file?.path === ".github/workflows/desktop.yml" &&
          suite.branch?.name === pr.headRefName &&
          suite.commit?.oid === pr.headRefOid &&
          suite.conclusion === "SUCCESS",
      ),
    "缺少当前分支唯一成功的 Desktop Windows PR 工作流",
  );
  const step = (name) =>
    classifier.steps.nodes.find((item) => item.name === name)?.conclusion;
  const validation = step("Validate release bump");
  requireCondition(
    step("Detect release-only changes") === "SUCCESS" &&
      ["SKIPPED", "SUCCESS"].includes(validation),
    "无法确认发版检查结果",
  );
  const isRelease = validation === "SUCCESS";
  requireCondition(
    frontend.length &&
      rust?.length &&
      native?.length &&
      workflow.includes(
        `length == ${frontend.length + rust.length + native.length} and all(.[];`,
      ),
    "无法确认本地 Desktop 矩阵",
  );
  const expected = new Map([
    ["Check release bump", "SUCCESS"],
    ["Windows workbench gate", "SUCCESS"],
  ]);
  const gateSteps = jobs.find((job) => job.name === "Windows workbench gate")
    ?.steps?.nodes;
  const reused = gateSteps?.some(
    (item) =>
      item.name === "Require exact verified release evidence" &&
      item.conclusion === "SUCCESS",
  );
  if (reused) {
    requireCondition(
      isRelease &&
        gateSteps.some(
          (item) =>
            item.name ===
              "Require the latest native job and its candidate evidence" &&
            item.conclusion === "SKIPPED",
        ),
      "只有核验过同一候选包的版本 PR 可以复用工作台验收",
    );
    for (const name of reusedJobs) expected.set(name, "SKIPPED");
  } else {
    expected.set("Prepare native tests", "SUCCESS");
    for (const name of native) expected.set(name, "SUCCESS");
  }
  for (const name of packaging) expected.set(name, "SKIPPED");
  for (const name of isRelease ? placeholders : [...frontend, ...rust])
    expected.set(name, isRelease ? "SKIPPED" : "SUCCESS");
  for (const job of jobs) {
    requireCondition(
      expected.get(job.name) === job.conclusion,
      `Desktop 检查异常 ${job.name}`,
    );
    expected.delete(job.name);
  }
  requireCondition(
    !expected.size,
    `缺少 Desktop 检查 ${[...expected.keys()].join(", ")}`,
  );
}

// 等待尚未上报或正在运行的检查。已确定的失败、意外跳过或提交变化直接终止。
function ready(pr, number, sha) {
  requireCondition(
    pr?.number === Number(number) &&
      pr.state === "OPEN" &&
      pr.isDraft === false &&
      pr.baseRefName === "main",
    "仅允许合并目标为 main 的开放、非草稿 PR",
  );
  const commit = pr.commits.nodes[0]?.commit;
  requireCondition(
    pr.headRefOid === sha && commit?.oid === sha,
    "PR 提交已变化",
  );
  requireCondition(
    [null, "APPROVED"].includes(pr.reviewDecision),
    "PR 审核尚未通过",
  );
  const rollup = commit.statusCheckRollup;
  if (!rollup) return false;
  requireCondition(
    rollup.contexts.pageInfo.hasNextPage === false,
    "检查列表不完整",
  );
  const checks = rollup.contexts.nodes;
  const desktop = [];
  let pending = false;
  for (const check of checks) {
    if (check.context) {
      requireCondition(
        ["SUCCESS", "PENDING", "EXPECTED"].includes(check.state),
        `状态检查失败 ${check.context}`,
      );
      if (check.state !== "SUCCESS") pending = true;
      continue;
    }
    const suite = check.checkSuite;
    const isDesktop = suite?.workflowRun?.workflow?.name === "Desktop Windows";
    if (isDesktop && suite.workflowRun.event === "pull_request")
      desktop.push(check);
    if (
      check.status !== "COMPLETED" ||
      (suite?.workflowRun && suite.status !== "COMPLETED")
    )
      pending = true;
    if (check.status === "COMPLETED")
      requireCondition(
        check.conclusion === "SUCCESS" ||
          (isDesktop &&
            check.isRequired === false &&
            check.conclusion === "SKIPPED" &&
            [...packaging, ...placeholders, ...reusedJobs].includes(
              check.name,
            )),
        `检查未通过 ${check.name}`,
      );
  }
  if (pending || !checks.length || rollup.state === "PENDING") return false;
  requireCondition(rollup.state === "SUCCESS", "检查汇总未通过");
  checkDesktop(desktop, pr);
  if (pr.mergeStateStatus === "UNKNOWN" || pr.mergeable === "UNKNOWN")
    return false;
  requireCondition(
    pr.mergeStateStatus === "CLEAN" && pr.mergeable === "MERGEABLE",
    `当前不可合并 ${pr.mergeStateStatus}`,
  );
  return true;
}

function runGh(...args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  });
}

export async function mergeDesktopPr(args, gh = runGh, wait = sleep) {
  const [number, sha] = args;
  requireCondition(
    args.length === 2 &&
      /^[1-9]\d*$/.test(number) &&
      /^[a-f0-9]{40}$/.test(sha),
    "用法 node desktop/scripts/merge-desktop-pr.mjs PR编号 完整提交SHA",
  );
  const read = () =>
    JSON.parse(
      gh(
        "api",
        "graphql",
        "--hostname",
        "github.com",
        "-F",
        `number=${number}`,
        "-f",
        `query=${query}`,
      ),
    ).data.repository.pullRequest;
  const deadline = Date.now() + 30 * 60_000;
  let pr = read();
  while (!ready(pr, number, sha)) {
    requireCondition(Date.now() < deadline, "等待检查超时");
    await wait(3000);
    pr = read();
  }
  // 合并命令只执行一次，GitHub 再次核对提交和分支保护。
  gh(
    "pr",
    "merge",
    number,
    "--repo",
    repository,
    "--squash",
    "--match-head-commit",
    sha,
  );
  const merged = read();
  requireCondition(
    merged.state === "MERGED" && merged.headRefOid === sha && merged.mergedAt,
    "未能确认指定提交已合并，请检查 GitHub 上的 PR 状态",
  );
  const checks = pr.commits.nodes[0].commit.statusCheckRollup.contexts.nodes;
  const green = Math.max(
    ...checks.map((check) => Date.parse(check.completedAt ?? check.createdAt)),
  );
  const seconds = (start) => (Date.parse(merged.mergedAt) - start) / 1000;
  return (
    `PR #${number} 已合并，创建至合并 ${seconds(Date.parse(pr.createdAt))} 秒` +
    (Number.isFinite(green) ? `，检查通过至合并 ${seconds(green)} 秒` : "")
  );
}

if (import.meta.main) {
  mergeDesktopPr(process.argv.slice(2))
    .then(console.log)
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
