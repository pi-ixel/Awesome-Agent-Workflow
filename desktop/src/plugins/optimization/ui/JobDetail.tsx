import { useEffect, useRef, useState } from "react";
import type { OptimizationService } from "../service.ts";
import type { HostService } from "../../host/service.ts";
import type { OptimizationFile } from "../../../contracts/optimization/types.ts";
import type { OptimizationJob, VerificationPlan } from "../types.ts";
import {
  canApply,
  passed,
  recommendedRound,
  roundResults,
  score,
} from "../engine/results.ts";
import {
  ActionButton,
  Badge,
  Listbox,
  ProgressBar,
} from "../../../shared/ui/controls.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { Callout } from "../../../shared/ui/Callout.tsx";
import {
  settingsInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import {
  DiffContent,
  type DiffPosition,
} from "../../../shared/ui/DiffContent.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import {
  roleLabels,
  optimizationButtonClass as button,
  optimizationPanelClass as panel,
  optimizationStatusText,
} from "./presentation.ts";

export function JobDetail({
  job,
  service,
  host,
  report,
}: {
  job: OptimizationJob;
  service: OptimizationService;
  host: HostService;
  report: (work: () => Promise<void>) => void;
}) {
  const [draft, setDraft] = useState<{
    source: VerificationPlan | null;
    plan: VerificationPlan;
  } | null>(null);
  const plan = draft?.source === job.plan ? draft.plan : job.plan;
  const setPlan = (plan: VerificationPlan) =>
    setDraft({ source: job.plan, plan });
  const [round, setRound] = useState<number | null>(
    recommendedRound(job) ?? job.rounds.at(-1)?.number ?? null,
  );
  const [confirmation, setConfirmation] = useState<"apply" | "restore" | null>(
    null,
  );
  const isRunning = job.status === "running" || job.status === "planning";
  const isFrozen = job.isPlanFrozen;
  const chosen = job.rounds.find(
    (item) => item.number === (round ?? job.rounds.at(-1)?.number),
  );
  return (
    <>
      <ActionButton
        tone="ghost"
        className={button}
        onClick={() => service.select(null)}
      >
        ← 优化任务
      </ActionButton>
      <div className={`${panel} space-y-4 p-5`}>
        <PageHeader
          title={job.snapshot.name}
          size="section"
          description={job.settings.goal}
          actions={
            <Badge tone={job.status === "interrupted" ? "warn" : "neutral"}>
              {optimizationStatusText[job.status]}
            </Badge>
          }
        />
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-ui-sm text-ink-mute">
          <span>
            {job.rounds.length} / {job.settings.maxRounds} 轮
          </span>
          <span>每例 {job.settings.repeats} 次</span>
          <span>
            {job.settings.durationMinutes
              ? `最多 ${job.settings.durationMinutes} 分钟`
              : "不限时长"}
          </span>
          <span>{job.results.length} 项验证结果</span>
        </div>
        {isRunning && (
          <>
            <p role="status" className="text-ui-sm">
              {job.stage}
            </p>
            <ProgressBar
              label="验证进度"
              value={job.results.length}
              max={
                (job.plan?.tasks.length ?? 1) *
                job.settings.repeats *
                (job.settings.maxRounds + 1)
              }
            />
          </>
        )}
        {job.error && (
          <Callout tone="warn" title="运行已中断">
            {job.error}
          </Callout>
        )}
        <div className="flex flex-wrap gap-2">
          {isRunning ? (
            <ActionButton
              tone="danger"
              className={button}
              onClick={() => report(() => service.stop())}
            >
              停止
            </ActionButton>
          ) : (
            <>
              {!isFrozen && (
                <ActionButton
                  tone="secondary"
                  className={button}
                  onClick={() => report(() => service.plan(job.id))}
                >
                  {plan ? "重新生成方案" : "生成验证方案"}
                </ActionButton>
              )}
              {plan && !job.isApplied && job.status !== "completed" && (
                <ActionButton
                  tone="primary"
                  className={button}
                  onClick={() =>
                    report(() => service.start(job.id, JSON.stringify(plan)))
                  }
                >
                  {isFrozen || job.status === "interrupted"
                    ? "继续运行"
                    : "确认方案并运行"}
                </ActionButton>
              )}
              {job.isApplied && (
                <ActionButton
                  tone="secondary"
                  className={button}
                  onClick={() => setConfirmation("restore")}
                >
                  恢复
                </ActionButton>
              )}
            </>
          )}
        </div>
      </div>
      {plan && (
        <PlanEditor
          plan={plan}
          isDisabled={isRunning || isFrozen}
          onChange={setPlan}
        />
      )}
      {job.rounds.length > 0 && (
        <section className="space-y-4">
          <PageHeader
            title="版本对比"
            size="section"
            actions={
              <Listbox
                label="候选版本"
                value={String(chosen?.number)}
                options={job.rounds.map((item) => ({
                  value: String(item.number),
                  label: `第 ${item.number} 轮${recommendedRound(job) === item.number ? " · 推荐" : ""}`,
                }))}
                onChange={(value) => setRound(Number(value))}
              />
            }
          />
          {chosen && (
            <>
              <div className={`${panel} space-y-4 p-5`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-ui-sm font-semibold">
                      {passed(job, chosen.number)
                        ? "已达目标，回归通过"
                        : "未达目标"}
                    </p>
                    <p className="mt-1 text-ui-sm text-ink-mute">
                      基线 {score(job, 0).toFixed(1)} → 第 {chosen.number} 轮{" "}
                      {score(job, chosen.number).toFixed(1)}
                    </p>
                  </div>
                  <ActionButton
                    tone="primary"
                    className={button}
                    disabled={!canApply(job, chosen.number)}
                    onClick={() => {
                      setRound(chosen.number);
                      setConfirmation("apply");
                    }}
                  >
                    {job.isApplied ? "已应用" : "应用此版本"}
                  </ActionButton>
                </div>
                <Disclosure summary="修改说明" layout="row">
                  <div className="max-h-64 overflow-auto text-ui-sm">
                    <MarkdownView text={chosen.summary} />
                  </div>
                </Disclosure>
                {!canApply(job, chosen.number) && !job.isApplied && (
                  <p className="text-ui-caption text-ink-mute">
                    需完成全部验证、通过回归且优于基线后，才可应用。
                  </p>
                )}
                {!isFrozen && plan && (
                  <ActionButton
                    tone="secondary"
                    className={button}
                    onClick={() => report(() => service.savePlan(job.id, plan))}
                  >
                    更新验证方案
                  </ActionButton>
                )}
              </div>
              <div className={`${panel} divide-y divide-line overflow-hidden`}>
                {job.plan?.tasks.map((task) => (
                  <div key={task.id} className="space-y-1 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-ui-sm font-semibold">
                        {task.title}{" "}
                        <span className="font-normal text-ink-mute">
                          · {task.group === "training" ? "优化" : "验收"}
                        </span>
                      </p>
                      <span className="text-ui-sm text-ink-mute">
                        {
                          roundResults(job, chosen.number).filter(
                            (result) => result.taskId === task.id,
                          ).length
                        }{" "}
                        / {job.settings.repeats}
                      </span>
                    </div>
                    {roundResults(job, chosen.number)
                      .filter((result) => result.taskId === task.id)
                      .map((result) => (
                        <p
                          key={result.repeat}
                          className="text-ui-sm leading-relaxed text-ink-mute"
                        >
                          {result.passed && result.regressionPassed
                            ? "通过"
                            : "未通过"}{" "}
                          · {result.score} 分 · {result.reason}
                        </p>
                      ))}
                  </div>
                ))}
              </div>
              <CandidateDiff
                key={chosen.number}
                host={host}
                job={job}
                round={chosen.number}
                report={report}
              />
            </>
          )}
        </section>
      )}
      {job.logs.length > 0 && (
        <Disclosure
          className={`${panel} p-4`}
          summary={`会话与运行记录（${job.logs.length}）`}
          layout="row"
        >
          <div className="mt-4 space-y-3">
            {job.logs.map((log, index) => (
              <Disclosure
                key={index}
                className="rounded-control border border-line p-3"
                summary={
                  <span>
                    {roleLabels.find((role) => role.id === log.role)?.label} ·{" "}
                    {log.round ? `第 ${log.round} 轮` : "基线 / 方案"}
                  </span>
                }
                layout="row"
              >
                <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-code text-ink-mute">
                  {log.prompt ? `任务\n${log.prompt}\n\n回答\n` : ""}
                  {log.text}
                  {log.events?.length
                    ? `\n\n工具与异常记录\n${JSON.stringify(log.events, null, 2)}`
                    : ""}
                </pre>
              </Disclosure>
            ))}
          </div>
        </Disclosure>
      )}
      {confirmation && (
        <ConfirmationDialog
          label="确认技能版本操作"
          title={confirmation === "apply" ? "应用候选技能？" : "恢复原技能？"}
          confirmLabel={confirmation === "apply" ? "应用" : "恢复"}
          tone="neutral"
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            const action = confirmation;
            setConfirmation(null);
            report(() =>
              action === "apply"
                ? service.apply(job.id, round!)
                : service.restore(job.id),
            );
          }}
        >
          <p>
            将核对整个技能目录。目录在外部修改后会停止操作，保留候选与报告。
          </p>
          <p className="break-all font-mono">{job.snapshot.original}</p>
          {confirmation === "apply" && <p>应用前保留完整备份，之后可恢复。</p>}
        </ConfirmationDialog>
      )}
    </>
  );
}
function PlanEditor({
  plan,
  isDisabled,
  onChange,
}: {
  plan: VerificationPlan;
  isDisabled: boolean;
  onChange: (plan: VerificationPlan) => void;
}) {
  return (
    <Disclosure
      defaultOpen={!isDisabled}
      className={`${panel} p-5`}
      layout="row"
      summary={
        <span className="font-semibold">
          验证方案{" "}
          <span className="font-normal text-ink-mute">
            {isDisabled ? "· 已固定" : "· 可编辑"}
          </span>
        </span>
      }
    >
      <fieldset disabled={isDisabled} className="mt-4 space-y-4">
        <label className="block space-y-2">
          <span className="text-ui-sm text-ink-mute">回归标准</span>
          <textarea
            className={settingsTextareaClass}
            value={plan.regression}
            onChange={(event) =>
              onChange({ ...plan, regression: event.target.value })
            }
          />
        </label>
        {plan.tasks.map((task, index) => {
          const update = (change: Partial<typeof task>) =>
            onChange({
              ...plan,
              tasks: plan.tasks.map((item, at) =>
                at === index ? { ...task, ...change } : item,
              ),
            });
          return (
            <section
              key={task.id}
              className="space-y-3 border-t border-line pt-4"
            >
              <div className="flex items-center gap-3">
                <span className="shrink-0 whitespace-nowrap">
                  <Badge tone="neutral">
                    {task.group === "training" ? "优化用例" : "独立验收"}
                  </Badge>
                </span>
                <input
                  aria-label={`用例 ${index + 1} 名称`}
                  className={settingsInputClass}
                  value={task.title}
                  onChange={(event) => update({ title: event.target.value })}
                />
              </div>
              <label className="block space-y-2">
                <span className="text-ui-sm text-ink-mute">任务</span>
                <textarea
                  className={settingsTextareaClass}
                  value={task.prompt}
                  onChange={(event) => update({ prompt: event.target.value })}
                />
              </label>
              <label className="block space-y-2">
                <span className="text-ui-sm text-ink-mute">通过与评分标准</span>
                <textarea
                  className={settingsTextareaClass}
                  value={task.rubric}
                  onChange={(event) => update({ rubric: event.target.value })}
                />
              </label>
              {task.checks.map((check, checkIndex) => (
                <div
                  key={checkIndex}
                  className="space-y-2 rounded-control border border-line p-3"
                >
                  <label className="block space-y-2">
                    <span className="text-ui-sm text-ink-mute">
                      内联校验脚本 · 首行为程序，其余每行一个参数
                    </span>
                    <textarea
                      aria-label={`${task.title} 校验命令 ${checkIndex + 1}`}
                      className={`${settingsTextareaClass} font-mono`}
                      value={check.command.join("\n")}
                      onChange={(event) =>
                        update({
                          checks: task.checks.map((item, at) =>
                            at === checkIndex
                              ? {
                                  ...item,
                                  command: event.target.value.split("\n"),
                                }
                              : item,
                          ),
                        })
                      }
                    />
                  </label>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 text-ui-sm text-ink-mute">
                      超时（秒）
                      <input
                        aria-label={`${task.title} 校验超时 ${checkIndex + 1}`}
                        type="number"
                        className={settingsInputClass}
                        min={1}
                        max={300}
                        value={check.timeoutMs / 1000}
                        onChange={(event) =>
                          update({
                            checks: task.checks.map((item, at) =>
                              at === checkIndex
                                ? {
                                    ...item,
                                    timeoutMs:
                                      Number(event.target.value) * 1000,
                                  }
                                : item,
                            ),
                          })
                        }
                      />
                    </label>
                    <ActionButton
                      tone="ghost"
                      className={button}
                      onClick={() =>
                        update({
                          checks: task.checks.filter(
                            (_, at) => at !== checkIndex,
                          ),
                        })
                      }
                    >
                      移除检查
                    </ActionButton>
                  </div>
                </div>
              ))}
              {!isDisabled && (
                <div className="flex gap-2">
                  <ActionButton
                    tone="ghost"
                    className={button}
                    onClick={() =>
                      update({
                        checks: [
                          ...task.checks,
                          { command: [""], timeoutMs: 60000 },
                        ],
                      })
                    }
                  >
                    添加脚本检查
                  </ActionButton>
                  <ActionButton
                    tone="ghost"
                    className={button}
                    onClick={() =>
                      onChange({
                        ...plan,
                        tasks: plan.tasks.filter((_, at) => at !== index),
                      })
                    }
                  >
                    移除用例
                  </ActionButton>
                </div>
              )}
            </section>
          );
        })}
        {!isDisabled && (
          <div className="flex gap-2">
            {(["training", "acceptance"] as const).map((group) => (
              <ActionButton
                key={group}
                tone="secondary"
                className={button}
                onClick={() =>
                  onChange({
                    ...plan,
                    tasks: [
                      ...plan.tasks,
                      {
                        id: crypto.randomUUID(),
                        group,
                        title: "新用例",
                        prompt: "",
                        rubric: "",
                        checks: [],
                      },
                    ],
                  })
                }
              >
                {group === "training" ? "添加优化用例" : "添加验收用例"}
              </ActionButton>
            ))}
          </div>
        )}
      </fieldset>
    </Disclosure>
  );
}
function CandidateDiff({
  host,
  job,
  round,
  report,
}: {
  host: HostService;
  job: OptimizationJob;
  round: number;
  report: (work: () => Promise<void>) => void;
}) {
  const [files, setFiles] = useState<OptimizationFile[]>([]);
  const [path, setPath] = useState("");
  const [isSplit, setIsSplit] = useState(false);
  const [isWrapped, setIsWrapped] = useState(false);
  const position = useRef<DiffPosition>({ left: 0, right: 0 });
  const candidate = job.rounds.find((item) => item.number === round)!.skill
    .path;
  useEffect(() => {
    let isCurrent = true;
    report(async () => {
      const files = await host.optimization!.diff(job.id, candidate);
      if (isCurrent) {
        setFiles(files);
        setPath(files[0]?.path ?? "");
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [host, job.id, candidate, report]);
  const file = files.find((file) => file.path === path);
  return (
    <section
      className={`${panel} flex h-[min(560px,70dvh)] min-h-64 flex-col overflow-hidden`}
      aria-label="技能版本差异"
    >
      <PageHeader
        title="技能变更"
        size="section"
        className="border-b border-line px-4 py-3"
        count={files.length}
        actions={
          <div className="flex gap-1">
            <ActionButton
              tone="ghost"
              className={button}
              aria-pressed={isWrapped}
              onClick={() => setIsWrapped(!isWrapped)}
            >
              换行
            </ActionButton>
            <ActionButton
              tone="secondary"
              className={button}
              onClick={() => setIsSplit(!isSplit)}
            >
              {isSplit ? "统一视图" : "双栏对比"}
            </ActionButton>
            <ActionButton
              tone="ghost"
              className={button}
              onClick={() =>
                report(() =>
                  host.files.openInFileManager(candidate, "open-directory"),
                )
              }
            >
              打开候选目录
            </ActionButton>
          </div>
        }
      />
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="变更文件"
          className="w-48 shrink-0 overflow-y-auto border-r border-line p-2"
        >
          {files.map((file) => (
            <NavigationRow
              key={file.path}
              aria-current={file.path === path ? "true" : undefined}
              className={`w-full px-2 py-2 text-ui-sm ${file.path === path ? "bg-selected" : ""}`}
              onClick={() => {
                position.current = { left: 0, right: 0 };
                setPath(file.path);
              }}
            >
              <span className="truncate" data-hint={file.path}>
                {file.path}
              </span>
            </NavigationRow>
          ))}
        </nav>
        {file ? (
          file.isBinary ? (
            <p className="p-5 text-ui-sm text-ink-mute">
              二进制或大型文件已变更，可打开候选目录检查。
            </p>
          ) : (
            <DiffContent
              key={`${round}:${path}`}
              file={{
                ...file,
                kind: "modified",
                added: null,
                removed: null,
                notice: null,
                canRestore: false,
              }}
              split={isSplit}
              wrap={isWrapped}
              positionRef={position}
            />
          )
        ) : (
          <p className="p-5 text-ui-sm text-ink-mute">没有文件差异</p>
        )}
      </div>
    </section>
  );
}
