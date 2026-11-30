import type { TraceHost } from "../../contracts/trace/types.ts";
import type { BrowserHost } from "./browser/types.ts";
import type { OptimizationHost } from "../../contracts/optimization/types.ts";
import type { TurnChangesHost } from "../../contracts/turnChanges/types.ts";
import type { McpManagementHost } from "../../contracts/mcp/management.ts";
import type { OfficeHost } from "../../contracts/office/types.ts";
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
  UpdatesHost,
  VisualGuideHost,
  WorkflowEngineHost,
} from "./types.ts";

import type {} from "cordis";

declare module "cordis" {
  interface Context {
    host: HostService;
  }
}

export interface HostService {
  readonly optimization?: OptimizationHost;
  readonly trace?: TraceHost;
  readonly turnChanges?: TurnChangesHost;
  readonly mcp?: McpManagementHost;
  readonly office?: OfficeHost;
  /** 仅桌面端提供。 */
  readonly visualGuide?: VisualGuideHost;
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
  /** 彻底停止一个常驻后台的工具（关窗只是隐藏，这条才是真退出）。 */
  stopTool(this: void, toolId: string): Promise<void>;
  /** 卸载时销毁独立窗口并停止进程。 */
  closeTool(this: void, toolId: string): Promise<void>;
  /** 打开「工具开发指导」窗口（内容与 AI 读的规范同源）。 */
  openToolsGuide(this: void): Promise<void>;
  writeToolArchive(this: void, path: string, bytes: Uint8Array): Promise<void>;
  listenLauncher(this: void, open: (target: string) => void | Promise<void>): Promise<() => void>;
}
export { AcpWriteError } from "./process/transportErrors.ts";
export { prepareSessionRecovery, type MigrationReport } from "./storage/sessionRecovery.ts";
export { openWindowRequests } from "./storage/windowRequests.ts";
export { desktopManagedStorage, flushNativeConfiguration, loadNativeConfiguration, nativeConfigurationStatus,
  nativeConversationTextStatus, webviewStorage } from "./storage/storage.ts";
