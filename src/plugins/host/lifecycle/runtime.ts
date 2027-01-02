import { createCodehubHost } from "../adapters/codehub.ts";
import type {
  CodeAgentCreditResult,
  CodeAgentTokenResult,
  ExitDiagnostics,
  HostOptions,
  RemoteDocumentFileProvider,
  RemoteGitProvider,
  RemoteTerminalResolver,
} from "../types.ts";
import type { HostService } from "../service.ts";
import { createTauriAcpProcessHost } from "../process/acpProcess.ts";
import { createAccountHost } from "../adapters/account.ts";
import { createCodeAgentSdkHost } from "../adapters/codeagentSdk.ts";
import { createDeskPilotHost } from "../adapters/deskpilot.ts";
import { createMcpHost } from "../adapters/mcp.ts";
import { createTraceHost } from "../adapters/trace.ts";
import { createTaskTriggersHost } from "../adapters/taskTriggers.ts";
import { createOptimizationHost } from "../adapters/optimization.ts";
import { flushNativeConfiguration, webviewStorage } from "../storage/storage.ts";
import { diagnosticsHost } from "../adapters/diagnostics.ts";
import { createHostRuntime, isTauriEnv } from "../adapters/host.ts";
import { createBridgeAcpClient } from "../dev/bridgeClient.ts";
import { windowChromeHost, windowHost } from "../window/window.ts";
import { openExternal } from "../window/shell.ts";
import { dialogHost } from "../window/dialogs.ts";
import { notificationHost } from "../window/notifications.ts";
import { createDocumentFileHost } from "../filesystem/documentFiles.ts";
import { createGitHost } from "../filesystem/git.ts";
import { createHostExitGate } from "./exitGate.ts";
import { createTerminalHost } from "../process/terminal.ts";
import { createHostProcessRunner } from "../process/processRunner.ts";
import { createUpdatesHost } from "../adapters/updates.ts";
import { createAgentInstallHost } from "../adapters/agentInstall.ts";
import { createWorkflowEngineHost } from "../adapters/workflowEngine.ts";
import { createOpsSidecarHost } from "../adapters/opsSidecar.ts";
import { createInvoke, type NativeInvoke } from "../adapters/invoke.ts";
import { createBrowserHost } from "../browser/tauri.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
import { NativePanelService } from "../filesystem/panelService.ts";
import { createMarketplaceHost } from "../adapters/marketplace.ts";
import { HostResources, trackProcesses } from "./effects.ts";
import { isRemoteProjectPath } from "../../../shared/panelPaths.ts";
import type { PtySpawnWire } from "../types.ts";

