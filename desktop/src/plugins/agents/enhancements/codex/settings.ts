import { cliAgentSettings } from "../../configuration/cliAgentSettings.ts";
import {
  prepareCliLaunch,
  resolveExecutable,
} from "../../launch/cliExecutable.ts";
import type { HostCommands } from "../../../host/types.ts";

export const CODEX_AGENT_ID = "codex";
export const CODEX_COMMAND = "codex";

const codex = {
  agentId: CODEX_AGENT_ID,
  command: CODEX_COMMAND,
  label: "Codex",
  installId: CODEX_AGENT_ID,
  installSource: "OpenAI 的 GitHub 发布页",
  loginArgs: ["login"],
  logoutArgs: ["logout"],
  describeAccount: (output: string) =>
    /using ChatGPT/i.test(output)
      ? "ChatGPT 账户"
      : /API key/i.test(output)
        ? "API 密钥"
        : undefined,
  // Codex 桌面版自带命令行：应用商店包里一份，用户目录下按哈希分目录再放一份。
  knownLocations: [
    {
      from: "Codex 桌面版",
      appxPackage: "OpenAI.Codex",
      file: "app/resources/codex.exe",
    },
    {
      from: "Codex 桌面版",
      home: "AppData/Local/OpenAI/Codex/bin/*/codex.exe",
    },
  ],
  authArgs: ["login", "status"],
  classifyAuth: ({
    code,
    stdout,
    stderr,
  }: {
    code: number;
    stdout: string;
    stderr: string;
  }) => {
    const combined = `${stdout}\n${stderr}`;
    if (code === 0 && !/not logged in/i.test(combined))
      return "authenticated" as const;
    if (/not logged in|login required|unauthenticated|sign in/i.test(combined))
      return "unauthenticated" as const;
    return "unknown" as const;
  },
  notFound: "本机没有找到 Codex",
};

export const resolveCodexExecutable = (
  value: string,
  host: HostCommands,
  signal?: AbortSignal,
) => resolveExecutable(value, codex, host, signal);
export const prepareCodexLaunch = prepareCliLaunch(codex);
export const {
  configuredExecutable,
  probe,
  probeAuthStatus,
  probeExecutable,
  initializeConfiguration,
  executableConfiguration,
} = cliAgentSettings(codex);
