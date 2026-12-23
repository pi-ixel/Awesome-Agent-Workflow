/**
 * 设置页「Agent」分片：左侧列出会话 Agent，右侧是选中那个的详情。
 *
 * - 左侧每行只回答「有哪些、能不能用、在用哪个」：点行看详情，点单选圆点
 *   切换当前 Agent（确认后停止旧任务）。
 * - 右侧按同一顺序给出账户、程序、路径、检测（AgentDetail.tsx）。没装的能
 *   直接安装；协议自检只留一行结论，完整报告在弹窗里看。
 *
 * Agents 服务执行自检并持有探查结果。界面通过 protocolChecks.ts 推导检查表。
 */
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { redactText } from "../../../shared/logging/logPrivacy.ts";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  RadioDot,
  rowSelectedClass,
  Spinner,
  StatusDot,
} from "../../../shared/ui/controls.tsx";
import {
  BotIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from "../../../shared/ui/icons.tsx";
import type { ProjectService } from "../../project/service.ts";
import type { AgentRuntimeSwitch } from "../../project/types.ts";
import type {
  AgentsService,
  AgentSwitchGuard,
  AgentSwitchWork,
} from "../service.ts";
import type { ConnectionTestResult } from "../types.ts";
import { AgentDetail, AgentIcon, DetailHeader } from "./AgentDetail.tsx";
import { rowStatus, useAgentRows, type AgentRow } from "./agentRows.ts";
import { CustomAgentForm } from "./CustomAgentForm.tsx";
import { ProtocolReportDialog } from "./ProtocolReportDialog.tsx";

interface AgentsSettingsProps {
  readonly agents: AgentsService;
  readonly workspace: ProjectService["projects"]["workspace"];
  readonly switchAgent: (
    agentId: string,
    onRetrySuccess?: () => void,
    runtime?: AgentRuntimeSwitch,
  ) => Promise<void>;
  /** 切换前要先停下进行中工作的插件给的闸（未装配时没有）。 */
  readonly switchGuard?: AgentSwitchGuard;
}

const failureText = (error: unknown): string =>
  redactText(error instanceof Error ? error.message : String(error));

/** 切换当前 Agent：确认、停掉旧任务、报告失败。 */
function useAgentSwitch({
  agents: service,
  switchAgent,
  switchGuard,
}: Omit<AgentsSettingsProps, "workspace">) {
  const [target, setTarget] = useState<{
    readonly row: AgentRow;
    /** 切换成功后删除的自定义 Agent（删除当前在用的那个）。 */
    readonly removeId?: string;
  } | null>(null);
  // 切换闸：弹窗打开时才查（引擎真相，含其他项目）；查询失败按无运行处理，
  // 不因探查故障堵死切换。
  const [activeWork, setActiveWork] = useState<readonly AgentSwitchWork[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  // 手动检测只由检测按钮触发。确认后由正式连接完成握手。
  const request = (row: AgentRow, removeId?: string) => {
    setError(null);
    setTarget({ row, removeId });
    setActiveWork([]);
    void switchGuard
      ?.activeWork()
      .then(setActiveWork)
      .catch(() => {});
  };

  const confirm = () => {
    if (!target) return;
    const { row, removeId } = target;
    const { agentId, mode, configuration } = row;
    const preference = configuration?.runtime;
    const runtime: AgentRuntimeSwitch | undefined =
      mode && preference
        ? {
            runtimeId: mode,
            isCurrent: () =>
              service.executableConfiguration(agentId, mode)?.value ===
              configuration.value,
            commit: () => preference.save(mode),
          }
        : undefined;
    const id = ++latest.current;
    const isLatest = () => id === latest.current;
    setIsBusy(true);
    setError(null);
    setTarget(null);
    // 该回调只用于失败后的重试，首次成功在下面处理。
    const switching = removeId
      ? switchAgent(agentId, () => service.removeCustomAgent(removeId))
      : switchAgent(agentId, undefined, runtime);
    void switching
      .then(() => {
        if (removeId && isLatest()) service.removeCustomAgent(removeId);
      })
      .catch((cause: unknown) => {
        if (isLatest()) setError(failureText(cause));
      })
      .finally(() => {
        if (isLatest()) setIsBusy(false);
      });
  };

  const dialog = target ? (
    <ConfirmationDialog
      label="切换 Agent 确认"
      title={`切换到 ${target.row.name}？`}
      confirmLabel="确认切换"
      onCancel={() => setTarget(null)}
      onConfirm={confirm}
    >
      <p>
        {target.row.mode
          ? "确认后连接并恢复当前会话。运行中的任务会阻止切换，未完成的消息不会自动重发。"
          : "当前任务将停止，消息队列将暂停。已保存的历史会话会保留，未完成消息不会自动重发。"}
      </p>
      {switchGuard && activeWork.length > 0 ? (
        <p>{switchGuard.describe(activeWork)}</p>
      ) : null}
    </ConfirmationDialog>
  ) : null;

  return { request, dialog, isBusy, error };
}

/** 测试连接：每行只保留最近一次结果，改路径后作废。 */
function useConnectionTests(service: AgentsService, toolPaths: object) {
  const [results, setResults] = useState<
    Readonly<Record<string, ConnectionTestResult>>
  >({});
  const [running, setRunning] = useState<{
    readonly key: string;
    readonly step: string;
  } | null>(null);
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );

  const forget = (key: string) =>
    setResults((previous) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });

  /** 路径变了：结果作废，正在测的也不要了。 */
  const invalidate = (key: string) => {
    if (running?.key === key) {
      latest.current++;
      setRunning(null);
    }
    forget(key);
  };

  const run = async ({ agentId, key, mode, configuration }: AgentRow) => {
    const id = ++latest.current;
    const setStep = (step: string) => {
      if (id === latest.current) setRunning({ key, step });
    };
    setStep(mode === "sdk" ? "检测 SDK" : "测试连接");
    forget(key);
    let result: ConnectionTestResult;
    try {
      const adapter = service.resolve(agentId, mode);
      if (!adapter || !service.probeRuntime)
        throw new Error("当前环境没有可用的探测服务");
      const report =
        mode === "sdk"
          ? await service.probeRuntime(adapter, toolPaths, mode)
          : await service.probeRuntime(adapter, toolPaths, "acp", setStep);
      result =
        typeof report === "string"
          ? {
              ok: true,
              message: `SDK 本机服务与认证通过${report ? " · " + redactText(report) : ""}，未验证模型调用`,
              stderr: "",
            }
          : report;
    } catch (error) {
      result = { ok: false, message: failureText(error), stderr: "" };
    }
    if (id !== latest.current) return;
    setRunning(null);
    const current = service.executableConfiguration(agentId, mode);
    if (
      current?.value !== configuration?.value ||
      current?.runtime?.value !== configuration?.runtime?.value
    )
      return;
    setResults((previous) => ({ ...previous, [key]: result }));
  };

  return { results, running, run, invalidate };
}

