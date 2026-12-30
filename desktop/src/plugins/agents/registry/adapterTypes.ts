import type { BrandIconSource } from "../../../shared/ui/BrandIcon.tsx";
import type { HistoryEvidence } from "../../host/types.ts";
import type { AgentMcpManagement } from "../../../contracts/mcp/management.ts";
import type { AcpDiagnosticPrivacy } from "../../../contracts/acp/diagnosticPrivacy.ts";
import type { SkillProvider } from "../../host/types.ts";
import type { AcpDialect, AgentDialectHooks } from "../../acpRuntime/types.ts";
import type { AcpSessionEvent } from "../../acpRuntime/events.ts";
import type {
  AgentExecutableConfiguration,
  AgentRuntimeMode,
  AgentSettingsData,
} from "../configuration/types.ts";
import type {
  SkillInstallation,
  SkillPackageManager,
} from "../../skills/types.ts";
import type {
  AcpProxyPolicy,
  AcpTransport,
  HostAgentCommands,
  HostCommands,
  HostDiscoveryCommands,
} from "../../host/types.ts";
import type { HostArchiveFiles } from "../../host/types.ts";
import type { LoggerFactory } from "../../../shared/logging/logger.ts";
import type { IsolatedConfiguration } from "../../../contracts/optimization/types.ts";

export interface AgentSkillIsolation {
  readonly provider: string;
  launch(base: AgentLaunch, configuration: IsolatedConfiguration): AgentLaunch;
  verify(
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>,
    sessionId: string,
    expected: { name: string; path: string } | null,
    modelId: string,
  ): Promise<void>;
}

/** 一次 agent 启动的完整描述（transport 工厂的入参形状）。 */
export interface AgentLaunch {
  /** 完整 argv，如 ["C:/path/icode.exe", "acp"]。 */
  readonly command: readonly string[];
  /** 工作目录；null 表示继承宿主。 */
  readonly cwd: string | null;
  /** 追加的环境变量（与宿主环境合并）。 */
  readonly extraEnv: Readonly<Record<string, string>>;
  readonly proxyPolicy?: AcpProxyPolicy;
}

/** buildLaunch 的入参。 */
export interface AgentLaunchContext {
  /** 会话工作区目录（通过 session/new 的 cwd 参数传入）。 */
  readonly workspacePath: string | null;
  /** agent 可执行文件路径；缺省回退 PATH 查找（command 名语义）。 */
  readonly executablePath?: string;
}

export interface AgentConfigurationContext {
  readonly commands: HostAgentCommands;
  readonly signal: AbortSignal;
  readonly createLogger?: LoggerFactory;
}

/** 自定义传输层构造上下文（供不说 ACP 的 Agent 把原生协议桥接成标准 ACP）。 */
export interface AgentTransportContext {
  readonly createRawTransport: (
    launch: AgentLaunch,
  ) => Promise<AcpTransport | null>;
  readonly commands: HostCommands;
  readonly isolated?: boolean;
  readonly signal?: AbortSignal;
}

/** 静态限制不能替代运行插件对当前通道的资格验证。 */
interface InlineEditRequirements {
  readonly effort: "none" | "verified";
  readonly unverified: string;
}

