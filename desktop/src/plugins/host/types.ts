/** Complete, bounded source evidence. No conversation text crosses this port. */
export interface HistoryEvidence {
  readonly version: string;
  readonly users: readonly {
    readonly digest: string;
    readonly bytes: number;
    readonly compact: boolean;
    readonly sourceId: string;
  }[];
}

import type { LogEntry } from "../../shared/logging/types.ts";
import type { LoggerFactory } from "../../shared/logging/logger.ts";

import type { SsoLoginPollWire } from "./adapters/ssoTypes.ts";
import type { AcpProxyPolicy } from "./process/transportTypes.ts";

export type {
  FileEntry,
  FileSearchMatch,
  FileSearchPage,
  FileSearchSession,
  DirectoryResult,
  FilePreview,
  TextChunk,
  WindowAction,
  WatchPath,
  DocumentFileHost,
  RemoteDocumentFileProvider,
  RemoteGitProvider,
  GitSource,
  GitChange,
  GitSnapshot,
  GitDiff,
  GitAction, GitReply, GitSelection,
  GitBranch, GitInspect, GitHistoryQuery, GitHistoryPage,
  GitCommit,
  GitHost,
} from "./filesystem/types.ts";

export type {
  PtyOutputWire,
  PtyExitWire,
  PtySpawnWire,
  PtySpawnOptions,
  PtyNativeHost,
  RemoteTerminalResolver,
} from "./process/ptyTypes.ts";

export type {
  UpdatePreferences,
  UpdateManifest,
  UpdateSnapshot,
  UpdatesHost,
} from "./adapters/updateTypes.ts";

export type {
  CliFailureKind,
  CliRunResult,
  CliRunOptions,
  ProcessRunner,
} from "./process/runnerTypes.ts";

export type { SsoFetchWire, SsoLoginPollWire } from "./adapters/ssoTypes.ts";

export type {
  TransportExit,
  TransportLineHandler,
  TransportStderrHandler,
  TransportExitHandler,
  AcpTransport,
  AcpTransportLaunchOptions,
  AcpProxyPolicy,
} from "./process/transportTypes.ts";

/** 一次外部命令执行的结果（exit code 与标准输出/错误）。 */
export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * 宿主能力接口：
 * copy_dir 为「先删目标再整树复制」的覆盖语义。
 */
/** 卸载清理：删掉某工具的项目目录与用户数据。 */
export interface ToolPurgeInput {
  readonly toolId: string;
  /** 配置中的账号标识，磁盘目录段由宿主转换。 */
  readonly owner: string;
  /** 要删除的项目目录；宿主会校验每个目录确实含该工具的 manifest.json。 */
  readonly projectDirs: readonly string[];
  readonly stage?: boolean;
}

export interface ToolPurgeReport {
  /** 已暂存的文件须等安装记录提交后才能删除。 */
  readonly staged?: boolean;
  readonly removedDirs: readonly string[];
  /** **不该删**的目录（清单读不出来、或 id 对不上）。跳过属于正常，界面如实报数即可。 */
  readonly skippedDirs: readonly string[];
  /**
   * **该删但没删掉**的目录（被占用、权限不足）。
   *
   * 必须与 `skippedDirs` 分开：两者的处理相反。前者可以放心撤记录，后者一撤
   * 就变成"盘上留着几十 MB、卡片没了、再没有重试入口"。有这一项时界面要留住
   * 记录，让用户关掉占用它的程序再点一次。
   */
  readonly failedDirs: readonly string[];
  readonly removedData: boolean;
  /** `backups/<账号>/<id>`（只有一份上一版清单）是否删掉了。 */
  readonly removedBackup: boolean;
  /**
   * `secrets/<账号>/<id>.json`（工具存下的加密凭据）是否删掉了。
   *
   * 它不属于"工具数据"那份 JSON，却同样敏感：卸载后留在盘上，重装一个同 id
   * 的工具就能读到。卸载必须一起清。
   */
  readonly removedSecrets: boolean;
}

