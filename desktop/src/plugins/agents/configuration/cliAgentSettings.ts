import type {
  AgentInstallHost,
  AgentInstallProgress,
  HostCommands,
  HostDiscoveryCommands,
} from "../../host/types.ts";
import {
  findOnPath,
  INSTALLED_BY_AAW,
  isDiscoverable,
  rediscoverExecutable,
  resolveExecutable,
  type CliExecutable,
  type FoundExecutable,
} from "../launch/cliExecutable.ts";
import type { AgentConfigurationContext } from "../registry/adapterTypes.ts";
import type {
  AgentAccountControl,
  AgentExecutableConfiguration,
  AgentInstallControl,
  AgentSettingsAccess,
} from "./types.ts";

export type CliAuthStatus = "authenticated" | "unauthenticated" | "unknown";

/** 命令行 Agent 的设置页：路径检测、版本与登录状态。各家只声明差异。 */
export interface CliAgentSpec extends CliExecutable {
  readonly agentId: string;
  /** 查登录状态的非交互命令参数。 */
  readonly authArgs: readonly string[];
  readonly classifyAuth: (result: {
    code: number;
    stdout: string;
    stderr: string;
  }) => CliAuthStatus;
  readonly notFound: string;
  /** 代为安装时从哪里下载，给用户看；与 `installId` 一起声明。 */
  readonly installSource?: string;
  /** 厂商程序的交互式登录参数。 */
  readonly loginArgs?: readonly string[];
  /** 厂商程序的退出登录参数，不能有交互。 */
  readonly logoutArgs?: readonly string[];
  /** 从登录状态的输出里认出是哪个账户；认不出返回 undefined。 */
  readonly describeAccount?: (output: string) => string | undefined;
}

interface ProbeState {
  readonly probing?: boolean;
  readonly detectedPath?: string;
  readonly version?: string;
  readonly from?: string;
  readonly authStatus?: CliAuthStatus;
  readonly account?: string;
  readonly error?: string;
}

interface InstallState {
  readonly progress?: AgentInstallProgress;
  readonly error?: string;
  readonly message?: string;
}

interface LoginState {
  readonly pending?: boolean;
  readonly error?: string;
}

/** 宿主命令以字符串拒绝，其他环节抛 Error。 */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `codex-cli 0.179.0-alpha.5` → `0.179.0-alpha.5`；认不出时原样显示。 */
const versionNumber = (version: string | undefined): string | undefined =>
  version?.match(/\d+(?:\.\d+)+\S*/)?.[0] ?? version;