export class DesktopHost implements HostService {
  readonly marketplace: HostService["marketplace"];
  private readonly resources = new HostResources();
  private readonly invoke: NativeInvoke;
  private bridge?: ReturnType<typeof createBridgeAcpClient>;
  readonly storage = webviewStorage;
  readonly mcp: HostService["mcp"];
  readonly optimization: HostService["optimization"];
  readonly trace: HostService["trace"];
  readonly deskpilot: HostService["deskpilot"];
  readonly turnChanges: HostService["turnChanges"];
  readonly visualGuide: HostService["visualGuide"];
  readonly agentTools: HostService["agentTools"];
  readonly sessionRecords: HostService["sessionRecords"];
  readonly supervisorDocs: HostService["supervisorDocs"];
  readonly taskTriggers: HostService["taskTriggers"];
  readonly supervisorLedger: HostService["supervisorLedger"];
  readonly toolAgent: HostService["toolAgent"] = isTauriEnv()
    ? {
        listenRequest: (receive) =>
          this.resources.listen(async () => {
            const { listen } = await import("@tauri-apps/api/event");
            return listen<Parameters<typeof receive>[0]>(
              "aaw://tool-agent-request",
              ({ payload }) => receive(payload),
            );
          }),
        listenDetach: (receive) =>
          this.resources.listen(async () => {
            const { listen } = await import("@tauri-apps/api/event");
            return listen<string>("aaw://tool-agent-detach", ({ payload }) =>
              receive(payload),
            );
          }),
        reply: async (requestId, value, error) => {
          if (!this.resources.isActive()) return false;
          return this.invoke<boolean>("tools_agent_reply", {
            requestId,
            value,
            error,
          });
        },
      }
    : undefined;
  readonly presentation: HostService["presentation"] = isTauriEnv() ? {
    open: (path, createDraft) => this.resources.run(async () => {
      if (!isRemoteProjectPath(path)) return this.invoke("presentation_open", { path, createDraft });
      const source = await this.remoteDocumentFiles?.resolveBinarySource?.(path);
      if (!source) throw new Error("远程项目文件服务尚未就绪");
      return this.invoke("presentation_open_remote", source);
    }),
    release: (lease) => this.invoke("presentation_release", { lease }),
    readClipboardText: () => this.invoke("plugin:clipboard-manager|read_text"),
    chooseCopyPath: (defaultPath) =>
      this.dialogs.saveFile({ defaultPath, filters: [{ name: "PowerPoint 演示文稿", extensions: ["pptx"] }] }),
  } : undefined;
  readonly diagnostics = diagnosticsHost;
  readonly writeToolArchive: HostService["writeToolArchive"] = (path, bytes) => this.resources.run(async () => {
    // 工具打包和原生命令按同一归档限额校验。
    let binary = "";
    for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
    await this.invoke("tools_write_archive", { path, contents: btoa(binary) });
  });
  readonly listenLauncher: HostService["listenLauncher"] = (open) => this.resources.listen(async () => {
    if (!isTauriEnv()) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<{ target: string }>("aaw://launcher-open", (event) => { void (async () => {
      try { if (!this.resources.isActive()) throw new Error("主窗口正在关闭。"); await open(event.payload.target); }
      catch (cause) {
        // 启动器此时已经藏起自己、把焦点交回主窗，所以原因要在主窗里说。
        // 走系统通知而不是弹窗：这条路径上没有现成的模态容器，而"按了快捷键、
        // 选了一项、结果什么也没发生"正是这个功能最容易被骂的地方。
        const detail = cause instanceof Error ? cause.message : String(cause);
        if (this.notifications.isAvailable())
          void this.notifications.send({ id: Date.now(), title: "这个功能没能打开", body: detail, extra: {} }).catch(() => {});
        else console.warn("launcher-open", detail);
      }
    })(); });
  });
  readonly openTool: HostService["openTool"] = (toolId, dir) =>
    this.resources.run(async () => {
      if (!isTauriEnv()) throw new Error("请在 AAW 桌面版中打开工具。");
      // 工具设置存在偏好文件里，工具窗口会把它读出来当初始值。不先落盘的话，
      // 刚在工具中心改过的设置要等下一次刷写才生效，用户看着像"没保存"。
      await flushNativeConfiguration();
      // 不给 id 就是"打开工具列表"——那是启动器的职责，不是某个工具的窗口。
      await (toolId
        ? this.invoke("tools_open", { toolId, ...(dir ? { dir } : {}) })
        : this.invoke("launcher_show"));
    });
  readonly toolPanels: NonNullable<HostService["toolPanels"]> = {
    isSupported: () => isTauriEnv() && navigator.userAgent.includes("Windows"),
    attach: (toolId, dir, viewKey) => this.resources.run(async () => {
      await flushNativeConfiguration();
      await this.invoke("tools_open", { toolId, ...(dir ? { dir } : {}), viewKey });
    }),
    layout: (toolId, viewKey, bounds) => this.resources.run(() =>
      this.invoke<boolean>("tools_panel_layout", { toolId, viewKey, bounds })),
    close: (toolId, viewKey) => this.resources.run(() =>
      this.invoke("tools_panel_close", { toolId, viewKey })),
    onWindowOpened: (open) => this.resources.listen(async () => {
      const { listen } = await import("@tauri-apps/api/event");
      return listen<string>("aaw://tool-window-opened", ({ payload }) => open(payload));
    }),
    onTabRequested: (open) => this.resources.listen(async () => {
      const { listen } = await import("@tauri-apps/api/event");
      return listen<{ toolId: string; viewKey: string }>("aaw://tool-tab-requested", ({ payload }) => open(payload));
    }),
  };
  readonly stopTool: HostService["stopTool"] = (toolId) =>
    this.resources.run(async () => {
      if (!isTauriEnv()) throw new Error("请在 AAW 桌面版中停止后台工具。");
      await this.invoke("launcher_stop", { toolId });
    });
  readonly closeTool = (toolId: string): Promise<void> =>
    this.resources.run(async () => {
      if (isTauriEnv()) await this.invoke("tools_close", { toolId });
    });
  readonly openToolsGuide: HostService["openToolsGuide"] = () =>
    this.resources.run(async () => {
      if (!isTauriEnv()) throw new Error("请在 AAW 桌面版中打开工具开发指导。");
      await this.invoke("tools_guide_open");
    });
  readonly exitGate = createHostExitGate();
  private exitDiagnostics?: ExitDiagnostics;
  readonly readCodeAgentCredit = (): Promise<CodeAgentCreditResult> =>
    isTauriEnv()
      ? this.resources.run(() => this.invoke("codeagent_credit_quota"))
      : Promise.resolve({ status: "unsupported" });
  readonly readCodeAgentTokenQuota = (
    modelId?: string,
  ): Promise<CodeAgentTokenResult> =>
    isTauriEnv()
      ? this.resources.run(() =>
          this.invoke("codeagent_token_quota", { modelId }),
        )
      : Promise.resolve({ status: "unsupported" });
  private readonly flushForExit: ExitDiagnostics = (entry) =>
    this.exitDiagnostics?.(entry) ?? this.diagnostics.flush(entry);