/** `tool_prune_versions` 的报告（与 Rust 侧 `ToolPruneReport` 一一对应）。 */
export interface ToolPruneReport {
  /** 真删掉了的目录。 */
  readonly removed: readonly string[];
  /** 被记录引用或正被窗口/进程使用，因此保留的目录。 */
  readonly kept: readonly string[];
  /** 该删但没删掉（被占用、权限不足），下次还会再试。 */
  readonly skipped: readonly string[];
}

export interface HostRuntime {
  /** 实现类别：tauri（真实宿主）| demo（内存替身）。 */
  readonly kind: "tauri" | "demo";
  /** 用户主目录；旧宿主可不提供，自动探测跳过用户级安装目录。 */
  homeDir?(): Promise<string>;
  readAgentHistoryEvidence?(
    agentId: string,
    sessionId: string,
    cwd: string,
  ): Promise<HistoryEvidence | null>;
  deleteAgentSession?(
    agentId: string,
    sessionId: string,
    cwd: string,
  ): Promise<void>;
  /** 执行外部命令并等待退出（含超时保护）。失败以非零 code / stderr 表达。 */
  runCommand(program: string, args: readonly string[]): Promise<CommandResult>;
  /** 路径是否存在（文件或目录）。 */
  pathExists(path: string): Promise<boolean>;
  /** 列出目录的直接子目录名（排序稳定，供清单展示）。 */
  listDirNames(path: string): Promise<readonly string[]>;
  /** 整树复制 src → dst；dst 已存在时先删除（install.sh 的 rm -rf + cp -R）。 */
  copyDir(src: string, dst: string): Promise<void>;
  /** 读取 UTF-8 文本文件。 */
  readTextFile(path: string): Promise<string>;
  /** 写入 UTF-8 文本文件（自动创建父目录）。 */
  writeTextFile(path: string, contents: string): Promise<void>;
  /**
   * 写入二进制文件（内容以 base64 传入，自动创建父目录）。
   *
   * 工具可以自带 `node_modules`、图片、wasm，这些不是 UTF-8 文本，走
   * `writeTextFile` 会把字节改坏。ZIP 导入解压后逐个落盘用它。
   */
  writeBinaryFile?(path: string, base64: string): Promise<void>;
  /** 读取二进制文件（base64）；超过 `limit` 字节时报错，避免把大文件读进内存。 */
  readBinaryFile?(path: string, limit?: number): Promise<string>;
  /**
   * 递归列举目录内全部文件（相对路径、`/` 分隔）。
   *
   * 与 `listWorkspaceFiles` 的区别：**不跳过** `node_modules`——导出带依赖的
   * 工具时必须把依赖一起打包。
   */
  listToolFiles?(root: string, limit?: number): Promise<readonly string[]>;
  /** Resolve a namespaced user data directory; both arguments are single safe segments. */
  userDataDir(namespace: string, directory: string): Promise<string>;
  /**
   * 当前生效的「工具开发指导」正文：用户在指导窗口改过的副本优先，没有
   * 副本返回随包默认。工具项目的 `AGENTS.md` 与技能目录的 `SKILL.md` 生成
   * 时读它——改文档后 AI 读到的规范要跟着变。浏览器预览模式没有这条通道
   * （可选能力，缺省时前端退回编译进二进制的模板）。
   */
  readGuideDoc?(section?: string): Promise<string>;
  /** 读取用户在指导窗口勾选的「写入 AGENTS.md」模块配置。 */
  readGuideModules?(): Promise<ToolGuideModules>;
  /** 指导窗口保存正文、恢复默认或切换模块开关后触发。 */
  onGuideUpdated?(listener: () => void): () => void;
  /**
   * 卸载清理：删除工具的项目目录与 `aawStore` 数据文件。
   *
   * 传进来的目录不会被无条件删除——宿主先确认其中的 manifest.json 属于该
   * 工具，对不上就跳过并在报告里返回，避免误删用户选过的父目录。
   */
  toolPurge(input: ToolPurgeInput): Promise<ToolPurgeReport>;
  finishToolPurge?(
    toolId: string,
    owner: string,
    commit: boolean,
  ): Promise<void>;
  /**
   * 移动文件或目录（目标必须不存在）。工具项目改名用它——同盘原子移动，
   * 不复制、不删除、不碰工具数据。
   */
  moveToolPath(from: string, to: string): Promise<void>;
  /**
   * 删除一次安装创建的工具版本目录（`<installed>/<账号>/<id>/versions/…`）。
   *
   * 只给"安装失败，把刚写进去的东西清掉"用。宿主侧只接受这个形状的路径，
   * 别处一律拒绝——删目录是不可逆操作，宁可让它窄到只能干一件事。
   */
  dropToolStaging?(path: string): Promise<void>;
  /**
   * 回收一个工具的孤儿版本副本：`installed/<账号>/<id>/versions/` 下既没有
   * 被安装记录（`dir` / `previousDir` / `sourceDir`）引用、也没有窗口或进程
   * 正在用的目录。
   *
   * 判据在宿主：只有它同时看得到安装记录与窗口表，能回答"没有记录指向它，
   * 但用户正开着它"。`owner` 是发起操作的账号；与宿主当前账号不一致时宿主
   * 拒绝执行（换账号那一瞬间不能以新身份去扫别人的目录）。
   */
  pruneToolVersions?(toolId: string, owner?: string): Promise<ToolPruneReport>;
  /**
   * 打开（或唤起）SSO 登录窗口：首次调用创建 **隐藏** 窗口（给持久
   * cookie 的静默探测留窗口期），再次调用即唤起显示。语义见 sso_login.rs。
   */
  ssoClearCookies(loginUrl: string, endpoint: string): Promise<void>;
  listenForW3SignOut?(receive: (subject: string) => void): Promise<() => void>;
  ssoOpenLogin(
    loginUrl: string,
    attemptId: string,
    profileOnly?: boolean,
  ): Promise<void>;
  /**
   * 轮询一次登录状态：读 WebView cookie → 有则以 `Cookie` 头调网关带回
   * 响应原文（非 2xx 也原文返回）；`fetched: null` = cookie 未落地；
   * `windowClosed: true` = 用户关闭了登录窗口。响应格式由 SSO 契约定义。
   */
  ssoPollLogin(endpoint: string, attemptId: string): Promise<SsoLoginPollWire>;
  listenForSsoClose(receive: (attemptId: string) => void): Promise<() => void>;
  /** 关闭 SSO 登录窗口（取消 / 成功 / 失败的统一收尾；无窗口为空操作）。 */
  ssoCloseLogin(attemptId: string): Promise<void>;
}

