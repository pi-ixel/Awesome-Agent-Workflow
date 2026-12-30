import type {VoiceHost} from "../../contracts/voiceInput/types.ts";
import type { TraceHost } from "../../contracts/trace/types.ts";
import type { BrowserHost } from "./browser/types.ts";
import type { OptimizationHost } from "../../contracts/optimization/types.ts";
import type { TaskTriggersHost } from "../../contracts/taskTriggers/types.ts";
import type { TurnChangesHost } from "../../contracts/turnChanges/types.ts";
import type { McpManagementHost } from "../../contracts/mcp/management.ts";
import type { MarketplaceHost } from "../../contracts/marketplace/types.ts";
import type {
  AcpProcessHost,
  AcpTransport,
  AcpTransportLaunchOptions,
  AccountHost,
  CodeAgentCreditResult,
  CodeAgentTokenResult,
  DesktopWindowHost,
  DiagnosticsHost,
  DocumentFileHost,
  ExitDiagnostics,
  GitHost,
  CodehubHost,
  HostAgentCommands,
  HostArchiveFiles,
  HostDialogs,
  HostExitGate,
  HostNotifications,
  HostShell,
  HostStorage,
  OpsSidecarHost,
  ProcessRunner,
  PtyNativeHost,
  RemoteDocumentFileProvider,
  RemoteGitProvider,
  RemoteTerminalResolver,
  SkillFiles,
  SupervisorLedgerHost,
  AgentToolsHost,
  SessionRecordsHost,
  SupervisorDocsHost,
  UpdatesHost,
  VisualGuideHost,
  WorkflowEngineHost,
} from "./types.ts";

import type { DeskPilotHost } from "./adapters/deskpilot.ts";
import type {} from "cordis";

declare module "cordis" {
  interface Context {
    host: HostService;
  }
}

export interface ToolPanelBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cutout?: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
}

/** 工具插件使用的原生展示接口，工作台布局仍由工具插件自己管理。 */
export interface ToolPanelHost {
  isSupported(): boolean;
  attach(
    toolId: string,
    dir: string | undefined,
    viewKey: string,
  ): Promise<void>;
  layout(
    toolId: string,
    viewKey: string,
    bounds: ToolPanelBounds | null,
  ): Promise<boolean>;
  close(toolId: string, viewKey: string): Promise<void>;
  onWindowOpened(open: (toolId: string) => void): Promise<() => void>;
  onTabRequested(
    open: (request: { toolId: string; viewKey: string }) => void,
  ): Promise<() => void>;
}