export function cliAgentSettings(spec: CliAgentSpec) {
  const pathValue = (access: AgentSettingsAccess): string => {
    const value = access.getAgentSettings(spec.agentId).executablePath;
    return typeof value === "string" ? value : "";
  };
  const probeState = (access: AgentSettingsAccess) =>
    access.getAgentSettingsState(spec.agentId).acp as ProbeState | undefined;

  async function probeAuth(
    host: HostCommands,
    executable: string,
    signal?: AbortSignal,
  ): Promise<Pick<ProbeState, "account"> & { authStatus: CliAuthStatus }> {
    const unknown = { authStatus: "unknown" } as const;
    if (signal?.aborted) return unknown;
    try {
      const result = await host.runCommand(executable, [...spec.authArgs]);
      if (signal?.aborted) return unknown;
      const authStatus = spec.classifyAuth(result);
      const account =
        authStatus === "authenticated"
          ? spec.describeAccount?.(`${result.stdout}\n${result.stderr}`)
          : undefined;
      return { authStatus, ...(account ? { account } : {}) };
    } catch {
      /* 探测异常时退回未知，避免阻塞设置页。 */
      return unknown;
    }
  }

  const probeAuthStatus = async (
    ...args: Parameters<typeof probeAuth>
  ): Promise<CliAuthStatus> => (await probeAuth(...args)).authStatus;

  async function probeVersion(
    host: HostCommands,
    executable: string,
    signal?: AbortSignal,
  ) {
    if (signal?.aborted) return undefined;
    try {
      const result = await host.runCommand(executable, ["--version"]);
      return result.code === 0
        ? result.stdout.trim().split(/\r?\n/)[0] || undefined
        : undefined;
    } catch {
      return undefined;
    }
  }

  function statusBadge(
    state: ProbeState | undefined,
  ): AgentExecutableConfiguration["statusBadge"] {
    if (!state || state.probing) return undefined;
    if (!state.detectedPath)
      return { label: "未安装", tone: "neutral", detail: state.error };
    const detail = state.version
      ? `${state.detectedPath} · ${state.version}`
      : state.detectedPath;
    if (state.authStatus === "authenticated")
      return { label: "已登录", tone: "ok", detail };
    if (state.authStatus === "unauthenticated")
      return { label: "未登录", tone: "warn", detail };
    return { label: "已安装", tone: "info", detail };
  }

  async function probe(
    settings: object,
    host: HostDiscoveryCommands,
    signal?: AbortSignal,
  ): Promise<void> {
    const access = settings as AgentSettingsAccess;
    if (signal?.aborted || probeState(access)?.probing) return;
    const pending: ProbeState = { probing: true };
    access.setAgentSettingsState(spec.agentId, { acp: pending });
    let result: ProbeState;
    try {
      const configured = pathValue(access).trim() || undefined;
      // 没填路径时和启动用同一套查找，设置页显示的就是会启动的那一个。
      const discovered: FoundExecutable | null = configured
        ? null
        : await rediscoverExecutable(spec, host, signal);
      const found = configured
        ? /[\\/]/.test(configured)
          ? await resolveExecutable(configured, spec, host, signal)
          : await findOnPath(spec, host, configured, signal)
        : discovered?.path;
      if (!found) {
        result = { error: spec.notFound };
      } else {
        const [auth, version] = await Promise.all([
          probeAuth(host, found, signal),
          discovered?.version ?? probeVersion(host, found, signal),
        ]);
        result = {
          detectedPath: found,
          ...auth,
          ...(version ? { version } : {}),
          ...(discovered?.from ? { from: discovered.from } : {}),
        };
      }
    } catch (error) {
      result = { error: messageOf(error) };
    }
    if (probeState(access) === pending)
      access.setAgentSettingsState(spec.agentId, {
        acp: signal?.aborted ? undefined : result,
      });
  }

  function installControl(
    access: AgentSettingsAccess,
    installs: AgentInstallHost,
    { commands, signal }: AgentConfigurationContext,
  ): AgentInstallControl | undefined {
    const { installId, installSource } = spec;
    if (!installId || !installSource) return undefined;
    const current = access.getAgentSettingsState(spec.agentId).install as
      InstallState | undefined;
    const state = probeState(access);
    const isOurs = state?.from === INSTALLED_BY_AAW;
    const isMissing =
      !!state && !state.probing && !state.detectedPath && !pathValue(access);
    if (!current?.progress && !isOurs && !isMissing) return undefined;
    const save = (install: InstallState | undefined) => {
      if (!signal.aborted)
        access.setAgentSettingsState(spec.agentId, { install });
    };
    return {
      source: installSource,
      ...current,
      start: async () => {
        save({
          progress: { phase: "downloading", downloaded: 0, total: null },
        });
        try {
          const installed = await installs.start(installId, (progress) =>
            save({ progress }),
          );
          save(
            versionNumber(state?.version) === installed.version
              ? { message: "已是最新版" }
              : undefined,
          );
          await probe(access, commands, signal);
        } catch (error) {
          const message = messageOf(error);
          save(message === "cancelled" ? undefined : { error: message });
        }
      },
      cancel: () => void installs.cancel(installId).catch(() => {}),
      ...(isOurs && {
        remove: async () => {
          try {
            await installs.remove(installId);
            save(undefined);
          } catch (error) {
            save({ error: messageOf(error) });
          }
          await probe(access, commands, signal);
        },
      }),
    };
  }

  function accountControl(
    access: AgentSettingsAccess,
    installs: AgentInstallHost | undefined,
    { commands, signal }: AgentConfigurationContext,
  ): AgentAccountControl | undefined {
    const state = probeState(access);
    const program = state?.detectedPath;
    if (!program || !state.authStatus) return undefined;
    const login = access.getAgentSettingsState(spec.agentId).login as
      LoginState | undefined;
    const save = (next: LoginState | undefined) => {
      if (!signal.aborted)
        access.setAgentSettingsState(spec.agentId, { login: next });
    };
    const { loginArgs, logoutArgs } = spec;
    const isLoggedIn = state.authStatus === "authenticated";
    return {
      isLoggedIn: state.authStatus === "unknown" ? undefined : isLoggedIn,
      name: state.account,
      isLoggingIn: login?.pending === true,
      error: login?.error,
      ...(installs &&
        loginArgs && {
          login: async () => {
            save({ pending: true });
            try {
              await installs.login(program, loginArgs);
              save(undefined);
            } catch (error) {
              save({ error: messageOf(error) });
            }
            await probe(access, commands, signal);
          },
        }),
      ...(isLoggedIn &&
        logoutArgs && {
          logout: async () => {
            try {
              const result = await commands.runCommand(program, logoutArgs);
              save(
                result.code === 0
                  ? undefined
                  : { error: `退出登录失败：${result.stderr.trim()}` },
              );
            } catch (error) {
              save({ error: messageOf(error) });
            }
            await probe(access, commands, signal);
          },
        }),
    };
  }

  return {
    configuredExecutable: (settings: object): string | undefined =>
      pathValue(settings as AgentSettingsAccess).trim() || undefined,
    probe,
    probeAuthStatus,
    probeExecutable: (
      host: HostCommands,
      program?: string,
      signal?: AbortSignal,
    ) => findOnPath(spec, host, program, signal),
    initializeConfiguration: (
      settings: object,
      context: AgentConfigurationContext,
    ): Promise<void> => probe(settings, context.commands, context.signal),
    executableConfiguration: (
      settings: object,
      context: AgentConfigurationContext,
    ): AgentExecutableConfiguration => {
      const access = settings as AgentSettingsAccess;
      const state = probeState(access);
      const current = pathValue(access);
      const installs = context.commands.agentInstalls;
      return {
        label: `${spec.label} 路径`,
        placeholder: isDiscoverable(spec)
          ? "自动"
          : `留空时使用 PATH 中的 ${spec.command}`,
        value: current,
        appliedValue: current,
        probing: state?.probing === true,
        detectedPath: state?.detectedPath,
        version: versionNumber(state?.version),
        from: state?.from,
        install: installs && installControl(access, installs, context),
        account: accountControl(access, installs, context),
        error: state?.error,
        statusBadge: statusBadge(state),
        autoProbe: true,
        setValue: (value) => {
          access.setAgentSettings(spec.agentId, { executablePath: value });
          access.setAgentSettingsState(spec.agentId, { acp: undefined });
        },
        probe: () => probe(settings, context.commands, context.signal),
      };
    },
  };
}