export type HostCommands = Pick<HostRuntime, "runCommand" | "pathExists">;

/** 找本机程序用：PATH 之外还要看用户目录下的常见安装位置。宿主不提供时只查 PATH。 */
export type HostDiscoveryCommands = HostCommands &
  Partial<Pick<HostRuntime, "homeDir" | "listDirNames">> & {
    readonly agentInstalls?: Pick<AgentInstallHost, "read">;
  };

export interface InstalledAgent {
  readonly path: string;
  readonly version: string;
}

export interface AgentInstallProgress {
  readonly phase: "downloading" | "unpacking" | "verifying";
  readonly downloaded: number;
  readonly total: number | null;
}

/** 代用户从厂商官方地址安装命令行 Agent。仅桌面端提供。 */
export interface AgentInstallHost {
  /** 本应用装好的程序；没装返回 null。 */
  read(agent: string): Promise<InstalledAgent | null>;
  /** 装官方最新版；已是最新时直接返回。取消时以 `cancelled` 拒绝。 */
  start(
    agent: string,
    onProgress: (progress: AgentInstallProgress) => void,
  ): Promise<InstalledAgent>;
  cancel(agent: string): Promise<void>;
  remove(agent: string): Promise<void>;
  /** 在单独的终端窗口里运行厂商的登录流程，窗口关闭后返回。 */
  login(program: string, args: readonly string[]): Promise<void>;
}

