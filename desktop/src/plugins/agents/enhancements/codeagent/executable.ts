import type { HostCommands } from "../../../host/types.ts";
import type { AgentRuntimeMode } from "../../configuration/types.ts";
import type { AgentLaunch } from "../../registry/adapterTypes.ts";

export async function prepareCodeAgentLaunch(
  launch: AgentLaunch,
  host: HostCommands,
  signal?: AbortSignal,
): Promise<AgentLaunch> {
  const program = await resolveCodeAgentExecutable(
    launch.command[0] ?? "codeagent",
    host,
    signal,
  );
  return { ...launch, command: [program, ...launch.command.slice(1)] };
}

/** 显式 Windows 路径不接受无扩展名脚本；只在同目录查找可启动入口。 */
export async function resolveCodeAgentExecutable(
  value: string,
  host: HostCommands,
  signal?: AbortSignal,
  mode: AgentRuntimeMode = "acp",
): Promise<string> {
  signal?.throwIfAborted();
  const path = value.trim();
  if (!/[\\/]/.test(path)) return path || "codeagent";
  const windows = /^[a-z]:[\\/]|^\\\\|^\/\//i.test(path);
  if (windows && mode === "sdk" && !/\.exe$/i.test(path))
    throw new Error("CodeAgent SDK 需要核验服务进程，请选择实际的 .exe 文件");
  if (windows && !/\.[^\\/]+$/.test(path)) {
    for (const extension of [".exe", ".cmd", ".bat"]) {
      signal?.throwIfAborted();
      if (await host.pathExists(path + extension)) return path + extension;
    }
    throw new Error(
      "CodeAgent 路径没有可用的 Windows 启动入口，请选择 .exe、.cmd 或 .bat，或清空路径使用 PATH",
    );
  }
  if (windows && !/\.(exe|cmd|bat)$/i.test(path))
    throw new Error(
      "CodeAgent 路径类型不支持，请选择 .exe、.cmd 或 .bat，或清空路径使用 PATH",
    );
  if (!(await host.pathExists(path)))
    throw new Error(
      "CodeAgent 路径不存在，请重新检测或修改路径；清空路径可使用 PATH",
    );
  return path;
}
