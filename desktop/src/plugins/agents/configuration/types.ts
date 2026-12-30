import type { AgentInstallProgress } from "../../host/types.ts";

export type AgentRuntimeMode = "acp" | "sdk";

export interface AgentInstallControl {
  /** 从哪里下载，给用户看。 */
  readonly source: string;
  readonly progress?: AgentInstallProgress;
  readonly error?: string;
  /** 上次操作的结果，如「已是最新版」。 */
  readonly message?: string;
  readonly start: () => Promise<void>;
  readonly cancel: () => void;
  /** 只有本应用装的才有。 */
  readonly remove?: () => Promise<void>;
}

export interface AgentAccountControl {
  /** 查不出来（离线、超时）时为 undefined。 */
  readonly isLoggedIn: boolean | undefined;
  /** 登录的是哪个账户；厂商程序不说时省略。 */
  readonly name?: string;
  readonly isLoggingIn: boolean;
  readonly error?: string;
  /** 打开厂商自己的登录流程；宿主不支持时省略。 */
  readonly login?: () => Promise<void>;
  /** 清掉厂商程序保存的凭据；只在已登录时提供。 */
  readonly logout?: () => Promise<void>;
}

/** Optional executable editor supplied by an adapter. */
export interface AgentExecutableConfiguration {
  readonly runtime?: {
    readonly value: AgentRuntimeMode;
    readonly save: (mode: AgentRuntimeMode) => void;
  };
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  /** 支持独立测试时，value 是可编辑路径，此项保留最近一次应用的路径。 */
  readonly appliedValue?: string;
  readonly probing: boolean;
  readonly detectedPath?: string;
  /** 检测到的程序的版本号与来源（PATH、厂商桌面版、AAW 安装等）。 */
  readonly version?: string;
  readonly from?: string;
  /** 代为安装：没找到程序时能装，本应用装的能更新和卸载；其他来源省略。 */
  readonly install?: AgentInstallControl;
  /** 账户登录；还没找到程序时省略。 */
  readonly account?: AgentAccountControl;
  readonly error?: string;
  /** 可选的环境/登录就绪徽标（供设置页行内直接展示，如「已登录」「未登录」「未安装」）。 */
  readonly statusBadge?: {
    readonly label: string;
    readonly tone: "ok" | "warn" | "danger" | "info" | "neutral";
    readonly detail?: string;
  };
  /** 打开设置页时自动后台触发一次轻量探测（不阻塞启动）。 */
  readonly autoProbe?: boolean;
  readonly setValue: (value: string) => void;
  readonly probe: () => Promise<void>;
}

/** Opaque per-Agent configuration; only its adapter interprets the values. */
export type AgentSettingsData = Readonly<Record<string, unknown>>;
export type AgentSettingsMap = Readonly<Record<string, AgentSettingsData>>;
export interface AgentSettingsAccess {
  getAgentSettings(id: string): AgentSettingsData;
  setAgentSettings(id: string, patch: AgentSettingsData): void;
  getAgentSettingsState(id: string): AgentSettingsData;
  setAgentSettingsState(id: string, patch: AgentSettingsData): void;
}

export interface CustomAgentEntry {
  readonly id: string;
  readonly name: string;
  /** 完整 argv（含程序与子命令，如 ["opencode", "acp"]）。 */
  readonly command: readonly string[];
  readonly supportsCustomAnswers?: boolean;
}

/** 本机扫描命中的原生 ACP CLI（不持久化，每次扫描现算）。 */
export interface DiscoveredAgent {
  readonly id: string;
  readonly name: string;
  /** 扫描展示路径（where/which 的首个命中）。 */
  readonly path: string;
  /** 解析出的可直接 spawn 的真 exe（Windows npm shim 之外的）；未解析到省略。 */
  readonly exePath?: string;
}

export interface AgentPreferences {
  readonly codeagentRuntime?: AgentRuntimeMode;
  readonly agentSettings: AgentSettingsMap;
  readonly agents: readonly CustomAgentEntry[];
  readonly activeAgentId: string;
}

export interface AgentConfigurationState
  extends AgentPreferences, AgentSettingsAccess {
  readonly setCodeagentRuntime: (
    mode: AgentRuntimeMode,
    settings?: AgentSettingsMap,
  ) => void;
  readonly agentSettingsState: AgentSettingsMap;
  readonly discoveredAgents: readonly DiscoveredAgent[];
  readonly isScanningAgents: boolean;
  /** 切换新会话使用的 agent；非法 id 忽略并记日志。 */
  setActiveAgentId: (agentId: string) => void;
  /** 添加自定义 agent（名称 + 命令行）；校验失败返回错误文案，成功返回 null。 */
  addCustomAgent: (
    name: string,
    commandText: string,
    supportsCustomAnswers?: boolean,
  ) => string | null;
  updateCustomAgent: (
    id: string,
    name: string,
    commandText: string,
    supportsCustomAnswers?: boolean,
  ) => string | null;
  removeCustomAgent: (agentId: string) => void;
  resetToDefaults: () => void;
}