export type HostAgentCommands = HostCommands &
  Pick<HostRuntime, "homeDir" | "userDataDir"> &
  Partial<Pick<HostRuntime, "listDirNames">> & {
    readonly agentInstalls?: AgentInstallHost;
  };

export type HostArchiveFiles = Pick<
  HostRuntime,
  | "readTextFile"
  | "userDataDir"
  | "readAgentHistoryEvidence"
  | "deleteAgentSession"
>;

export interface AcpProcessLaunch {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string | null;
  readonly extraEnv: Readonly<Record<string, string>> | null;
  readonly proxyPolicy?: AcpProxyPolicy;
  readonly isolated: boolean;
}

export type AcpProcessEvent = "stdout" | "stderr" | "exit";

/** 宿主 ACP 进程端口，事件订阅必须先于启动。 */
export interface AcpProcessHost {
  spawn(launch: AcpProcessLaunch): Promise<number>;
  subscribe(
    event: AcpProcessEvent,
    receive: (payload: unknown) => void,
  ): Promise<() => void>;
  writeLine(handle: number, line: string): Promise<void>;
  closeInput(handle: number): Promise<void>;
  killTree(handle: number): Promise<{
    readonly code: number | null;
    readonly signal: string | null;
  }>;
  release(handle: number): Promise<void>;
}

export interface HostOptions {
  readonly createLogger?: LoggerFactory;
  readonly acpProcess?: AcpProcessHost;
  readonly createBackend?: () => HostRuntime;
}

export interface WindowHost {
  listenForClose(onClose: () => void): Promise<() => void>;
  hide(): Promise<void>;
  forceClose(): Promise<void>;
}

export interface DesktopWindowHost extends WindowHost {
  readonly chrome?: WindowChromeHost;
  isFocused(): Promise<boolean>;
  showAndFocus(): Promise<void>;
  setCloseToTray?(enabled: boolean): Promise<void>;
  setTaskbarUnread?(count: number): Promise<void>;
  claimScheduledTasks?(): Promise<boolean>;
  listenForScheduledTasksTick?(tick: () => void): Promise<() => void>;
  restorePlacement?(saved: unknown): Promise<void>;
  readPlacement?(): Promise<MainWindowPlacement | undefined>;
  observePlacement?(
    receive: (placement: MainWindowPlacement) => void,
  ): Promise<() => void>;
}

export interface MainWindowPlacement {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly maximized: boolean;
}

export type WindowResizeDirection = Exclude<`${"" | "North" | "South"}${"" | "East" | "West"}`, "">;

export interface WindowChromeHost {
  startResizeDragging?(direction: WindowResizeDirection): Promise<void>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  requestClose(): Promise<void>;
  isMaximized(): Promise<boolean>;
  listenForResize(onResize: () => void): Promise<() => void>;
  isDisplayed?(): Promise<boolean>;
  listenForFocusChange?(onFocusChange: () => void): Promise<() => void>;
}

export interface HostDialogs {
  pickDirectory(this: void, title: string): Promise<string | null>;
  /** 选择若干文件；取消或不可用时返回空数组。 */
  pickFiles(this: void, title: string): Promise<readonly string[]>;
  saveFile(
    this: void,
    options: {
      defaultPath: string;
      filters: { name: string; extensions: string[] }[];
    },
  ): Promise<string | null>;
}

export interface HostShell {
  openExternal(this: void, url: string): Promise<void>;
}

export interface HostExitGate {
  isExiting(this: void): boolean;
  begin(): (() => void) | undefined;
}

export interface HostNotificationAction {
  readonly actionId: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}

export interface HostNotification {
  readonly id: number;
  readonly title: string;
  readonly body: string;
  /** 点击时作为跳转信息原样传回；Windows 上编码进通知链接。 */
  readonly extra: Readonly<Record<string, string>>;
  /** 同一件事用同一标记：新通知替换旧的，处理完可按标记删除（Windows）。 */
  readonly tag?: string;
}

