import type { Context } from "cordis";
import type { HostService } from "./service.ts";
import type { HostOptions } from "./types.ts";
import { DesktopHost } from "./lifecycle/runtime.ts";
import { createInvoke } from "./adapters/invoke.ts";
import { createLogger } from "../../shared/logging/logger.ts";

export const name = "host";
export const inject = [];

export async function apply(ctx: Context, options?: HostOptions): Promise<void> {
  const host = new DesktopHost(options);
  const loggerFactory = options?.createLogger ?? createLogger;
  const voice =
    import.meta.env.VITE_FULL_OFFLINE === "1" && host.isNative()
      ? (await import("./adapters/voice.ts")).createVoiceHost(
          createInvoke(loggerFactory("host")),
          loggerFactory("voice"),
        )
      : undefined;
  ctx.provide(name, {
    isNative: host.isNative.bind(host),
    trace: host.trace,
    acpProcess: host.acpProcess,
    codeagentSdk: host.codeagentSdk,
    browser: host.browser,
    openDevelopmentAcpTransport: host.openDevelopmentAcpTransport,
    storage: host.storage,
    marketplace: host.marketplace,
    mcp: host.mcp,
    visualGuide: host.visualGuide,
    agentTools: host.agentTools,
    sessionRecords: host.sessionRecords,
    supervisorDocs: host.supervisorDocs,
    taskTriggers: host.taskTriggers,
    supervisorLedger: host.supervisorLedger,
    toolAgent: host.toolAgent,
    presentation: host.presentation,
    deskpilot: host.deskpilot,
    turnChanges: host.turnChanges,
    voice,
    optimization: host.optimization,
    diagnostics: host.diagnostics,
    registerExitDiagnostics: host.registerExitDiagnostics.bind(host),
    commands: host.commands,
    window: host.window,
    dialogs: host.dialogs,
    shell: host.shell,
    exitGate: host.exitGate,
    notifications: host.notifications,
    archives: host.archives,
    files: host.files,
    registerRemoteDocumentFiles: host.registerRemoteDocumentFiles.bind(host),
    git: host.git,
    codehub: host.codehub,
    registerRemoteGit: host.registerRemoteGit.bind(host),
    terminal: host.terminal,
    registerRemoteTerminalResolver: host.registerRemoteTerminalResolver.bind(host),
    process: host.process,
    skills: host.skills,
    account: host.account,
    readCodeAgentCredit: host.readCodeAgentCredit,
    readCodeAgentTokenQuota: host.readCodeAgentTokenQuota,
    updates: host.updates,
    workflowEngine: host.workflowEngine,
    opsSidecar: host.opsSidecar,
    openTool: host.openTool,
    toolPanels: host.toolPanels,
    stopTool: host.stopTool,
    closeTool: host.closeTool,
    openToolsGuide: host.openToolsGuide,
    writeToolArchive: host.writeToolArchive,
    listenLauncher: host.listenLauncher,
  } satisfies HostService);
  ctx.effect(() => () => host.dispose(), "host:resources");
}