function AgentListItem({
  row,
  isViewed,
  isSwitchDisabled,
  onView,
  onUse,
}: {
  readonly row: AgentRow;
  readonly isViewed: boolean;
  readonly isSwitchDisabled: boolean;
  readonly onView: () => void;
  readonly onUse: () => void;
}) {
  const status = rowStatus(row);
  const useLabel = row.isSelected ? "当前使用" : `切换到 ${row.name}`;
  return (
    <li
      aria-label={`agent-${row.name}`}
      className={`flex items-center gap-1 rounded-control pr-1.5 transition-colors ${isViewed ? rowSelectedClass : "hover:bg-surface-hover"}`}
    >
      <NavigationRow
        layout="compound"
        aria-current={isViewed}
        onClick={onView}
        className="min-h-12 items-center gap-2.5 py-2 pl-2.5"
      >
        <AgentIcon row={row} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui-base text-ink">
            {row.name}
          </span>
          {status ? (
            <span className="mt-0.5 flex items-center gap-1.5 text-ui-caption text-ink-mute">
              <StatusDot tone={status.tone} />
              <span className="truncate">{status.label}</span>
            </span>
          ) : null}
        </span>
      </NavigationRow>
      <IconButton
        iconSize="dialog"
        aria-pressed={row.isSelected}
        aria-label={useLabel}
        data-hint={useLabel}
        disabled={isSwitchDisabled}
        onClick={() => {
          if (!row.isSelected) onUse();
        }}
      >
        <RadioDot checked={row.isSelected} appearance="neutral" />
      </IconButton>
    </li>
  );
}