export interface HostNotifications {
  isAvailable(): boolean;
  /** 点击通知时回调，包括从系统通知中心点击（Windows 经 aaw:// 链接转交）。 */
  listen(
    receive: (action: HostNotificationAction) => void,
  ): Promise<() => Promise<void>>;
  ensurePermission(): Promise<boolean>;
  send(notification: HostNotification): Promise<void>;
  /** 删除通知中心里这个标记的通知；不支持的平台什么也不做。 */
  remove(tag: string): Promise<void>;
}

export interface HostStorage {
  configurationKeys?(): readonly string[];
  readonly managed?: HostManagedStorage;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  setConfigurationItem?(key: string, value: string): Promise<void>;
  setConfigurationItems?(
    changes: Readonly<Record<string, string>>,
  ): Promise<void>;
  removeItem?(key: string): void;
}

export interface HostManagedStorage {
  retainedSessions?(
    agent: string,
  ): { agentId: string; project: string; sessionId: string }[];
  finishSessionRecovery?(
    this: void,
    owner: { agentId: string; project: string; sessionId: string },
    action: "restored" | "absent",
  ): Promise<void>;
  available(): boolean;
  request<T>(
    command:
      | "session_data_read"
      | "session_data_write"
      | "session_data_list"
      | "migrate_session_files"
      | "session_recovery_update"
      | "session_data_finish_deletion"
      | "session_runtime_activate"
      | "session_metadata_list"
      | "session_metadata_update"
      | "session_metadata_save_listings"
      | "session_metadata_relocate_project"
      | "session_data_delete"
      | "session_data_remove"
      | "storage_titles_load"
      | "storage_title_write"
      | "storage_thresholds_read"
      | "storage_thresholds_write"
      | "storage_location_read"
      | "storage_location_schedule"
      | "usage_initialize"
      | "usage_record"
      | "usage_query"
      | "usage_storage_bytes"
      | "usage_model_names"
      | "usage_context_read"
      | "usage_context_write"
      | "usage_context_delete"
      | "wrapped_read_report"
      | "wrapped_save_png",
    args?: Record<string, unknown>,
  ): Promise<T>;
  load(): Promise<void>;
  flush(): Promise<void>;
  migrated(key: string): boolean;
  isManagedKey(key: string): boolean;
  conversationKeys(): string[];
  adoptConversationDraft?(values: Readonly<Record<string, string | null>>): void;
  configurationBytes(): number | undefined;
  configurationError(): string;
  conversationError(): string;
  flushConfiguration?(): Promise<void>;
}

export type ExitDiagnostics = (entry?: LogEntry) => Promise<void>;

export type DiagnosticsCommand =
  | "storage_update_usage"
  | "update_cache_list"
  | "update_cache_remove"
  | "diagnostics_open"
  | "diagnostics_status"
  | "diagnostics_set_debug"
  | "diagnostics_snapshot"
  | "diagnostics_storage_list"
  | "diagnostics_storage_remove"
  | "browser_restore_list"
  | "browser_restore_remove"
  | "diagnostics_probe_request"
  | "diagnostics_probe_take"
  | "diagnostics_resources"
  | "diagnostics_resource_turn"
  | "diagnostics_anomalies"
  | "diagnostics_anomaly_ignore"
  | "diagnostics_kill_descendant"
  | "diagnostics_append"
  | "diagnostics_acp_append"
  | "diagnostics_acp_append_batch"
  | "diagnostics_flush"
  | "diagnostics_query"
  | "diagnostics_raw"
  | "diagnostics_export";

export interface DiagnosticsHost {
  isNative(): boolean;
  request<T>(
    command: DiagnosticsCommand,
    args?: Record<string, unknown>,
  ): Promise<T>;
  listenAnomalies?(listener: (payload: unknown) => void): () => void;
  flush(finalEntry?: LogEntry): Promise<void>;
}

export type AccountHost = Pick<
  HostRuntime,
  | "ssoOpenLogin"
  | "ssoPollLogin"
  | "listenForSsoClose"
  | "ssoCloseLogin"
  | "ssoClearCookies"
  | "listenForW3SignOut"
>;

