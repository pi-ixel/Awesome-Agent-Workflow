import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { redactText } from "../../../shared/logging/logPrivacy.ts";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import type { AgentSwitchGuard, AgentSwitchWork } from "../service.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { DangerButton } from "../../../shared/ui/controls.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { PencilIcon } from "../../../shared/ui/icons.tsx";
import { settingsInputClass } from "../../../shared/ui/SettingsPageParts";
/**
 * 设置页「Agent」分片（多 agent 管理的一等入口，UI 层组装模块）：
 *
 * - 会话 Agent 列表卡：内置 / 本机发现 / 自定义三来源；点行切换当前
 *   agent（确认后停止旧任务）；每行带「协议自检」与该 agent 最近一次自检的
 *   摘要徽标；自定义项可删除；底部添加表单 + 本机扫描。
 * - 协议自检报告卡：最近一次自检的完整检查矩阵（握手 / 能力声明 / 会话
 *   能力 / 事件观测，每行状态徽标 + 依据 + 缺失时的功能影响），深度
 *   探查（两轮真实对话：轻量回复 + 多步任务）在此发起。
 *
 * Agents 服务执行自检并持有探查结果。界面通过 protocolChecks.ts 推导检查表。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentProbeResult } from "../probe/types.ts";
import { useStore } from "zustand";
import type { ProjectService } from "../../project/service.ts";
import type { AgentRuntimeSwitch } from "../../project/types.ts";
import {
  deriveProtocolChecks,
  probeSummary,
  type CheckStatus,
} from "./protocolChecks.ts";
import type { AgentsService } from "../service.ts";
import type {
  AgentExecutableConfiguration,
  AgentRuntimeMode,
  ConnectionTestResult,
} from "../types.ts";
import {
  ActionButton,
  Badge,
  btnSecondary,
  RadioDot,
  Spinner,
  ToggleSwitch,
} from "../../../shared/ui/controls";

/** 路径 / 命令类输入（与设置页共用视觉）。 */
const textInputClass = `${settingsInputClass} font-mono`;

// ------------------------------------------------------------- 探查发起

function probeAgent(
  service: AgentsService,
  agentId: string,
  depth: "safe" | "deep",
  cwd: string,
  toolPaths: object,
): void {
  void service.runProtocolCheck(agentId, { depth, cwd, toolPaths });
}

// ------------------------------------------------------------- 摘要徽标

/** 行尾自检摘要：ok/warn/danger 计数 + 耗时（无结果显示「未检测」）。 */
function ProbeSummaryBadge({ result }: { readonly result: AgentProbeResult }) {
  const summary = useMemo(
    () => probeSummary(deriveProtocolChecks(result)),
    [result],
  );
  const tone = !result.ok ? "danger" : summary.warn > 0 ? "warn" : "ok";
  return (
    <Badge tone={tone} title="该 agent 最近一次协议自检结论">
      {result.ok
        ? `${String(summary.ok)}✓ ${String(summary.warn)}✗ ${(result.elapsedMs / 1000).toFixed(1)}s`
        : "自检失败"}
    </Badge>
  );
}

// ------------------------------------------------------------- 列表卡

/** 列表行数据（三来源统一形状）。 */
interface AgentRow {
  /** 只有界面状态按行区分。会话、草稿、历史仍使用原 Agent 身份。 */
  readonly key: string;
  readonly agentId: string;
  readonly mode?: AgentRuntimeMode;
  readonly configuration?: AgentExecutableConfiguration;
  readonly name: string;
  readonly source: "内置" | "本机发现" | "自定义";
  readonly tone: "ok" | "info" | "neutral";
  readonly command: string;
  readonly removable: boolean;
}

/** 会话 Agent 列表卡：切换 + 自检 + 自定义管理 + 本机扫描。 */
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

interface AgentSettingsViewProps extends Omit<
  AgentsSettingsProps,
  "workspace"
> {
  readonly workspacePath: string | null;
  readonly toolPaths: object;
}