/** 令牌和网络地址只在 Rust 侧使用。每次打开获得独立的会话资源句柄。 */
export interface SessionLeaseScope {
  readonly directory: string;
  readonly project: string;
  readonly roots: readonly string[];
  readonly source?: string;
  readonly operation: string;
  readonly parent?: string;
  readonly servers: readonly unknown[];
}
export interface CodeAgentSdkConnection {
  readonly plugins?: readonly string[];
  readonly version: string;
  /** 切换时在刚核验的服务上为原会话申请独立权限和订阅。 */
  leaseForSwitch?(scope: SessionLeaseScope): Promise<CodeAgentSdkConnection>;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  subscribe(
    directory: string,
    workspace: string | null,
    receive: (event: Record<string, unknown>) => void,
  ): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

export interface CodeAgentSdkHost {
  readonly sessionLeases?: boolean;
  open(
    binaryPath: string,
    scope?: SessionLeaseScope,
  ): Promise<CodeAgentSdkConnection>;
}

export interface HostService {
  readonly codeagentSdk?: CodeAgentSdkHost;
  readonly marketplace?: MarketplaceHost;
  readonly presentation?: PresentationHost;
  readonly voice?: VoiceHost;
  readonly optimization?: OptimizationHost;
  readonly trace?: TraceHost;
  readonly turnChanges?: TurnChangesHost;
  readonly mcp?: McpManagementHost;
  /** 仅桌面端提供。 */
  readonly visualGuide?: VisualGuideHost;
  /** 仅桌面端提供。 */
  readonly agentTools?: AgentToolsHost;
  /** 仅桌面端提供。 */
  readonly sessionRecords?: SessionRecordsHost;
  /** 仅桌面端提供。 */
  readonly supervisorDocs?: SupervisorDocsHost;
  /** 仅桌面端提供。 */
  readonly supervisorLedger?: SupervisorLedgerHost;
  /** 仅桌面端提供：事件任务的监听。 */
  readonly taskTriggers?: TaskTriggersHost;
  readonly toolAgent?: ToolAgentHost;
  readonly deskpilot?: DeskPilotHost;
  isNative(): boolean;
  readonly acpProcess: AcpProcessHost;
  readonly browser: BrowserHost;
  openDevelopmentAcpTransport(
    options: AcpTransportLaunchOptions,
  ): Promise<AcpTransport | null>;
  readonly storage: HostStorage;
  readonly diagnostics: DiagnosticsHost;
  registerExitDiagnostics(flush: ExitDiagnostics): () => void;
  readonly commands: HostAgentCommands;
  readonly window: DesktopWindowHost;
  readonly dialogs: HostDialogs;
  readonly shell: HostShell;
  readonly exitGate: HostExitGate;
  readonly notifications: HostNotifications;
  readonly archives: HostArchiveFiles;
  readonly files: DocumentFileHost;
  registerRemoteDocumentFiles(provider: RemoteDocumentFileProvider): () => void;
  readonly git: GitHost;
  readonly codehub?: CodehubHost;
  registerRemoteGit(provider: RemoteGitProvider): () => void;
  readonly terminal: PtyNativeHost;
  registerRemoteTerminalResolver(resolver: RemoteTerminalResolver): () => void;
  readonly process: ProcessRunner;
  readonly skills: SkillFiles;
  readonly account: AccountHost;
  readCodeAgentCredit(): Promise<CodeAgentCreditResult>;
  readCodeAgentTokenQuota(modelId?: string): Promise<CodeAgentTokenResult>;
  readonly updates: UpdatesHost;
  readonly workflowEngine: WorkflowEngineHost;
  readonly opsSidecar: OpsSidecarHost;
  /**
   * 打开一个工具窗口。不给 `toolId` 时打开启动器（工具列表）。
   *
   * `dir` 是安装记录里的运行副本目录：前端知道自己装的东西在哪，Rust 不该
   * 再按 `tools_root/<id>` 猜一遍（dev 期仓库目录、打包期数据目录，两套
   * 解析规则已经让"装了打不开"出过真实事故）。省略时走 Rust 侧的兼容解析。
   */
  openTool(this: void, toolId?: string, dir?: string): Promise<void>;
  readonly toolPanels?: ToolPanelHost;
  /** 彻底停止一个常驻后台的工具（关窗只是隐藏，这条才是真退出）。 */
  stopTool(this: void, toolId: string): Promise<void>;
  /** 卸载时销毁独立窗口并停止进程。 */
  closeTool(this: void, toolId: string): Promise<void>;
  /** 打开「工具开发指导」窗口（内容与 AI 读的规范同源）。 */
  openToolsGuide(this: void): Promise<void>;
  writeToolArchive(this: void, path: string, bytes: Uint8Array): Promise<void>;
  listenLauncher(
    this: void,
    open: (target: string) => void | Promise<void>,
  ): Promise<() => void>;
}

export interface ToolAgentRequest {
  readonly requestId: string;
  readonly instance: string;
  readonly owner: string;
  readonly toolId: string;
  readonly operation: string;
  readonly workspace: string | null;
  readonly args: unknown;
}

export interface ToolAgentHost {
  listenRequest(
    receive: (request: ToolAgentRequest) => void,
  ): Promise<() => void>;
  listenDetach(receive: (instance: string) => void): Promise<() => void>;
  reply(
    requestId: string,
    value: unknown,
    error: string | null,
  ): Promise<boolean>;
}

export interface PresentationHandle {
  readonly url: string;
  readonly readOnly: boolean;
  readonly executable?: string;
  readonly sessionFile?: string;
  readonly lease: string;
}

export interface PresentationHost {
  open(path: string, createDraft?: boolean): Promise<PresentationHandle>;
  release(lease: string): Promise<void>;
  readClipboardText(): Promise<string>;
  chooseCopyPath(path: string): Promise<string | null>;
}
export { AcpWriteError } from "./process/transportErrors.ts";
export {
  prepareSessionRecovery,
  type MigrationReport,
} from "./storage/sessionRecovery.ts";
export { openWindowRequests } from "./storage/windowRequests.ts";
export type {
  DeskPilotApproval,
  DeskPilotHost,
  DeskPilotLeaseEvent,
  DeskPilotStatus,
  DeskPilotTakeoverEvent,
} from "./adapters/deskpilot.ts";
export {
  desktopManagedStorage,
  flushNativeConfiguration,
  loadNativeConfiguration,
  nativeConfigurationStatus,
  nativeConversationTextStatus,
  webviewStorage,
} from "./storage/storage.ts";