import type { NativeSkillLibrary } from "./filesystem/skillLibrary.ts";
export type {
  NativeSkillLibrary,
  SkillRemovalAction,
  SkillRemovalResult,
  SkillProvider,
  SkillCatalog,
  SkillQuery,
  SkillAction,
  NativeSkill,
  SkillFileRequest,
  SkillFileResponse,
} from "./filesystem/skillLibrary.ts";
export type SkillFiles = Pick<
  HostRuntime,
  | "userDataDir"
  | "listDirNames"
  | "pathExists"
  | "copyDir"
  | "writeTextFile"
  | "toolPurge"
  | "finishToolPurge"
  | "moveToolPath"
  // 安装失败清理：只删工具库 versions/ 下的副本目录
  | "dropToolStaging"
  // 孤儿版本副本回收：判断在宿主（安装记录 + 窗口表），前端只发起
  | "pruneToolVersions"
  // 工具带依赖之后要落二进制（node_modules / 图片 / wasm）并整树导出
  | "writeBinaryFile"
  | "readBinaryFile"
  | "listToolFiles"
  // 开发指导正文与模块开关：用户改过的规范要贯通到 AGENTS.md 与技能目录
  | "readGuideDoc"
  | "readGuideModules"
  | "onGuideUpdated"
> & { readonly library?: NativeSkillLibrary };

export interface ToolGuideModules {
  readonly "ui-craft": boolean;
  readonly testing: boolean;
  readonly perf: boolean;
}

export interface WorkflowEngineHost {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(
    event: string,
    handler: (event: { payload: T }) => void,
  ): Promise<() => void>;
}

/** 可视化演示 MCP 端点（visual_guide.rs）：只返回 ```visual 写法，随会话下发给 Agent。 */
export interface VisualGuideEndpoint {
  readonly name: string;
  readonly url: string;
  readonly token: string;
}

export interface VisualGuideHost {
  /** 首次调用时启动本机端点，之后返回同一个。 */
  endpoint(): Promise<VisualGuideEndpoint>;
}

/** 一个 MCP 工具的定义，和 tools/list 返回的一样。 */
export interface AgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** MCP 约定的提示，如 readOnlyHint：有的 Agent 据此决定要不要问人。 */
  readonly annotations?: Readonly<Record<string, unknown>>;
}

/** 给一个会话的一组工具；定义由提供它的插件写，本机端点原样转给 Agent。 */
export interface AgentToolSet {
  /** MCP 服务名。 */
  readonly name: string;
  readonly instructions: string;
  readonly tools: readonly AgentToolDefinition[];
}