function AgentListCard({
  agents: service,
  switchAgent,
  switchGuard,
  workspacePath,
  toolPaths,
}: AgentSettingsViewProps) {
  const settings = useStore(service.configuration);
  const { activeAgentId, isScanningAgents } = settings;
  const builtins = service.listBuiltins();
  const [switchTarget, setSwitchTarget] = useState<AgentRow | null>(null);
  const [switchBusy, setSwitchBusy] = useState(false);
  const switchRequest = useRef(0);
  const [removeAfterSwitch, setRemoveAfterSwitch] = useState<string | null>(
    null,
  );
  // 切换闸：弹窗打开时才查（引擎真相，含其他项目）；查询失败按无运行处理，
  // 不因探查故障堵死切换。
  const [activeWork, setActiveWork] = useState<
    readonly AgentSwitchWork[] | null
  >(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [commandDraft, setCommandDraft] = useState("");
  const [argsDraft, setArgsDraft] = useState("");
  const [supportsCustomAnswers, setSupportsCustomAnswers] = useState(false);
  const [expandedAgent, setExpandedAgent] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [connectionResults, setConnectionResults] = useState<
    Record<string, ConnectionTestResult>
  >({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testStep, setTestStep] = useState("");
  const testRequest = useRef(0);

  const phase = useStore(service.probeState, (state) => state.phase);
  const isDiagnosticBusy = useStore(
    service.probeState,
    (state) => state.isBusy,
  );
  const step = useStore(service.probeState, (state) => state.step);
  const probingAgentId = useStore(
    service.probeState,
    (state) => state.probingAgentId,
  );
  const resultsByAgent = useStore(
    service.probeState,
    (state) => state.resultsByAgent,
  );

  useEffect(() => {
    void service.scan();
    return () => {
      testRequest.current++;
    };
  }, [service]);

  const rows: readonly AgentRow[] = useMemo(
    () => [
      ...builtins.flatMap((adapter): AgentRow[] => {
        const agentId = adapter.id;
        const configuration = service.executableConfiguration(agentId);
        const row: AgentRow = {
          key: agentId,
          agentId,
          name: adapter.displayName,
          source: "内置",
          tone: "ok",
          command: service
            .buildLaunch(adapter, toolPaths, null)
            .command.join(" "),
          configuration,
          removable: false,
        };
        if (!configuration?.runtime) return [row];
        return (["acp", "sdk"] as const).map((mode) => ({
          ...row,
          key: `${agentId}:${mode}`,
          mode,
          name: `${adapter.displayName} · ${mode.toUpperCase()}`,
          configuration: service.executableConfiguration(agentId, mode),
        }));
      }),
      ...settings.discoveredAgents.map((item) => ({
        key: item.id,
        agentId: item.id,
        name: item.name,
        source: "本机发现" as const,
        tone: "info" as const,
        command:
          item.exePath === undefined
            ? `${item.name.toLowerCase()} acp · ${item.path}`
            : `${item.exePath} acp`,
        removable: false,
      })),
      ...settings.agents.map((item) => ({
        key: item.id,
        agentId: item.id,
        name: item.name,
        source: "自定义" as const,
        tone: "neutral" as const,
        command: item.command.join(" "),
        removable: true,
      })),
    ],
    [builtins, service, settings, toolPaths],
  );

  const submitAdd = (): void => {
    const program = commandDraft.trim().replace(/^"(.*)"$/, "$1");
    if (program.includes('"')) {
      setAddError("程序路径不能包含引号");
      return;
    }
    const base = (program.split(/[\\/]/).pop() ?? "")
      .replace(/\.(exe|cmd|bat)$/i, "")
      .toLowerCase();
    const args =
      argsDraft.trim() ||
      (builtins
        .find((adapter) => adapter.id === base)
        ?.buildLaunch({ workspacePath: null })
        .command.slice(1)
        .join(" ") ??
        (base === "opencode" ? "acp" : ""));
    const commandText = program ? `"${program}" ${args}` : "";
    const error =
      editingId === null
        ? service.addCustomAgent(nameDraft, commandText, supportsCustomAnswers)
        : service.updateCustomAgent(
            editingId,
            nameDraft,
            commandText,
            supportsCustomAnswers,
          );
    setAddError(error);
    if (error === null) {
      if (editingId !== null) {
        setConnectionResults((previous) => {
          const next = { ...previous };
          delete next[editingId];
          return next;
        });
      }
      setNameDraft("");
      setCommandDraft("");
      setArgsDraft("");
      setSupportsCustomAnswers(false);
      setEditingId(null);
    }
  };

  const testConnection = async (row: AgentRow): Promise<boolean> => {
    const { agentId, key, mode, configuration } = row;
    const request = ++testRequest.current;
    setTestingId(key);
    setTestStep(mode === "sdk" ? "检测 SDK" : "测试连接");
    setConnectionResults((previous) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });
    let result: ConnectionTestResult;
    try {
      const adapter = service.resolve(agentId, mode);
      if (!adapter || !service.probeRuntime)
        throw new Error("当前环境没有可用的探测服务");
      const report =
        mode === "sdk"
          ? await service.probeRuntime(adapter, toolPaths, mode)
          : await service.probeRuntime(
              adapter,
              toolPaths,
              mode ?? "acp",
              setTestStep,
            );
      result =
        typeof report === "string"
          ? {
              ok: true,
              message: `SDK 本机服务与认证通过${report ? " · " + redactText(report) : ""}，未验证模型调用`,
              stderr: "",
            }
          : report;
    } catch (error) {
      result = {
        ok: false,
        message: redactText(
          error instanceof Error ? error.message : String(error),
        ),
        stderr: "",
      };
    } finally {
      if (request === testRequest.current) setTestingId(null);
    }
    if (request !== testRequest.current) return false;
    const current = service.executableConfiguration(agentId, mode);
    if (
      current?.value !== configuration?.value ||
      current?.runtime?.value !== configuration?.runtime?.value
    )
      return false;
    setConnectionResults((previous) => ({ ...previous, [key]: result }));
    return result.ok;
  };

  const requestSwitch = async (row: AgentRow) => {
    const { mode, configuration } = row;
    const needsTest =
      mode === "sdk" ||
      (mode === "acp" &&
        (configuration?.runtime?.value !== mode ||
          configuration.appliedValue !== configuration.value));
    setSwitchError(null);
    if (needsTest && !(await testConnection(row))) return;
    setRemoveAfterSwitch(null);
    setSwitchTarget(row);
    setActiveWork(null);
    if (switchGuard)
      void switchGuard
        .activeWork()
        .then(setActiveWork)
        .catch(() => setActiveWork([]));
  };

  return (
    <div
      aria-label="会话 Agent"
      className="min-w-0 overflow-hidden rounded-popover border border-line bg-surface px-4"
    >
      <div className="border-b border-line px-0 py-3">
        <p className="text-ui-base font-medium text-ink">会话 Agent</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-faint">
          当前回复和审批结束后自动切换。所有 CodeAgent
          会话都使用选中的运行方式。
        </p>
        {workspacePath === null ? (
          <p role="alert" className="mt-1 text-xs text-warn-ink">
            协议自检和深度探查需要先打开项目；测试连接无需项目。
          </p>
        ) : null}
      </div>
      {switchBusy ? (
        <p role="status" className="py-2 text-sm text-ink-soft">
          正在准备 Agent，可再次选择并确认切换。
        </p>
      ) : null}
      {switchError && !switchTarget ? (
        <p role="alert" className="py-2 text-sm text-danger-ink">
          {switchError}
        </p>
      ) : null}
      {switchTarget ? (
        <ConfirmationDialog
          label="切换 Agent 确认"
          title={`切换到 ${switchTarget.name}？`}
          confirmLabel="确认切换"
          onCancel={() => {
            setSwitchTarget(null);
            setRemoveAfterSwitch(null);
          }}
          onConfirm={() => {
            const request = ++switchRequest.current;
            const removeId = removeAfterSwitch;
            const { agentId: target, mode, configuration } = switchTarget;
            const preference = configuration?.runtime;
            const runtime: AgentRuntimeSwitch | undefined =
              mode && preference
                ? {
                    runtimeId: mode,
                    isCurrent: () =>
                      service.executableConfiguration(target, mode)?.value ===
                      configuration.value,
                    commit: () => preference.save(mode),
                  }
                : undefined;
            setSwitchBusy(true);
            setSwitchError(null);
            setSwitchTarget(null);
            setRemoveAfterSwitch(null);
            setActiveWork(null);
            // 该回调只用于失败后的重试，首次成功在下面处理。
            void (
              removeId
                ? switchAgent(target, () => service.removeCustomAgent(removeId))
                : switchAgent(target, undefined, runtime)
            )
              .then(() => {
                if (request !== switchRequest.current) return;
                if (removeId) service.removeCustomAgent(removeId);
              })
              .catch((error: unknown) => {
                if (request === switchRequest.current)
                  setSwitchError(
                    redactText(
                      error instanceof Error ? error.message : String(error),
                    ),
                  );
              })
              .finally(() => {
                if (request === switchRequest.current) setSwitchBusy(false);
              });
          }}
        >
          <p>
            {switchTarget.mode
              ? "将核验已有会话。运行中的任务会阻止切换，未完成消息不会自动重发。"
              : "当前任务将停止，消息队列将暂停。已保存的历史会话会保留，未完成消息不会自动重发。"}
          </p>
          {switchGuard && activeWork !== null && activeWork.length > 0 ? (
            <p>{switchGuard.describe(activeWork)}</p>
          ) : null}
          {switchError ? (
            <p role="alert" className="text-danger-ink">
              {switchError}
            </p>
          ) : null}
        </ConfirmationDialog>
      ) : null}
      {rows.map((row) => {
        const { agentId, mode, configuration } = row;
        const isSdk = mode === "sdk";
        const isSelected =
          activeAgentId === agentId &&
          (!mode || configuration?.runtime?.value === mode);
        const isProbingThis = phase === "probing" && probingAgentId === agentId;
        const probeResult = resultsByAgent[agentId];
        const hasPendingPath =
          configuration?.appliedValue !== undefined &&
          configuration.appliedValue !== configuration.value;
        return (
          <div
            key={row.key}
            aria-label={`agent-${row.name}`}
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-line px-0 py-2.5"
          >
            <NavigationRow
              layout="compound"
              type="button"
              aria-pressed={isSelected}
              disabled={
                testingId !== null ||
                (!!mode && (isDiagnosticBusy || phase === "probing"))
              }
              onClick={() => void requestSwitch(row)}
              className={`flex min-h-9 min-w-0 flex-1 basis-44 flex-wrap items-center gap-2.5 rounded-control px-1.5 py-1 text-left transition-colors hover:bg-raised/60`}
            >
              <RadioDot checked={isSelected} appearance="neutral" />
              <span className="min-w-0 break-all text-ui-base text-ink">
                {row.name}
              </span>
              <Badge tone={row.tone}>{row.source}</Badge>
              {isSelected ? <Badge tone="ok">当前使用</Badge> : null}
              {hasPendingPath && <Badge tone="neutral">路径待应用</Badge>}
            </NavigationRow>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {isSdk ? null : isProbingThis ? (
                <span className="flex shrink-0 items-center gap-1.5 text-xs text-ink-faint">
                  <Spinner className="ui-icon-12" />
                  {step ?? "进行中"}
                </span>
              ) : probeResult !== undefined ? (
                <ProbeSummaryBadge result={probeResult} />
              ) : (
                <span className="shrink-0 text-2xs text-ink-ghost">未自检</span>
              )}
              <ActionButton
                tone="secondary"
                type="button"
                disabled={
                  testingId !== null || isDiagnosticBusy || phase === "probing"
                }
                onClick={() => {
                  void testConnection(row);
                }}
                className="shrink-0 px-3 py-1.5 text-sm"
              >
                {testingId === row.key
                  ? `${testStep}…`
                  : isSdk
                    ? "检测 SDK"
                    : "测试连接"}
              </ActionButton>
              {!isSdk && (
                <>
                  <ActionButton
                    tone="secondary"
                    type="button"
                    disabled={
                      phase === "probing" ||
                      isDiagnosticBusy ||
                      testingId !== null ||
                      workspacePath === null
                    }
                    onClick={() => {
                      if (workspacePath !== null)
                        probeAgent(
                          service,
                          agentId,
                          "safe",
                          workspacePath,
                          toolPaths,
                        );
                    }}
                    className="shrink-0 px-3 py-1.5 text-sm"
                  >
                    协议自检
                  </ActionButton>
                  <ActionButton
                    tone="secondary"
                    type="button"
                    disabled={
                      phase === "probing" ||
                      isDiagnosticBusy ||
                      testingId !== null ||
                      workspacePath === null
                    }
                    data-hint="两轮真实对话（轮 1 轻量回复；轮 2 列目录 + 跑命令，触发思考/工具/计划/审批）——消耗两次模型调用"
                    onClick={() => {
                      if (workspacePath !== null)
                        probeAgent(
                          service,
                          agentId,
                          "deep",
                          workspacePath,
                          toolPaths,
                        );
                    }}
                    className="shrink-0 px-3 py-1.5 text-sm"
                  >
                    深度探查
                  </ActionButton>
                </>
              )}
              {!row.removable && (
                <IconButton
                  iconSize="dialog"
                  type="button"
                  aria-label={`编辑 ${row.name}`}
                  data-hint="编辑"
                  aria-expanded={expandedAgent === row.key}
                  className={`${btnSecondary} flex shrink-0 items-center justify-center`}
                  onClick={() =>
                    setExpandedAgent((current) =>
                      current === row.key ? null : row.key,
                    )
                  }
                >
                  <PencilIcon className="ui-icon-16" />
                </IconButton>
              )}
              {row.removable ? (
                <>
                  <IconButton
                    iconSize="dialog"
                    type="button"
                    aria-label={`编辑 ${row.name}`}
                    data-hint="编辑"
                    disabled={testingId === row.key}
                    onClick={() => {
                      const entry = settings.agents.find(
                        (item) => item.id === row.key,
                      );
                      if (!entry) return;
                      setEditingId(entry.id);
                      setNameDraft(entry.name);
                      setCommandDraft(entry.command[0] ?? "");
                      setSupportsCustomAnswers(
                        entry.supportsCustomAnswers === true,
                      );
                      setArgsDraft(
                        entry.command
                          .slice(1)
                          .map((part) => (/\s/.test(part) ? `"${part}"` : part))
                          .join(" "),
                      );
                      setAddError(null);
                    }}
                    className={`${btnSecondary} flex shrink-0 items-center justify-center`}
                  >
                    <PencilIcon className="ui-icon-16" />
                  </IconButton>
                  <DangerButton
                    type="button"
                    disabled={testingId === row.key}
                    onClick={() => {
                      if (isSelected) {
                        setRemoveAfterSwitch(row.key);
                        setSwitchError(null);
                        setSwitchTarget(
                          rows.find(
                            (item) => item.agentId === builtins[0]?.id,
                          ) ?? null,
                        );
                      } else service.removeCustomAgent(row.key);
                    }}
                    className="shrink-0 px-2 py-1.5 text-sm"
                  >
                    删除
                  </DangerButton>
                </>
              ) : null}
            </div>
            {configuration ? (
              <div
                hidden={expandedAgent !== row.key}
                className="grid w-full grid-cols-1 items-center gap-2 rounded-control bg-raised/40 p-3 @min-[560px]/settings:grid-cols-[auto_minmax(0,1fr)_auto]"
              >
                {isSdk && (
                  <p className="text-ui-caption leading-relaxed text-ink-faint @min-[560px]/settings:col-span-3">
                    检测或切换时会自动连接或启动本机服务。也可填写 .bat、.exe
                    路径或安装目录。多目录项目需核对工作区。MCP
                    工具按会话验证权限，暂不支持 SSH 项目。
                  </p>
                )}
                <label
                  htmlFor={`agent-path-${row.key}`}
                  className="shrink-0 text-xs text-ink-faint"
                >
                  {configuration.label}
                </label>
                <input
                  id={`agent-path-${row.key}`}
                  value={configuration.value}
                  disabled={switchBusy || (!mode && testingId === row.key)}
                  onChange={(event) => {
                    if (testingId === row.key) {
                      testRequest.current++;
                      setTestingId(null);
                    }
                    configuration.setValue(event.currentTarget.value);
                    setConnectionResults((previous) => {
                      const next = { ...previous };
                      delete next[row.key];
                      return next;
                    });
                  }}
                  placeholder={configuration.placeholder}
                  className={textInputClass}
                />
                {!isSdk && (
                  <ActionButton
                    tone="secondary"
                    type="button"
                    disabled={
                      switchBusy ||
                      configuration.probing ||
                      testingId === row.key
                    }
                    onClick={() => {
                      setConnectionResults((previous) => {
                        const next = { ...previous };
                        delete next[row.key];
                        return next;
                      });
                      void configuration.probe();
                    }}
                    className="shrink-0 px-3 py-1.5 text-sm"
                  >
                    {configuration.probing ? "检测中…" : "重新检测路径"}
                  </ActionButton>
                )}
                {configuration.detectedPath ? (
                  <div className="flex min-w-0 items-center gap-2 @min-[560px]/settings:col-span-3">
                    <p
                      role="status"
                      data-hint={configuration.detectedPath}
                      className="min-w-0 flex-1 truncate text-ui-caption text-ink-mute"
                    >
                      检测到：{configuration.detectedPath}
                    </p>
                    {configuration.detectedPath !== configuration.value ? (
                      <ActionButton
                        tone="secondary"
                        type="button"
                        disabled={
                          switchBusy ||
                          testingId === row.key ||
                          configuration.probing
                        }
                        className="shrink-0 px-3 py-1.5 text-sm"
                        onClick={() => {
                          configuration.setValue(configuration.detectedPath!);
                          setConnectionResults((previous) => {
                            const next = { ...previous };
                            delete next[row.key];
                            return next;
                          });
                        }}
                      >
                        使用检测路径
                      </ActionButton>
                    ) : null}
                  </div>
                ) : null}
                {configuration.error ? (
                  <p
                    role="alert"
                    className="text-ui-caption text-danger-ink @min-[560px]/settings:col-span-3"
                  >
                    {configuration.error}
                  </p>
                ) : null}
                {isSelected || mode ? (
                  <ActionButton
                    tone="secondary"
                    type="button"
                    disabled={
                      switchBusy ||
                      testingId !== null ||
                      isDiagnosticBusy ||
                      phase === "probing"
                    }
                    className="justify-self-start px-3 py-1.5 text-sm @min-[560px]/settings:col-span-3"
                    onClick={() => void requestSwitch(row)}
                  >
                    {isSelected
                      ? "应用到当前连接"
                      : `切换到 ${mode?.toUpperCase()}`}
                  </ActionButton>
                ) : null}
              </div>
            ) : null}
            {!row.removable && !configuration && expandedAgent === row.key ? (
              <div className="w-full space-y-2 rounded-control bg-raised/40 p-3">
                <label className="block text-xs text-ink-mute">
                  启动命令
                  <input
                    aria-label={`${row.name} 启动命令`}
                    readOnly
                    value={row.command}
                    className={`${textInputClass} mt-2 w-full`}
                  />
                </label>
                <p className="text-xs text-ink-mute">
                  本机发现的路径由扫描维护；如需修改，请添加自定义 Agent。
                </p>
              </div>
            ) : null}
            {connectionResults[row.key] ? (
              <div role="status" className="w-full pl-7 text-xs">
                <p
                  className={
                    connectionResults[row.key]?.ok
                      ? "text-ok-ink"
                      : "text-danger-ink"
                  }
                >
                  {connectionResults[row.key]?.message}
                </p>
                {connectionResults[row.key]?.stderr ? (
                  <Disclosure
                    summary="进程输出"
                    defaultOpen={!connectionResults[row.key]?.ok}
                    className="mt-1 text-ink-mute"
                  >
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all">
                      {connectionResults[row.key]?.stderr}
                    </pre>
                  </Disclosure>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      <div className="grid grid-cols-1 items-center gap-2 border-t border-line py-3 @min-[560px]/settings:grid-cols-[minmax(0,144px)_minmax(0,1fr)_auto_auto]">
        <input
          type="text"
          aria-label="自定义 Agent 名称"
          placeholder="名称（如 内网 Agent）"
          value={nameDraft}
          onChange={(event) => {
            setNameDraft(event.currentTarget.value);
          }}
          className={settingsInputClass}
        />
        <input
          type="text"
          aria-label="自定义 Agent 程序或路径"
          placeholder="程序或路径（如 opencode）"
          value={commandDraft}
          onChange={(event) => {
            setCommandDraft(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") submitAdd();
          }}
          className={`${textInputClass} min-h-8 flex-1`}
        />
        <ActionButton
          tone="secondary"
          type="button"
          onClick={submitAdd}
          className="min-h-8 justify-self-start px-2.5 py-1 text-sm"
        >
          {editingId === null ? "添加" : "保存修改"}
        </ActionButton>
        {editingId !== null ? (
          <ActionButton
            tone="secondary"
            type="button"
            onClick={() => {
              setEditingId(null);
              setNameDraft("");
              setCommandDraft("");
              setArgsDraft("");
              setSupportsCustomAnswers(false);
              setAddError(null);
            }}
            className="min-h-8 justify-self-start px-2.5 py-1 text-sm"
          >
            取消
          </ActionButton>
        ) : null}
      </div>
      <Disclosure
        summary="高级配置"
        key={addError ?? editingId ?? "new"}
        defaultOpen={addError !== null || editingId !== null}
        className="border-t border-line py-3"
      >
        <label className="mt-3 grid gap-2 text-sm text-ink-mute">
          启动参数
          <input
            type="text"
            aria-label="自定义 Agent 启动参数"
            placeholder="启动参数（如 acp）"
            value={argsDraft}
            onChange={(event) => setArgsDraft(event.currentTarget.value)}
            className={`${textInputClass} min-h-8 flex-1`}
          />
        </label>
        <div className="mt-3 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm text-ink">支持自定义回答</p>
            <p className="text-ui-caption text-ink-mute">
              适用于能接收自由文本答案的 Agent。
            </p>
          </div>
          <ToggleSwitch
            label="支持自定义回答"
            checked={supportsCustomAnswers}
            onChange={setSupportsCustomAnswers}
          />
        </div>
      </Disclosure>
      {addError !== null ? (
        <p role="alert" className="px-0 pb-3 text-xs text-danger-ink">
          {addError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 border-t border-line px-0 py-2.5">
        <p className="text-xs text-ink-faint">
          {isScanningAgents
            ? "正在扫描本机原生 ACP CLI…"
            : settings.discoveredAgents.length > 0
              ? `本机发现 ${String(settings.discoveredAgents.length)} 个原生 ACP CLI（OpenCode 等）`
              : "未发现其他原生 ACP CLI（仅扫描内置候选清单）"}
        </p>
        <ActionButton
          tone="secondary"
          type="button"
          disabled={isScanningAgents}
          onClick={() => {
            void service.scan();
          }}
          className="shrink-0 px-3 py-1.5 text-sm"
        >
          重新扫描
        </ActionButton>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- 报告卡

/** 检查状态 → 徽标 tone。 */
const toneOf = (status: CheckStatus) =>
  status === "ok"
    ? "ok"
    : status === "warn"
      ? "warn"
      : status === "danger"
        ? "danger"
        : status === "info"
          ? "info"
          : "neutral";

/** 协议自检报告卡：最近一次自检的完整矩阵 + 深度探查。 */
function ProtocolReportCard({
  agents: service,
  workspacePath,
  toolPaths,
}: Omit<AgentSettingsViewProps, "switchAgent">) {
  const result = useStore(service.probeState, (state) => state.result);
  const phase = useStore(service.probeState, (state) => state.phase);
  const isDiagnosticBusy = useStore(
    service.probeState,
    (state) => state.isBusy,
  );
  const step = useStore(service.probeState, (state) => state.step);
  const probingAgentId = useStore(
    service.probeState,
    (state) => state.probingAgentId,
  );

  const groups = useMemo(
    () => (result === null ? [] : deriveProtocolChecks(result)),
    [result],
  );
  const summary = useMemo(() => probeSummary(groups), [groups]);

  return (
    <div
      aria-label="协议自检报告"
      className="min-w-0 overflow-hidden rounded-popover border border-line bg-surface px-4"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-0 py-3">
        <p className="text-ui-base font-medium text-ink">协议自检报告</p>
        {result !== null ? (
          <>
            <span className="text-sm text-ink">
              {result.agentLabel}
              {result.agentVersion === null ? "" : ` ${result.agentVersion}`}
            </span>
            <Badge tone={result.depth === "deep" ? "info" : "neutral"}>
              {result.depth === "deep" ? "深度探查" : "安全探查"}
            </Badge>
            <span className="text-xs text-ink-faint">
              {String(summary.ok)} 项能力满足 · {String(summary.warn)}{" "}
              项缺失/待接入
              {summary.danger > 0 ? ` · ${String(summary.danger)} 项失败` : ""}
              {" · 耗时 "}
              {(result.elapsedMs / 1000).toFixed(1)}s
            </span>
          </>
        ) : null}
        {result !== null ? (
          <ActionButton
            tone="secondary"
            type="button"
            disabled={
              isDiagnosticBusy || phase === "probing" || workspacePath === null
            }
            onClick={() => {
              if (workspacePath !== null)
                probeAgent(
                  service,
                  result.agentId,
                  "deep",
                  workspacePath,
                  toolPaths,
                );
            }}
            className="ml-auto shrink-0 min-h-8 px-2.5 py-1 text-sm"
            data-hint="对刚自检的 agent 发两轮真实对话（轮 1 轻量回复；轮 2 列目录 + 跑命令，触发思考/工具/计划/审批）——消耗两次模型调用"
          >
            {phase === "probing" && probingAgentId === result.agentId
              ? (step ?? "深度探查中") + "…"
              : "深度探查（消耗两次模型调用）"}
          </ActionButton>
        ) : null}
      </div>
      {/* 图例：先回答「我要不要管」——只有缺失/失败需要看，其余明示无需处理 */}
      <p className="border-b border-line px-0 py-2 text-xs leading-relaxed text-ink-ghost">
        按「能力」核验，与 agent 底座无关。读法：只看
        <span className="text-warn-ink">缺失 / 已提供未接入</span>
        的行（影响写在行内）；<span className="text-ok-ink">支持</span> 与
        <span className="text-ink-mute">待验证</span>{" "}
        无需处理（待验证＝安全探查不触发对话，属正常）；想把待验证的行坐实，
        点右上「深度探查」跑两轮真实对话（轻量回复 + 多步任务）。
      </p>
      {result === null ? (
        <p className="px-0 py-4 text-sm text-ink-faint">
          尚未自检。对上方某个 agent 点「协议自检」，即可得到它对我们全部
          接口依赖的支持矩阵——不同底座各跑一次，逐行对比差异与影响。
        </p>
      ) : (
        groups.map((group) => (
          <section
            key={group.key}
            aria-label={group.title}
            className="border-t border-line first:border-t-0"
          >
            <h3 className="px-0 pt-3 pb-1.5 text-sm font-medium text-ink">
              {group.title}
            </h3>
            {group.rows.map((row) => (
              <div key={row.key} className="px-0 py-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={toneOf(row.status)}>{row.badge}</Badge>
                  <span className="text-sm text-ink">{row.label}</span>
                </div>
                {row.detail.length > 0 || row.impact.length > 0 ? (
                  <div className="mt-1 space-y-0.5 pl-1">
                    {row.detail.length > 0 ? (
                      <p className="text-xs text-ink-mute">{row.detail}</p>
                    ) : null}
                    {row.impact.length > 0 ? (
                      <p className="text-xs text-warn-ink">
                        影响：{row.impact}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))}
          </section>
        ))
      )}
    </div>
  );
}

/** 设置页「Agent」分片：列表卡 + 报告卡。 */
export function AgentsSettingsSection({
  workspace,
  ...props
}: AgentsSettingsProps) {
  const workspacePath = useStore(
    workspace,
    (state) =>
      state.selectedPath ??
      state.activePath ??
      state.recentWorkspaces[0]?.path ??
      null,
  );
  const toolPaths = useStore(workspace, (state) => state.toolPaths);
  return (
    <div className="flex flex-col gap-5">
      <AgentListCard
        {...props}
        workspacePath={workspacePath}
        toolPaths={toolPaths}
      />
      <ProtocolReportCard
        agents={props.agents}
        workspacePath={workspacePath}
        toolPaths={toolPaths}
      />
    </div>
  );
}