export function AgentsSettingsSection({
  workspace,
  ...props
}: AgentsSettingsProps) {
  const { agents: service } = props;
  const workspacePath = useStore(
    workspace,
    (state) =>
      state.selectedPath ??
      state.activePath ??
      state.recentWorkspaces[0]?.path ??
      null,
  );
  const toolPaths = useStore(workspace, (state) => state.toolPaths);
  const { isScanningAgents, agents: customAgents } = useStore(
    service.configuration,
  );
  const probe = useStore(service.probeState);
  const builtins = service.listBuiltins();
  const rows = useAgentRows(service, toolPaths);
  const switching = useAgentSwitch(props);
  const tests = useConnectionTests(service, toolPaths);
  const [viewedKey, setViewedKey] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [isConfirmingRemove, setIsConfirmingRemove] = useState(false);
  const [reportAgentId, setReportAgentId] = useState<string | null>(null);

  useEffect(() => {
    void service.scan();
    for (const adapter of builtins) {
      const config = service.executableConfiguration(adapter.id);
      if (config?.autoProbe) void config.probe();
    }
  }, [service, builtins]);

  // 没点过就看当前在用的；看着的那个被删掉后也回到它。
  const viewed =
    rows.find(({ key }) => key === viewedKey) ??
    rows.find(({ isSelected }) => isSelected) ??
    rows[0];
  const view = (key: string) => {
    setViewedKey(key);
    setIsAdding(false);
    setIsConfirmingRemove(false);
  };

  const isDiagnosing =
    tests.running !== null || probe.isBusy || probe.phase === "probing";
  const probeStepOf = (agentId: string) =>
    probe.phase === "probing" && probe.probingAgentId === agentId
      ? (probe.step ?? "自检中")
      : undefined;
  const runCheck = (agentId: string, depth: "safe" | "deep") => {
    if (workspacePath !== null)
      void service.runProtocolCheck(agentId, {
        depth,
        cwd: workspacePath,
        toolPaths,
      });
  };
  const report =
    reportAgentId === null ? undefined : probe.resultsByAgent[reportAgentId];
  const customEntry =
    viewed?.source === "custom"
      ? customAgents.find(({ id }) => id === viewed.key)
      : undefined;

  const remove = (row: AgentRow) => {
    const fallback = rows.find(({ agentId }) => agentId === builtins[0]?.id);
    if (row.isSelected && fallback) switching.request(fallback, row.key);
    else service.removeCustomAgent(row.key);
  };

  return (
    <section aria-label="会话 Agent" className="min-w-0">
      <div className="mb-2 flex items-center gap-1">
        <h3 className="min-w-0 flex-1 text-ui-base font-semibold text-ink">
          会话 Agent
        </h3>
        <IconButton
          iconSize="dialog"
          aria-label="重新扫描本机 Agent"
          data-hint="重新扫描本机 Agent"
          disabled={isScanningAgents}
          onClick={() => void service.scan()}
        >
          {isScanningAgents ? (
            <Spinner className="ui-icon-16" />
          ) : (
            <RefreshIcon className="ui-icon-16" />
          )}
        </IconButton>
        <IconButton
          iconSize="dialog"
          aria-label="添加自定义 Agent"
          data-hint="添加自定义 Agent"
          onClick={() => setIsAdding(true)}
        >
          <PlusIcon className="ui-icon-16" />
        </IconButton>
      </div>
      {switching.isBusy ? (
        <p role="status" className="pb-2 text-ui-caption text-ink-mute">
          正在准备 Agent，可再次选择并确认切换。
        </p>
      ) : null}
      {switching.error ? (
        <p role="alert" className="pb-2 text-ui-caption text-danger-ink">
          {switching.error}
        </p>
      ) : null}
      <div className="grid min-w-0 overflow-hidden rounded-popover border border-line bg-surface @min-[560px]/settings:min-h-[360px] @min-[560px]/settings:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
        <ul className="min-w-0 space-y-0.5 border-b border-line p-1.5 @min-[560px]/settings:border-r @min-[560px]/settings:border-b-0">
          {rows.map((row) => (
            <AgentListItem
              key={row.key}
              row={row}
              isViewed={!isAdding && row.key === viewed?.key}
              isSwitchDisabled={
                tests.running !== null || (!!row.mode && isDiagnosing)
              }
              onView={() => view(row.key)}
              onUse={() => switching.request(row)}
            />
          ))}
        </ul>
        <div
          role="region"
          aria-label={
            isAdding ? "新的自定义 Agent" : `${viewed?.name ?? "Agent"} 详情`
          }
          className="min-w-0"
        >
          {isAdding ? (
            <>
              <DetailHeader
                icon={<BotIcon className="ui-icon-16 shrink-0 text-ink-mute" />}
                title="自定义 Agent"
              />
              <CustomAgentForm
                service={service}
                onSaved={() => {
                  const added = service.configuration.getState().agents.at(-1);
                  if (added) view(added.id);
                }}
                onCancel={() => setIsAdding(false)}
              />
            </>
          ) : viewed ? (
            <AgentDetail
              key={viewed.key}
              row={viewed}
              isSwitching={switching.isBusy}
              diagnostics={{
                isBusy: isDiagnosing,
                connectionStep:
                  tests.running?.key === viewed.key
                    ? tests.running.step
                    : undefined,
                probeStep:
                  viewed.mode === "sdk"
                    ? undefined
                    : probeStepOf(viewed.agentId),
                connection: tests.results[viewed.key],
                report: probe.resultsByAgent[viewed.agentId],
                hasProject: workspacePath !== null,
                testConnection: () => void tests.run(viewed),
                runCheck: () => runCheck(viewed.agentId, "safe"),
                openReport: () => setReportAgentId(viewed.agentId),
              }}
              onEditPath={(value) => {
                tests.invalidate(viewed.key);
                viewed.configuration?.setValue(value);
              }}
              onRescan={() => {
                tests.invalidate(viewed.key);
                void viewed.configuration?.probe();
              }}
              onApply={() => switching.request(viewed)}
              headerAction={
                customEntry ? (
                  <ConfirmIconAction
                    label="删除"
                    iconSize="dialog"
                    icon={<TrashIcon className="ui-icon-16" />}
                    disabled={tests.running?.key === viewed.key}
                    confirming={isConfirmingRemove}
                    setConfirming={setIsConfirmingRemove}
                    onConfirm={() => remove(viewed)}
                  />
                ) : undefined
              }
            >
              {customEntry ? (
                <CustomAgentForm
                  service={service}
                  entry={customEntry}
                  onSaved={() => tests.invalidate(viewed.key)}
                />
              ) : null}
            </AgentDetail>
          ) : null}
        </div>
      </div>
      {switching.dialog}
      {report ? (
        <ProtocolReportDialog
          result={report}
          step={probeStepOf(report.agentId) ?? null}
          canProbe={!isDiagnosing && workspacePath !== null}
          onDeepProbe={() => runCheck(report.agentId, "deep")}
          onClose={() => setReportAgentId(null)}
        />
      ) : null}
    </section>
  );
}