/** 会话里的一次工具调用（agent_tools.rs 转来，由提供工具的插件执行）。 */
export interface AgentToolCall {
  readonly callId: string;
  /** 发起调用的会话令牌（bind 时领取）；不认识的令牌属于别的插件，不要回复。 */
  readonly token: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface SessionRecordTurn {
  readonly turn: number;
  readonly createdAt?: string;
  readonly user: string;
  /** 开始这一轮的是程序的提示，不是用户说的。 */
  readonly isNotice?: boolean;
  readonly assistant: string;
  readonly editedFiles?: readonly string[];
  readonly failedTools: number;
  readonly toolCount: number;
  readonly tools?: readonly {
    readonly title: string;
    readonly status?: string;
    readonly files?: readonly string[];
  }[];
}

/** 一段时间，含起点、不含终点；ISO 格式的 UTC。 */
export interface SessionTimeRange {
  readonly from?: string;
  readonly to?: string;
}

/** 读本机会话记录（session_inspect.rs），不启动 Agent。范围都不给时取第 1 轮和最近几轮。 */
export interface SessionReadRequest extends SessionTimeRange {
  readonly scopes: readonly string[];
  readonly fromTurn?: number;
  readonly toTurn?: number;
  readonly query?: string;
  readonly recentTurns?: number;
  readonly includeTools?: boolean;
  readonly maxChars?: number;
}

export interface SessionReading {
  readonly scope: string;
  /** 本机有没有它的对话记录。 */
  readonly found: boolean;
  readonly totalTurns: number;
  /** 符合范围的轮数；比 turns 多时是篇幅不够没放下。 */
  readonly matchedTurns: number;
  readonly turns: readonly SessionRecordTurn[];
}

/** 在本机会话记录里找会话（session_search.rs），不启动 Agent。 */
export interface SessionSearchRequest extends SessionTimeRange {
  /** 空格分开的关键词；留空时按最近活动列出。 */
  readonly query?: string;
  /** 同一件事的其他说法：每种单独找，结果合在一起。 */
  readonly queries?: readonly string[];
  /** 归一后的项目路径；不给时找全部。 */
  readonly projects?: readonly string[];
  /** 归一后的项目路径：这些项目的会话不看。 */
  readonly excludedProjects?: readonly string[];
  readonly sessionIds?: readonly string[];
  readonly excluded?: readonly string[];
  readonly offset?: number;
  readonly limit?: number;
}

export interface SessionSearchResult {
  readonly total: number;
  readonly hits: readonly SessionSearchHit[];
  /** 外部历史太多，这次没有看全，可能漏掉会话。 */
  readonly isIncomplete?: boolean;
}

export interface SessionSearchHit {
  readonly agentId: string;
  readonly project: string;
  readonly sessionId: string;
  readonly title: string;
  readonly isArchived: boolean;
  readonly updatedAt: string | null;
  readonly cwd: string | null;
  readonly totalTurns: number;
  /** Supervisor 自己的对话。 */
  readonly isSupervisor?: boolean;
  /** 外部历史记录里解析出的上下文占用百分比（SQLite 无记录时回退使用）。 */
  readonly contextPercent?: number;
  /** 只在外部历史里、AAW 没登记的会话才有：来源给人看的名字（AAW 里可能没有对应的 Agent）。 */
  readonly sourceName?: string;
  readonly snippet: string | null;
  readonly turn: number | null;
  /** 对上了哪些词。 */
  readonly matched?: readonly string[];
  /** 给了时间段时只算那段时间的。 */
  readonly editedFiles: readonly string[];
  /** 给了时间段时，那段时间里做了什么；turns 为 0 时只知道更新过。 */
  readonly span?: {
    readonly turns: number;
    readonly firstTurn: number;
    readonly lastTurn: number;
    readonly asks: readonly string[];
  };
}

/** 会话里的一次命令或改动，取自本机记录（session_evidence.rs）。 */
export interface SessionToolCall {
  readonly turn: number;
  readonly at?: string;
  readonly title: string;
  readonly kind: string;
  readonly status?: string;
  readonly command?: string;
  readonly output: string;
  readonly exitCode?: number;
  readonly files: readonly string[];
}

export interface SessionToolCallsRequest {
  readonly scope: string;
  readonly from?: string;
  readonly fromTurn?: number;
  /** 只要执行命令和改文件的。 */
  readonly onlyActions?: boolean;
  readonly query?: string;
  readonly limit?: number;
  readonly maxOutput?: number;
}

/** 一句话在会话记录里的出处。 */
export interface SessionQuote {
  readonly scope: string;
  readonly turn: number;
  /** plugin：应用替用户发的话，不算用户说的。 */
  readonly source: "user" | "assistant" | "tool" | "plugin";
  readonly title?: string;
  readonly status?: string;
  readonly exitCode?: number;
  readonly at?: string;
}

/** 本机会话记录（session_inspect / session_search / session_evidence），不启动 Agent。 */
export interface SessionRecordsHost {
  read(request: SessionReadRequest): Promise<readonly SessionReading[]>;
  search(request: SessionSearchRequest): Promise<SessionSearchResult>;
  toolCalls(request: SessionToolCallsRequest): Promise<{
    readonly found: boolean;
    readonly total: number;
    readonly calls: readonly SessionToolCall[];
  }>;
  findQuote(request: {
    readonly scopes: readonly string[];
    readonly quote: string;
  }): Promise<readonly SessionQuote[]>;
  /** 建好查找用的索引；已经有的只补有变化的。 */
  buildIndex(): Promise<void>;
}

/** 给会话附加应用工具的本机端点（agent_tools.rs）：只做传输，工具在前端执行。 */
export interface AgentToolsHost {
  /** 为一个会话领取令牌（首次调用时启动端点）。 */
  bind(set: AgentToolSet): Promise<VisualGuideEndpoint>;
  unbind(token: string): Promise<void>;
  /** 所有插件的调用都会收到，按令牌认自己的。 */
  listen(receive: (call: AgentToolCall) => void): Promise<() => void>;
  /** 某个令牌的工具清单被 Agent 读过了（所有插件的都会收到）。 */
  onListed(receive: (token: string) => void): Promise<() => void>;
  reply(callId: string, text: string, isError: boolean): Promise<void>;
}

/** Supervisor 数据库里的一条（supervisor_store.rs）：data 是内容，其余字段用来查。 */
export interface SupervisorDoc {
  readonly id: string;
  readonly owner?: string;
  readonly state?: string;
  readonly at: number;
  readonly data: unknown;
}

export interface SupervisorDocQuery {
  readonly kind: string;
  readonly id?: string;
  readonly owner?: string;
  readonly state?: string;
  readonly from?: number;
  readonly to?: number;
  readonly limit?: number;
}

export interface SupervisorDocsHost {
  /** 新的在前。 */
  list(query: SupervisorDocQuery): Promise<{
    readonly docs: readonly SupervisorDoc[];
    readonly total: number;
  }>;
  /** 几条一起写入，要么都成功，要么都不改。 */
  put(kind: string, docs: readonly SupervisorDoc[]): Promise<void>;
  /** 按 id 或截止时间删除。 */
  delete(query: SupervisorDocQuery): Promise<void>;
}

/** Supervisor 的文件（supervisor_ledger.rs）：账本只能追加和读取；另有它自己的工作目录。 */
export interface SupervisorLedgerHost {
  /** Supervisor 自己的工作目录（不存在时建好）；给出对话名时是那个对话的目录。 */
  home(thread?: string): Promise<string>;
  append(line: string): Promise<void>;
  /** 最后 limit 行，旧的在前。 */
  read(limit: number): Promise<{
    readonly lines: readonly string[];
    readonly hasMore: boolean;
  }>;
}

/** 运维/远程项目 sidecar（ops_service_* / aaw://ops-service*）的受限 IPC 面。 */
export interface OpsSidecarHost {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(
    event: string,
    handler: (event: { payload: T }) => void,
  ): Promise<() => void>;
}

export interface CodeAgentCreditRow {
  readonly kind: "CPM" | "CPD_Peak" | "CPD_Valley";
  readonly used: number;
  readonly total: number;
  readonly resetAt: string | null;
  readonly message: string | null;
}

export type CodeAgentCreditResult =
  | {
      readonly status: "ready" | "stale";
      readonly snapshot: {
        readonly rows: readonly CodeAgentCreditRow[];
        readonly fetchedAt: number;
      };
    }
  | { readonly status: "signInRequired" | "unavailable" | "unsupported" };

export interface CodeAgentTokenRow extends Omit<CodeAgentCreditRow, "kind"> {
  readonly kind: "TPM" | "TPH" | "TPD";
}

export type CodeAgentTokenResult =
  | {
      readonly status: "ready" | "stale";
      readonly snapshot: {
        readonly models: readonly {
          readonly value: string;
          readonly label: string;
        }[];
        readonly modelId: string | null;
        readonly rows: readonly CodeAgentTokenRow[];
        readonly fetchedAt: number;
      };
    }
  | {
      readonly status: "signInRequired" | "unavailable" | "unsupported";
      readonly models?: readonly {
        readonly value: string;
        readonly label: string;
      }[];
    };

export type {
  CodehubAuthStatus,
  CodehubInstallProgress,
  CodehubInstallResult,
  CodehubRunResult,
  CodehubHost,
} from "./adapters/codehub.ts";
export type { CandidatePage } from "./filesystem/codeNavigation.ts";
