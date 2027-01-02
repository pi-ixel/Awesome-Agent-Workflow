import { useCallback, useEffect, useState } from "react";
import { useStore } from "zustand";
import type { OptimizationService } from "../service.ts";
import type { HostService } from "../../host/service.ts";
import type { AgentsService } from "../../agents/service.ts";
import type { NativeSkill, SkillQuery } from "../../host/types.ts";
import type {
  OptimizationModel,
  OptimizationRole,
} from "../../../contracts/optimization/types.ts";
import type { RoleSetting } from "../types.ts";
import { ActionButton, Badge, Listbox } from "../../../shared/ui/controls.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { Callout } from "../../../shared/ui/Callout.tsx";
import {
  settingsInputClass,
  settingsNumberInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PlusIcon, SkillIcon } from "../../../shared/ui/icons.tsx";
import { JobDetail } from "./JobDetail.tsx";
import {
  roleLabels,
  optimizationButtonClass,
  optimizationPanelClass,
  optimizationStatusText,
} from "./presentation.ts";

export type OptimizationViewProps = {
  service: OptimizationService;
  host: HostService;
  agents: AgentsService;
  toolPaths: () => object;
  projects: () => string[];
  currentModel: () => string | null;
  notify: (message: string) => void;
};
export function OptimizationView(props: OptimizationViewProps) {
  if (!props.host.optimization)
    return (
      <section className="p-6 text-ui-base text-ink-mute">
        请在 Desktop 中使用能力优化，浏览器预览不支持技能目录事务。
      </section>
    );
  return <OptimizationPage {...props} />;
}
function OptimizationPage(props: OptimizationViewProps) {
  const { service, host, notify } = props;
  const state = useStore(service.state);
  const [isCreating, setIsCreating] = useState(false);
  const selected = state.jobs.find((job) => job.id === state.selectedId);
  const report = useCallback(
    (work: () => Promise<void>) => {
      void work().catch((cause: unknown) => notify(String(cause)));
    },
    [notify],
  );
  return (
    <section
      aria-label="能力优化"
      className="flex h-full min-h-0 flex-col bg-base text-ui-base text-ink"
    >
      <PageHeader
        title="能力优化"
        description="设定目标，验证技能，用结果选择改进。"
        bordered
        actions={
          <ActionButton
            tone="primary"
            className={optimizationButtonClass}
            onClick={() => {
              service.select(null);
              setIsCreating(true);
            }}
            leadingIcon={<PlusIcon className="ui-icon-16" />}
          >
            新建优化
          </ActionButton>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="mx-auto w-full max-w-5xl space-y-5">
          {state.error && (
            <Callout tone="danger" title="读取任务失败">
              {state.error}
            </Callout>
          )}
          {!state.isReady && <p className="text-ink-mute">正在读取优化任务…</p>}
          {selected ? (
            <JobDetail
              key={selected.id}
              job={selected}
              service={service}
              host={host}
              report={report}
            />
          ) : (
            <>
              <PageHeader
                title="优化任务"
                size="section"
                count={state.jobs.length}
              />
              {!state.jobs.length && state.isReady && (
                <div
                  className={`${optimizationPanelClass} flex flex-col items-center gap-4 px-6 py-14 text-center`}
                >
                  <SkillIcon className="ui-icon-24 text-ink-mute" />
                  <p className="font-semibold">让技能在真实任务中变得更好</p>
                  <p className="max-w-md text-ui-sm leading-relaxed text-ink-mute">
                    选择一个本地技能并设定目标。确认验证方案后，先测基线，再逐轮改进；最终版本由你决定是否应用。
                  </p>
                  <ActionButton
                    tone="secondary"
                    className={optimizationButtonClass}
                    onClick={() => setIsCreating(true)}
                  >
                    选择技能
                  </ActionButton>
                </div>
              )}
              {state.jobs.length > 0 && (
                <div
                  className={`${optimizationPanelClass} divide-y divide-line overflow-hidden`}
                >
                  {[...state.jobs].reverse().map((job) => (
                    <NavigationRow
                      key={job.id}
                      onClick={() => service.select(job.id)}
                      className="w-full gap-4 px-5 py-4 text-left"
                    >
                      <SkillIcon className="ui-icon-20 shrink-0 text-ink-mute" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">
                          {job.snapshot.name}
                        </span>
                        <span className="mt-1 block truncate text-ui-sm text-ink-mute">
                          {job.settings.goal}
                        </span>
                      </span>
                      <span className="shrink-0 text-ui-sm text-ink-mute">
                        {job.rounds.length}/{job.settings.maxRounds} 轮
                      </span>
                      <Badge
                        tone={
                          job.status === "interrupted"
                            ? "warn"
                            : job.status === "completed"
                              ? "ok"
                              : "neutral"
                        }
                      >
                        {optimizationStatusText[job.status]}
                      </Badge>
                    </NavigationRow>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {(isCreating || state.draftTarget) && (
        <NewOptimization
          {...props}
          onClose={() => {
            setIsCreating(false);
            service.state.setState({ draftTarget: null });
          }}
        />
      )}
      {state.permission && (
        <ConfirmationDialog
          label="能力优化操作确认"
          title="Agent 请求执行操作"
          tone="neutral"
          confirmLabel={state.permission.options[0]?.name ?? "允许本次"}
          onConfirm={() =>
            service.respondPermission(
              state.permission!.options[0]?.optionId ?? null,
            )
          }
          onCancel={() => service.respondPermission(null)}
        >
          <p className="whitespace-pre-wrap break-words">
            {state.permission.title}
          </p>
          <p className="text-ink-mute">操作来自能力优化的独立会话。</p>
        </ConfirmationDialog>
      )}
    </section>
  );
}
function NewOptimization({
  service,
  host,
  agents,
  toolPaths,
  projects,
  currentModel,
  notify,
  onClose,
}: OptimizationViewProps & { onClose: () => void }) {
  const target = service.state.getState().draftTarget;
  const [skill, setSkill] = useState<NativeSkill | null>(target?.skill ?? null);
  const [catalog, setCatalog] = useState<NativeSkill[]>([]);
  const [query, setQuery] = useState<SkillQuery>(
    target?.query ?? {
      provider: agents.resolve()?.skillLibrary ?? "icode",
      profile: null,
      projects: projects(),
    },
  );
  const [models, setModels] = useState<OptimizationModel[]>([]);
  const [modelIds, setModelIds] = useState<Record<OptimizationRole, string>>({
    optimizer: "",
    executor: "",
    evaluator: "",
  });
  const [goal, setGoal] = useState("");
  const [maxRounds, setMaxRounds] = useState(3);
  const [repeats, setRepeats] = useState(1);
  const [duration, setDuration] = useState("");
  const [material, setMaterial] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let isCurrent = true;
    void Promise.all([
      host.skills.library!.list(query),
      host.optimization!.models("icode"),
    ])
      .then(([catalog, models]) => {
        if (!isCurrent) return;
        setCatalog(
          catalog.entries.filter(
            (skill) =>
              skill.kind === "directory" &&
              skill.status === "正常" &&
              !skill.isLink &&
              !skill.disabledId &&
              !skill.unavailable,
          ),
        );
        setModels(models);
        const currentId = currentModel();
        const defaultId =
          models.find((model) => model.id === currentId)?.id ??
          models.find((model) => model.isDefault)?.id ??
          models[0]?.id ??
          "";
        setModelIds({
          optimizer: defaultId,
          executor: defaultId,
          evaluator: defaultId,
        });
      })
      .catch((cause: unknown) => {
        if (isCurrent) setError(String(cause));
      });
    return () => {
      isCurrent = false;
    };
  }, [host, query, currentModel]);
  const adapter = agents
    .listBuiltins()
    .find((adapter) => adapter.skillIsolation);
  async function create() {
    if (!skill || !adapter) return;
    setIsBusy(true);
    setError("");
    try {
      const settings = Object.fromEntries(
        roleLabels.map(({ id }) => [
          id,
          {
            agentId: adapter.id,
            modelId: modelIds[id],
            launch: agents.buildLaunch(adapter, toolPaths(), null),
          },
        ]),
      ) as Record<OptimizationRole, RoleSetting>;
      await service.create(skill, query, material, {
        goal,
        maxRounds,
        repeats,
        durationMinutes: duration.trim() ? Number(duration) : null,
        roles: settings,
      });
      onClose();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setIsBusy(false);
    }
  }
  return (
    <ModalShell
      label="新建能力优化"
      size="form"
      onDismiss={() => {
        if (!isBusy) onClose();
      }}
    >
      <div className="flex min-h-0 flex-col">
        <PageHeader
          title="新建技能优化"
          description="本次设置将在运行时固定，用相同条件比较各版本。"
          bordered
        />
        <div className="min-h-0 space-y-5 overflow-y-auto p-5">
          {error && (
            <Callout tone="danger" title="未能创建优化任务">
              {error}
            </Callout>
          )}
          <label className="block space-y-2">
            <span className="text-ui-sm font-semibold">优化技能</span>
            <Listbox
              fullWidth
              label="优化技能"
              value={skill?.path ?? ""}
              placeholder="选择本地目录技能"
              options={catalog.map((skill) => ({
                value: skill.path,
                label: skill.name,
                description: skill.source,
              }))}
              onChange={(path) =>
                setSkill(catalog.find((skill) => skill.path === path) ?? null)
              }
            />
          </label>
          <ActionButton
            tone="ghost"
            className={optimizationButtonClass}
            onClick={() => {
              setSkill(null);
              setQuery({
                ...query,
                provider: query.provider === "icode" ? "codeagent" : "icode",
              });
            }}
          >
            切换技能来源：{query.provider === "icode" ? "iCode" : "CodeAgent"}
          </ActionButton>
          <label className="block space-y-2">
            <span className="text-ui-sm font-semibold">优化目标</span>
            <textarea
              className={settingsTextareaClass}
              rows={3}
              placeholder="例如：减少漏掉的边界条件，同时保留现有输出格式。"
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
            />
          </label>
          <div className={`${optimizationPanelClass} space-y-2 p-4`}>
            <p className="text-ui-sm font-semibold">
              验证材料 <span className="font-normal text-ink-mute">可选</span>
            </p>
            <p className="break-all text-ui-sm text-ink-mute">
              {material ?? "不使用已有项目材料，从空工作目录开始。"}
            </p>
            <div className="flex gap-2">
              <ActionButton
                tone="secondary"
                className={optimizationButtonClass}
                onClick={() => {
                  void host.dialogs
                    .pickDirectory("选择验证材料目录")
                    .then((path) => {
                      if (path) setMaterial(path);
                    })
                    .catch((cause: unknown) => notify(String(cause)));
                }}
              >
                选择目录
              </ActionButton>
              {material && (
                <ActionButton
                  tone="ghost"
                  className={optimizationButtonClass}
                  onClick={() => setMaterial(null)}
                >
                  清除
                </ActionButton>
              )}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-4">
            <label className="space-y-2">
              <span className="block text-ui-sm">最多轮次</span>
              <input
                aria-label="最多轮次"
                className={settingsNumberInputClass}
                type="number"
                min={1}
                max={100}
                value={maxRounds}
                onChange={(event) => setMaxRounds(Number(event.target.value))}
              />
            </label>
            <label className="space-y-2">
              <span className="block text-ui-sm">每例重复</span>
              <input
                aria-label="每例重复"
                className={settingsNumberInputClass}
                type="number"
                min={1}
                max={10}
                value={repeats}
                onChange={(event) => setRepeats(Number(event.target.value))}
              />
            </label>
            <label className="space-y-2">
              <span className="block text-ui-sm">时长上限（分钟）</span>
              <input
                aria-label="时长上限"
                className={settingsInputClass}
                type="number"
                min={1}
                placeholder="不限"
                value={duration}
                onChange={(event) => setDuration(event.target.value)}
              />
            </label>
          </div>
          <section className="space-y-3">
            <PageHeader
              title="角色配置"
              size="section"
              description="三个角色使用独立会话。首版支持已验证隔离的 iCode。"
            />
            {roleLabels.map(({ id, label, description }) => (
              <div
                key={id}
                className="grid grid-cols-[1fr_minmax(0,1fr)] items-center gap-4"
              >
                <div>
                  <p className="text-ui-sm font-semibold">
                    {label} · {adapter?.displayName ?? "暂无可用 Agent"}
                  </p>
                  <p className="text-ui-caption text-ink-mute">{description}</p>
                </div>
                <Listbox
                  label={`${label}模型`}
                  value={modelIds[id]}
                  options={models.map((model) => ({
                    value: model.id,
                    label: model.name,
                  }))}
                  onChange={(modelId) =>
                    setModelIds({ ...modelIds, [id]: modelId })
                  }
                  fullWidth
                />
              </div>
            ))}
          </section>
        </div>
        <footer className="flex justify-end gap-2 border-t border-line p-4">
          <ActionButton
            tone="ghost"
            className={optimizationButtonClass}
            disabled={isBusy}
            onClick={onClose}
          >
            取消
          </ActionButton>
          <ActionButton
            tone="primary"
            className={optimizationButtonClass}
            disabled={isBusy || !skill || !goal.trim() || !adapter}
            onClick={() => void create()}
          >
            {isBusy ? "正在创建…" : "创建优化"}
          </ActionButton>
        </footer>
      </div>
    </ModalShell>
  );
}