  registerExitDiagnostics(flush: ExitDiagnostics): () => void {
    if (!this.resources.isActive()) throw new Error("宿主实例正在卸载");
    if (this.exitDiagnostics)
      throw new Error("Exit diagnostics is already registered");
    this.exitDiagnostics = flush;
    return () => {
      if (this.exitDiagnostics === flush) this.exitDiagnostics = undefined;
    };
  }
  readonly commands: HostService["commands"];
  readonly archives: HostService["archives"];
  readonly window: HostService["window"] = {
    ...windowHost,
    chrome: isTauriEnv()
      ? {
          ...windowChromeHost,
          listenForResize: (receive) =>
            this.resources.listen(() =>
              windowChromeHost.listenForResize(() => {
                if (this.resources.isActive()) receive();
              }),
            ),
          listenForFocusChange: (receive) =>
            this.resources.listen(() =>
              windowChromeHost.listenForFocusChange(() => {
                if (this.resources.isActive()) receive();
              }),
            ),
        }
      : undefined,
    forceClose: () =>
      this.invoke("force_close", undefined, undefined, this.flushForExit),
    listenForClose: (receive) =>
      this.resources.listen(() => windowHost.listenForClose(receive)),
  };
  readonly dialogs: HostService["dialogs"] = {
    pickDirectory: async (title) => {
      if (!this.resources.isActive()) return null;
      const path = await dialogHost.pickDirectory(title);
      return this.resources.isActive() ? path : null;
    },
    pickFiles: async (title) => {
      if (!this.resources.isActive()) return [];
      const paths = await dialogHost.pickFiles(title);
      return this.resources.isActive() ? paths : [];
    },
    saveFile: async (options) => {
      if (!this.resources.isActive()) return null;
      const path = await dialogHost.saveFile(options);
      return this.resources.isActive() ? path : null;
    },
  };
  readonly shell: HostService["shell"] = {
    openExternal: (url) =>
      this.resources.isActive()
        ? openExternal(url)
        : Promise.reject(new Error("宿主实例正在卸载")),
  };
  readonly notifications: HostService["notifications"] = {
    isAvailable: () =>
      this.resources.isActive() && notificationHost.isAvailable(),
    listen: (receive) =>
      this.resources.acquire(async () => {
        let active = true;
        const unregister = await notificationHost.listen((action) => {
          if (active && this.resources.isActive()) receive(action);
        });
        const release = this.resources.own(() => {
          active = false;
          return unregister();
        });
        return () => release();
      }),
    ensurePermission: () =>
      this.resources.isActive()
        ? notificationHost.ensurePermission()
        : Promise.resolve(false),
    send: (notification) =>
      this.resources.isActive()
        ? notificationHost.send(notification)
        : Promise.resolve(),
    remove: (tag) =>
      this.resources.isActive()
        ? notificationHost.remove(tag)
        : Promise.resolve(),
  };
  readonly files: HostService["files"];
  private remoteDocumentFiles?: RemoteDocumentFileProvider;
  registerRemoteDocumentFiles(
    provider: RemoteDocumentFileProvider,
  ): () => void {
    this.remoteDocumentFiles = provider;
    return () => {
      if (this.remoteDocumentFiles === provider) {
        this.remoteDocumentFiles = undefined;
      }
    };
  }
  readonly git: HostService["git"];
  readonly codehub: HostService["codehub"];
  private remoteGit?: RemoteGitProvider;
  registerRemoteGit(provider: RemoteGitProvider): () => void {
    this.remoteGit = provider;
    return () => {
      if (this.remoteGit === provider) {
        this.remoteGit = undefined;
      }
    };
  }
  readonly terminal: HostService["terminal"];
  private remoteTerminalResolver?: RemoteTerminalResolver;
  registerRemoteTerminalResolver(resolver: RemoteTerminalResolver): () => void {
    this.remoteTerminalResolver = resolver;
    return () => {
      if (this.remoteTerminalResolver === resolver) {
        this.remoteTerminalResolver = undefined;
      }
    };
  }
  readonly process: HostService["process"];
  readonly skills: HostService["skills"];
  readonly account: HostService["account"];
  readonly updates: HostService["updates"];
  readonly workflowEngine: HostService["workflowEngine"] =
    createWorkflowEngineHost();
  readonly opsSidecar: HostService["opsSidecar"] = createOpsSidecarHost();
  readonly acpProcess: HostService["acpProcess"];
  readonly codeagentSdk: HostService["codeagentSdk"];
  readonly browser: HostService["browser"];

