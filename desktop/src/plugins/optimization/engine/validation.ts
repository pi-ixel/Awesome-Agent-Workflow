import { asRecord } from "../../../shared/valueGuards.ts";
import type {
  OptimizationJob,
  OptimizationSettings,
  VerificationPlan,
  VerificationResult,
} from "../types.ts";

export function jsonObject(text: string): unknown {
  if (text.length > 1024 * 1024) throw new Error("Agent 结构化结果超过 1 MiB");
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed) as unknown;
  } catch (cause) {
    // 允许最终 JSON 前的普通说明；拒绝截断的外层 JSON 和多个混杂对象。
    if (!trimmed.endsWith("}"))
      throw new Error("Agent 没有返回完整的末尾 JSON", { cause });
    let depth = 0,
      isString = false;
    for (let at = trimmed.length - 1; at >= 0; at--) {
      const c = trimmed[at];
      if (c === '"') {
        let slashes = 0;
        for (let p = at - 1; p >= 0 && trimmed[p] === "\\"; p--) slashes++;
        if (slashes % 2 === 0) isString = !isString;
      }
      if (isString) continue;
      if (c === "}") depth++;
      if (c === "{" && --depth === 0) {
        const prefix = trimmed.slice(0, at);
        if (prefix.includes("{") || prefix.includes("["))
          throw new Error("Agent 返回了混杂或截断的 JSON", { cause });
        return JSON.parse(trimmed.slice(at)) as unknown;
      }
    }
    throw new Error("Agent 没有返回完整 JSON", { cause });
  }
}
function text(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 100000
  );
}
function isInlineCheck(command: readonly string[]): boolean {
  const program = command[0]
    ?.replaceAll("\\", "/")
    .split("/")
    .at(-1)
    ?.toLowerCase()
    .replace(/\.exe$/, "");
  return (
    command.length === 3 &&
    ((program === "node" && ["-e", "--eval"].includes(command[1]!)) ||
      (["python", "python3", "py"].includes(program ?? "") &&
        command[1] === "-c"))
  );
}
export function parsePlan(raw: unknown): VerificationPlan {
  const plan = asRecord(raw);
  if (
    !text(plan?.regression) ||
    !Array.isArray(plan.tasks) ||
    plan.tasks.length > 30
  )
    throw new Error("验证方案需要回归标准及不超过 30 个用例");
  const ids = new Set<string>();
  const tasks = plan.tasks.map((raw: unknown) => {
    const task = asRecord(raw);
    if (
      !text(task?.id) ||
      ids.has(task.id) ||
      !text(task.title) ||
      !text(task.prompt) ||
      !text(task.rubric) ||
      !["training", "acceptance"].includes(String(task.group)) ||
      !Array.isArray(task.checks)
    )
      throw new Error("用例字段不完整或标识重复");
    ids.add(task.id);
    const checks = task.checks.map((raw: unknown) => {
      const check = asRecord(raw);
      if (
        !Array.isArray(check?.command) ||
        check.command.length === 0 ||
        check.command.length > 30 ||
        !check.command.every(text) ||
        typeof check.timeoutMs !== "number" ||
        !Number.isInteger(check.timeoutMs) ||
        check.timeoutMs < 1000 ||
        check.timeoutMs > 300000
      )
        throw new Error("脚本检查需要完整 argv 和 1–300 秒超时");
      if (!isInlineCheck(check.command))
        throw new Error(
          "校验使用 node -e 或 python -c 的内联脚本，规则不能依赖可被执行角色修改的工作区脚本",
        );
      return { command: check.command, timeoutMs: check.timeoutMs };
    });
    return {
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      rubric: task.rubric,
      group: task.group as "training" | "acceptance",
      checks,
    };
  });
  if (
    !tasks.some((task) => task.group === "training") ||
    !tasks.some((task) => task.group === "acceptance")
  )
    throw new Error("必须分别设置优化用例和独立验收用例");
  return { regression: plan.regression, tasks };
}
export function parseVerdict(
  raw: unknown,
): Pick<
  VerificationResult,
  "passed" | "regressionPassed" | "score" | "reason"
> {
  const value = asRecord(raw);
  if (
    typeof value?.passed !== "boolean" ||
    typeof value.regressionPassed !== "boolean" ||
    typeof value.score !== "number" ||
    !Number.isFinite(value.score) ||
    value.score < 0 ||
    value.score > 100 ||
    !text(value.reason)
  )
    throw new Error("评估结果格式无效，不能作为通过证据");
  return {
    passed: value.passed,
    regressionPassed: value.regressionPassed,
    score: value.score,
    reason: value.reason,
  };
}
export function validateSettings(settings: OptimizationSettings): void {
  if (
    !text(settings.goal) ||
    !Number.isInteger(settings.maxRounds) ||
    settings.maxRounds < 1 ||
    settings.maxRounds > 100 ||
    !Number.isInteger(settings.repeats) ||
    settings.repeats < 1 ||
    settings.repeats > 10 ||
    (settings.durationMinutes !== null &&
      (!Number.isFinite(settings.durationMinutes) ||
        settings.durationMinutes < 1))
  )
    throw new Error("请填写目标、1–100 轮、1–10 次重复及有效的时长上限");
  for (const role of Object.values(settings.roles))
    if (!role.agentId || !role.modelId || !role.launch.command.length)
      throw new Error("请为每个角色选择已验证的 Agent 和模型");
}
/** 原生持久化记录仅恢复完整版本，损坏的记录不能静默重跑或应用。 */
export function parseJob(raw: unknown): OptimizationJob {
  const value = asRecord(raw);
  if (
    value?.version !== 1 ||
    !text(value.id) ||
    !asRecord(value.snapshot) ||
    !asRecord(value.settings) ||
    !Array.isArray(value.rounds) ||
    !Array.isArray(value.results) ||
    !Array.isArray(value.logs)
  )
    throw new Error("能力优化记录格式无效");
  const job = value as unknown as OptimizationJob;
  validateSettings(job.settings);
  if (job.plan) parsePlan(job.plan);
  if (typeof job.isPlanFrozen !== "boolean" || !asRecord(job.agentVersions))
    throw new Error("验证方案固定状态不完整");
  if (
    job.id !== job.snapshot.id ||
    !job.snapshot.baseline.digest ||
    !job.snapshot.baseline.path ||
    !job.snapshot.material.digest ||
    !job.snapshot.material.path ||
    typeof job.elapsedMs !== "number" ||
    !Number.isFinite(job.elapsedMs) ||
    !["draft", "planning", "running", "interrupted", "completed"].includes(
      job.status,
    )
  )
    throw new Error("能力优化记录不完整");
  for (const result of job.results) {
    parseVerdict(result);
    if (
      !job.plan?.tasks.some((task) => task.id === result.taskId) ||
      !Number.isInteger(result.round) ||
      !Number.isInteger(result.repeat) ||
      !result.workspace?.digest
    )
      throw new Error("验证证据不完整");
  }
  return job;
}