export interface AgentAdapter {
  readonly inlineEditRequirements?: Readonly<
    Partial<Record<AgentRuntimeMode, InlineEditRequirements>>
  >;
  readonly skillIsolation?: AgentSkillIsolation;
  /** 同一原生会话可以在多个运行方式之间交接，AAW 的存储按来源分开。 */
  readonly runtimeStores?: readonly string[];
  readonly journalDiff?: boolean;
  readonly diagnosticPrivacy?: AcpDiagnosticPrivacy;
  readonly mcpManagement?: AgentMcpManagement;
  readonly deleteSession?: (
    host: HostArchiveFiles & HostCommands,
    launch: AgentLaunch,
    sessionId: string,
  ) => Promise<void>;
  readonly imageOnlyPromptFallback?: boolean;
  /** 识别回放在已知带图原文之后追加的内容。 */
  readonly matchesImageReplaySuffix?: (suffix: string) => boolean;
  /** Opt-in cancel-and-follow-up interaction, never a native ACP steer claim. */
  readonly supportsSteer?: boolean;
  readonly readHistoryEvidence?: (
    host: HostArchiveFiles,
    sessionId: string,
    cwd: string,
  ) => Promise<HistoryEvidence | null>;
  /** Canonical identity for reporting only; never changes ACP model IDs. */
  readonly usageModelId?: (model: string) => string;
  /** Whether prompt-result totals define the displayed context usage. */
  readonly promptUsageBasis?: "prompt-total";
  /** Record prompt totals while retaining the independently reported context. */
  readonly turnUsageBasis?: "prompt-total";
  /** Optional storage prefix for reported session counters. */
  readonly sessionUsageCachePrefix?: string;
  /** Scope of the counters returned in a prompt response. */
  readonly promptUsage?: {
    readonly accounting: "turn" | "turn-delta";
  };
  /** Shared per-connection budget for list/new/load/prompt; not a session limit. */
  readonly maxConcurrentRequests?: number;
  /** Optional force-stop grace after a user cancellation. Omitted means no timer. */
  readonly cancellationGraceMs?: number;
  readonly settingsDefaults?: AgentSettingsData;
  readonly migrateSettings?: (
    stored: AgentSettingsData | undefined,
    legacy: Readonly<Record<string, unknown>>,
  ) => AgentSettingsData;
  /** Optional initialization of this Agent's executable configuration. */
  readonly initializeConfiguration?: (
    settings: object,
    context: AgentConfigurationContext,
  ) => Promise<void>;
  readonly executableConfiguration?: (
    settings: object,
    context: AgentConfigurationContext,
    mode?: AgentRuntimeMode,
  ) => AgentExecutableConfiguration;
  readonly configuredExecutable?: (
    settings: object,
    toolPaths: object,
  ) => string | undefined;
  readonly skillInstallation?: SkillInstallation;
  readonly skillLibrary?: SkillProvider;
  readonly slashSkillSource?: "catalog" | "session";
  readonly skillPackages?: (
    host: HostCommands,
    executable: string,
  ) => SkillPackageManager;
  /** 稳定标识（日志与设置引用）。 */
  readonly id: string;
  /** 展示名（界面与日志）。 */
  readonly displayName: string;
  /** 品牌图标；省略时用通用图标。 */
  readonly icon?: BrandIconSource;
  /** 产出启动描述。 */
  buildLaunch(context: AgentLaunchContext): AgentLaunch;
  /** 可选的异步启动校验/归一化（含找到本机实际安装的程序），不改写用户配置或连接身份。 */
  readonly prepareLaunch?: (
    launch: AgentLaunch,
    commands: HostDiscoveryCommands,
    signal?: AbortSignal,
  ) => Promise<AgentLaunch>;
  /** 可选的自定义传输层构造器；缺省直连标准宿主 stdio transport。 */
  readonly createTransport?: (
    launch: AgentLaunch,
    context: AgentTransportContext,
  ) => Promise<AcpTransport | null>;
  /** initialize 握手的客户端标识（AcpSession clientInfo）。 */
  readonly clientInfo: { readonly name: string; readonly version?: string };
  /**
   * 创建方言挂接（私有通知翻译 + 私有反向请求处理，注入 AcpSession）。
   * 纯标准 ACP agent 可省略——协议层对未知消息已有兜底透传。
   */
  readonly createDialect?: (hooks: AgentDialectHooks) => AcpDialect;
  /** 可选的 agent 专属压缩历史读取器。 */
  readonly readArchive?: (
    host: HostArchiveFiles,
    sessionId: string,
    cwd: string,
  ) => Promise<AcpSessionEvent[]>;
  /** 方言注记（扩展通知 / 反向请求名等，供诊断与人读）。 */
  readonly normalizePermission?: (
    toolCall: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>;
  readonly notes: readonly string[];
}
