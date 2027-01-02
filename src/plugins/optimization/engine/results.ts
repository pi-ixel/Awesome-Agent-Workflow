import type { OptimizationJob, VerificationResult } from "../types.ts";

export function roundResults(
  job: OptimizationJob,
  round: number,
  group?: "training" | "acceptance",
): VerificationResult[] {
  return job.results.filter(
    (result) =>
      result.round === round &&
      (!group ||
        job.plan?.tasks.find((task) => task.id === result.taskId)?.group ===
          group),
  );
}
export function complete(
  job: OptimizationJob,
  round: number,
  group?: "training" | "acceptance",
): boolean {
  const tasks =
    job.plan?.tasks.filter((task) => !group || task.group === group) ?? [];
  return (
    tasks.length > 0 &&
    tasks.every((task) =>
      Array.from({ length: job.settings.repeats }, (_, repeat) =>
        job.results.some(
          (result) =>
            result.round === round &&
            result.taskId === task.id &&
            result.repeat === repeat,
        ),
      ).every(Boolean),
    )
  );
}
export function score(job: OptimizationJob, round: number): number {
  const results = roundResults(job, round);
  return results.length
    ? results.reduce((sum, result) => sum + result.score, 0) / results.length
    : 0;
}
export function passed(
  job: OptimizationJob,
  round: number,
  group?: "training" | "acceptance",
): boolean {
  return (
    complete(job, round, group) &&
    roundResults(job, round, group).every(
      (result) => result.passed && result.regressionPassed,
    )
  );
}
export function canApply(job: OptimizationJob, round: number): boolean {
  return (
    job.status !== "running" &&
    job.status !== "planning" &&
    !job.isApplied &&
    round > 0 &&
    complete(job, round) &&
    roundResults(job, round).every((result) => result.regressionPassed) &&
    score(job, round) > score(job, 0)
  );
}
export function recommendedRound(job: OptimizationJob): number | null {
  return (
    job.rounds
      .filter((round) => canApply(job, round.number))
      .sort(
        (a, b) =>
          Number(passed(job, b.number)) - Number(passed(job, a.number)) ||
          score(job, b.number) - score(job, a.number),
      )[0]?.number ?? null
  );
}
