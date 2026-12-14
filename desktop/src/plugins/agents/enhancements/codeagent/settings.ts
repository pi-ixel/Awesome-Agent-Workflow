import type {
  AgentRuntimeMode,
  AgentSettingsAccess,
  AgentSettingsData,
  AgentExecutableConfiguration,
  AgentConfigurationState,
} from "../../configuration/types.ts";
import type { HostCommands } from "../../../host/types.ts";
import type { AgentConfigurationContext } from "../../registry/adapterTypes.ts";
import { resolveCodeAgentExecutable } from "./executable.ts";

const pathKeys = { acp: "executablePath", sdk: "sdkExecutablePath" } as const;
const draftKeys = {
  acp: "acpExecutableDraft",
  sdk: "sdkExecutableDraft",
} as const;

/** 旧版本只保存一条路径。只在载入时复制一次，清空任一输入都不会回退到另一行。 */
export function migrateSettings(stored?: AgentSettingsData): AgentSettingsData {
  const executablePath =
    typeof stored?.executablePath === "string" ? stored.executablePath : "";
  return {
    ...stored,
    executablePath,
    sdkExecutablePath:
      typeof stored?.sdkExecutablePath === "string"
        ? stored.sdkExecutablePath
        : executablePath,
  };
}

function pathValue(
  access: AgentSettingsAccess,
  mode: AgentRuntimeMode,
  useDraft = false,
): string {
  const stored = access.getAgentSettings("codeagent");
  const candidate = stored[draftKeys[mode]];
  if (useDraft && typeof candidate === "string") return candidate;
  const value = stored[pathKeys[mode]];
  return typeof value === "string" ? value : "";
}

function saveRuntime(access: AgentConfigurationState, mode: AgentRuntimeMode) {
  const stored = access.getAgentSettings("codeagent");
  const draft = stored[draftKeys[mode]];
  if (typeof draft !== "string") return access.setCodeagentRuntime(mode);
  access.setCodeagentRuntime(mode, {
    codeagent: {
      ...stored,
      [pathKeys[mode]]: draft.trim(),
      [draftKeys[mode]]: undefined,
    },
  });
}

export function configuredExecutable(settings: object): string | undefined {
  return pathValue(settings as AgentSettingsAccess, "acp").trim() || undefined;
}

/** 只查询 PATH；过滤 Windows 脚本入口，不猜测安装目录或调用模型。 */
export async function probeExecutable(
  host: HostCommands,
  program = "codeagent",
  signal?: AbortSignal,
  mode: AgentRuntimeMode = "acp",
): Promise<string | null> {
  for (const lookup of ["where", "which"]) {
    if (signal?.aborted) return null;
    try {
      const result = await host.runCommand(lookup, [program]);
      if (result.code !== 0) continue;
      for (const path of result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)) {
        if (signal?.aborted) return null;
        try {
          const resolved = await resolveCodeAgentExecutable(
            path,
            host,
            signal,
            mode,
          );
          if (signal?.aborted) return null;
          if (await host.pathExists(resolved)) return resolved;
        } catch {
          /* 首项可能是 sh shim，继续检查其他命中。 */
        }
      }
    } catch {
      /* 继续尝试另一平台的查找命令。 */
    }
  }
  return null;
}

interface ProbeState {
  readonly probing?: boolean;
  readonly detectedPath?: string;
  readonly error?: string;
}

function probeState(access: AgentSettingsAccess, mode: AgentRuntimeMode) {
  return access.getAgentSettingsState("codeagent")[mode] as
    ProbeState | undefined;
}

export async function probe(
  settings: object,
  host: HostCommands,
  signal?: AbortSignal,
  runtime?: AgentRuntimeMode,
): Promise<void> {
  const access = settings as AgentSettingsAccess;
  const mode = runtime ?? "acp";
  if (signal?.aborted || probeState(access, mode)?.probing) return;
  const pending = { probing: true };
  access.setAgentSettingsState("codeagent", { [mode]: pending });
  let result: ProbeState;
  try {
    const configured = pathValue(access, mode, !!runtime).trim() || undefined;
    const found =
      configured && /[\\/]/.test(configured)
        ? await resolveCodeAgentExecutable(configured, host, signal, mode)
        : await probeExecutable(host, configured, signal, mode);
    result = found
      ? { detectedPath: found }
      : {
          error:
            "未在 PATH 中检测到可启动的 CodeAgent，请检查安装或手动指定路径",
        };
  } catch (error) {
    result = { error: error instanceof Error ? error.message : String(error) };
  }
  // 编辑本行或重置设置后，旧请求不得覆盖新输入或新探测的结果。
  if (probeState(access, mode) === pending)
    access.setAgentSettingsState("codeagent", {
      [mode]: signal?.aborted ? undefined : result,
    });
}

export const initializeConfiguration = (
  settings: object,
  context: AgentConfigurationContext,
): Promise<void> =>
  probe(
    settings,
    context.commands,
    context.signal,
    (settings as AgentConfigurationState).codeagentRuntime,
  );

export function executableConfiguration(
  settings: object,
  context: AgentConfigurationContext,
  runtime?: AgentRuntimeMode,
): AgentExecutableConfiguration {
  const access = settings as AgentConfigurationState;
  const mode = runtime ?? "acp";
  const state = probeState(access, mode);
  return {
    runtime: {
      value: access.codeagentRuntime ?? "acp",
      save: (target) => saveRuntime(access, target),
    },
    label: mode === "sdk" ? "CodeAgent SDK 路径" : "CodeAgent ACP 路径",
    placeholder:
      mode === "sdk"
        ? "留空时按 codeagent 进程名核验"
        : "留空时使用 PATH 中的 codeagent",
    value: pathValue(access, mode, !!runtime),
    appliedValue: pathValue(access, mode),
    probing: state?.probing === true,
    detectedPath: state?.detectedPath,
    error: state?.error,
    setValue: (value) => {
      // 未传运行方式的既有调用直接配置 ACP。设置行的输入只作为待验证草稿保存。
      access.setAgentSettings(
        "codeagent",
        runtime
          ? { [draftKeys[mode]]: value }
          : { executablePath: value, acpExecutableDraft: undefined },
      );
      access.setAgentSettingsState("codeagent", { [mode]: undefined });
    },
    probe: () => probe(settings, context.commands, context.signal, runtime),
  };
}