  isNative(): boolean {
    return isTauriEnv();
  }

  readonly openDevelopmentAcpTransport: HostService["openDevelopmentAcpTransport"] =
    (options) => {
      if (!import.meta.env.DEV || import.meta.env.VITEST)
        return Promise.resolve(null);
      return this.resources.acquire(async () => {
        this.bridge ??= createBridgeAcpClient(() => this.resources.isActive());
        const transport = await this.bridge.open(options, () => {
          void release(() => {}).catch(() => {});
        });
        const release = this.resources.own(async () => {
          if (!transport.isClosed) await transport.kill();
          transport.dispose();
        });
        return transport;
      });
    };

  constructor(options: HostOptions = {}) {
    this.marketplace = isTauriEnv()
      ? createMarketplaceHost((command, args) => this.invoke(command, args))
      : undefined;
    this.invoke = createInvoke((options.createLogger ?? createLogger)("host"));
    this.codeagentSdk = isTauriEnv()
      ? createCodeAgentSdkHost(this.invoke, this.resources)
      : undefined;
    this.codehub = isTauriEnv()
      ? createCodehubHost(this.invoke, this.resources)
      : undefined;
    this.optimization = isTauriEnv() ? createOptimizationHost((command, args) => this.resources.run(() => this.invoke(command, args))) : undefined;
    this.trace = isTauriEnv()
      ? createTraceHost((command,args) => this.resources.run(() => this.invoke(command,args)))
      : undefined;
    this.turnChanges = isTauriEnv()
      ? {
          request: (request) =>
            this.resources.run(() => this.invoke("turn_changes", { request })),
        }
      : undefined;
    this.visualGuide = isTauriEnv()
      ? {
          endpoint: () =>
            this.resources.run(() => this.invoke("visual_guide_endpoint")),
        }
      : undefined;
    this.agentTools = isTauriEnv()
      ? {
          bind: (set) =>
            this.resources.run(() => this.invoke("agent_tools_bind", { set })),
          unbind: (token) =>
            this.resources.run(() =>
              this.invoke("agent_tools_unbind", { token }),
            ),
          reply: (callId, text, isError) =>
            this.resources.run(() =>
              this.invoke("agent_tools_reply", { callId, text, isError }),
            ),
          listen: (receive) =>
            this.resources.listen(async () => {
              const { listen } = await import("@tauri-apps/api/event");
              return listen<Parameters<typeof receive>[0]>(
                "aaw://agent-tool-call",
                ({ payload }) => receive(payload),
              );
            }),
          onListed: (receive) =>
            this.resources.listen(async () => {
              const { listen } = await import("@tauri-apps/api/event");
              return listen<string>("aaw://agent-tools-listed", ({ payload }) =>
                receive(payload),
              );
            }),
        }
      : undefined;
    this.sessionRecords = isTauriEnv()
      ? {
          read: (request) =>
            this.resources.run(() =>
              this.invoke("session_record_read", { request }),
            ),
          search: (request) =>
            this.resources.run(() =>
              this.invoke("session_search", { request }),
            ),
          toolCalls: (request) =>
            this.resources.run(() =>
              this.invoke("session_tool_calls", { request }),
            ),
          findQuote: (request) =>
            this.resources.run(() =>
              this.invoke("session_quote_find", { ...request }),
            ),
          buildIndex: () =>
            this.resources.run(() => this.invoke("session_index_build")),
        }
      : undefined;
    this.supervisorDocs = isTauriEnv()
      ? {
          list: (query) =>
            this.resources.run(() =>
              this.invoke("supervisor_docs_list", { query }),
            ),
          put: (kind, docs) =>
            this.resources.run(() =>
              this.invoke("supervisor_docs_put", { kind, docs }),
            ),
          delete: (query) =>
            this.resources.run(() =>
              this.invoke("supervisor_docs_delete", { query }),
            ),
        }
      : undefined;
    this.taskTriggers = isTauriEnv()
      ? createTaskTriggersHost(
          (command, args) =>
            this.resources.run(() => this.invoke(command, args)),
          (start) => this.resources.listen(start),
        )
      : undefined;
    this.supervisorLedger = isTauriEnv()
      ? {
          home: (thread) =>
            this.resources.run(() =>
              this.invoke("supervisor_home", thread ? { thread } : undefined),
            ),
          append: (line) =>
            this.resources.run(() =>
              this.invoke("supervisor_ledger_append", { line }),
            ),
          read: (limit) =>
            this.resources.run(() =>
              this.invoke("supervisor_ledger_read", { limit }),
            ),
        }
      : undefined;
    this.mcp = isTauriEnv()
      ? createMcpHost((command, args) =>
          this.resources.run(() => this.invoke(command, args)),
        )
      : undefined;
    const tauriInternals = (
      globalThis as {
        __TAURI_INTERNALS__?: { transformCallback?: unknown };
      }
    ).__TAURI_INTERNALS__;
    this.deskpilot =
      isTauriEnv() && typeof tauriInternals?.transformCallback === "function"
        ? createDeskPilotHost((command, args) =>
            this.resources.run(() => this.invoke(command, args)),
          )
        : undefined;
    this.browser = createBrowserHost(this.invoke);
    const backend = options.createBackend?.() ?? createHostRuntime(this.invoke);
    const runner = createHostProcessRunner(this.invoke);
    const updates = createUpdatesHost(this.invoke);
    this.updates = {
      ...updates,
      install: () =>
        this.invoke("update_install", undefined, undefined, this.flushForExit),
      listen: (receive) => this.resources.listen(() => updates.listen(receive)),
    };
    const pathExists = (path: string) =>
      this.resources.run(() => backend.pathExists(path));
    const userDataDir = (namespace: string, directory: string) =>
      this.resources.run(() => backend.userDataDir(namespace, directory));
    const homeDir = backend.homeDir?.bind(backend);
    this.commands = {
      pathExists,
      userDataDir,
      homeDir: homeDir && (() => this.resources.run(homeDir)),
      listDirNames: (path) =>
        this.resources.run(() => backend.listDirNames(path)),
      runCommand: (program, args) =>
        this.resources.run(() => backend.runCommand(program, args)),
      ...(isTauriEnv() && {
        agentInstalls: createAgentInstallHost((command, args) =>
          this.resources.run(() => this.invoke(command, args)),
        ),
      }),
    };
    this.archives = {
      deleteAgentSession:
        backend.deleteAgentSession &&
        ((agentId, sessionId, cwd) =>
          this.resources.run(() =>
            backend.deleteAgentSession!(agentId, sessionId, cwd),
          )),
      readAgentHistoryEvidence:
        backend.readAgentHistoryEvidence &&
        ((agentId, sessionId, cwd) =>
          this.resources.run(() =>
            backend.readAgentHistoryEvidence!(agentId, sessionId, cwd),
          )),
      userDataDir,
      readTextFile: (path) =>
        this.resources.run(() => backend.readTextFile(path)),
    };
    this.skills = {
      library: isTauriEnv()
        ? {
            candidates: (from) =>
              this.resources.run(() =>
                this.invoke("skill_library_candidates", { from }),
              ),
            list: (query) =>
              this.resources.run(() =>
                this.invoke("skill_library_list", { query }),
              ),
            change: (query, action) =>
              this.resources.run(() =>
                this.invoke("skill_library_change", { query, action }),
              ),
            toggle: (query, action) =>
              this.resources.run(() =>
                this.invoke("skill_library_toggle", { query, action }),
              ),
            remove: (query, action) =>
              this.resources.run(() =>
                this.invoke("skill_library_remove", { query, action }),
              ),
            cleanupCodeAgent: (identity, version) =>
              this.resources.run(() =>
                this.invoke("skill_library_cleanup_codeagent", { identity, version }),
              ),
            files: (query, { source, path, realPath, disabledId }, request) =>
              this.resources.run(() =>
                this.invoke("skill_library_files", {
                  query,
                  skill: { source, path, realPath, disabledId },
                  request,
                }),
              ),
          }
        : undefined,
      pathExists,
      userDataDir,
      listDirNames: (path) =>
        this.resources.run(() => backend.listDirNames(path)),
      copyDir: (from, to) =>
        this.resources.run(() => backend.copyDir(from, to)),
      writeTextFile: (path, text) =>
        this.resources.run(() => backend.writeTextFile(path, text)),
      toolPurge: (input) => this.resources.run(() => backend.toolPurge(input)),
      ...(backend.finishToolPurge ? {
        finishToolPurge: (toolId: string, owner: string, commit: boolean) =>
          this.resources.run(() => backend.finishToolPurge!(toolId, owner, commit)),
      } : {}),
      moveToolPath: (from, to) =>
        this.resources.run(() => backend.moveToolPath(from, to)),
      // 二进制与整树列举：带 node_modules / 图片 / wasm 的工具要按字节落盘，
      // 导出要按字节读回。这几个口以前只接在 backend 上、门面没转发，前端
      // 永远看不到它们——带附件的 ZIP 装到一半就报"不支持写入二进制文件"。
      ...(backend.writeBinaryFile
        ? {
            writeBinaryFile: (path: string, base64: string) =>
              this.resources.run(() => backend.writeBinaryFile!(path, base64)),
          }
        : {}),
      ...(backend.readBinaryFile
        ? {
            readBinaryFile: (path: string, limit?: number) =>
              this.resources.run(() => backend.readBinaryFile!(path, limit)),
          }
        : {}),
      ...(backend.listToolFiles
        ? {
            listToolFiles: (root: string, limit?: number) =>
              this.resources.run(() => backend.listToolFiles!(root, limit)),
          }
        : {}),
      // 开发指导正文：用户改过的规范要贯通到 AGENTS.md 与技能目录。
      ...(backend.readGuideDoc
        ? { readGuideDoc: () => this.resources.run(() => backend.readGuideDoc!()) }
        : {}),
      ...(backend.dropToolStaging
        ? {
            dropToolStaging: (path: string) =>
              this.resources.run(() => backend.dropToolStaging!(path)),
          }
        : {}),
      // 孤儿版本回收：判据在宿主侧（安装记录 + 窗口表），门面只负责转发。
      ...(backend.pruneToolVersions
        ? {
            pruneToolVersions: (toolId: string, owner?: string) =>
              this.resources.run(() => backend.pruneToolVersions!(toolId, owner)),
          }
        : {}),
    };
    this.account = createAccountHost(backend, this.resources);
    this.process = {
      run: (request) => this.resources.run(() => runner.run(request)),
      exists: (path) => this.resources.run(() => runner.exists(path)),
    };
    const panel = new NativePanelService(this.invoke, this.exitGate.isExiting);
    const files = createDocumentFileHost(
      this.exitGate.isExiting,
      panel,
      this.invoke,
      () => this.remoteDocumentFiles,
    );
    const git = createGitHost(
      this.exitGate.isExiting,
      panel,
      () => this.remoteGit,
    );
    this.files = {
      ...files,
      watch: (...args) => this.resources.listen(() => files.watch(...args)),
    };
    this.git = {
      ...git,
      watch: (...args) => this.resources.listen(() => git.watch(...args)),
    };
    const process =
      options.acpProcess ?? createTauriAcpProcessHost(this.invoke);
    const acp = trackProcesses<number>(
      this.resources,
      (handle) => handle,
      (handle) => process.killTree(handle),
      (handle) => process.release(handle),
    );
    this.acpProcess = {
      spawn: (launch) => acp.spawn(() => process.spawn(launch)),
      subscribe: (...args) =>
        this.resources.listen(() => process.subscribe(...args)),
      writeLine: (...args) => process.writeLine(...args),
      closeInput: (handle) => process.closeInput(handle),
      killTree: (handle) => process.killTree(handle),
      release: acp.release,
    };
    const terminalHost = createTerminalHost(this.invoke);
    const terminal = trackProcesses<PtySpawnWire>(
      this.resources,
      (process) => process?.handle,
      (handle) => terminalHost.kill(handle),
      (handle) => terminalHost.release(handle),
    );
    this.terminal = {
      ...terminalHost,
      spawn: (request) =>
        terminal.spawn(async () => {
          const resolved =
            request.cwd &&
            isRemoteProjectPath(request.cwd) &&
            this.remoteTerminalResolver
              ? await this.remoteTerminalResolver(request)
              : request;
          return terminalHost.spawn(resolved);
        }),
      listenOutput: (receive) =>
        this.resources.listen(() => terminalHost.listenOutput(receive)),
      listenExit: (receive) =>
        this.resources.listen(() => terminalHost.listenExit(receive)),
      release: terminal.release,
    };
  }

  dispose(): Promise<void> {
    this.exitDiagnostics = undefined;
    return this.resources.dispose().finally(() => this.bridge?.dispose());
  }
}
