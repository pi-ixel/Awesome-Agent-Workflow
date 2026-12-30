import { cliAgentSettings } from "../../configuration/cliAgentSettings.ts";
import {
  prepareCliLaunch,
  resolveExecutable,
} from "../../launch/cliExecutable.ts";
import type { HostCommands } from "../../../host/types.ts";

export const ANTIGRAVITY_AGENT_ID = "antigravity";
export const ANTIGRAVITY_COMMAND = "agy";

const antigravity = {
  agentId: ANTIGRAVITY_AGENT_ID,
  command: ANTIGRAVITY_COMMAND,
  label: "Antigravity (agy)",
  installId: ANTIGRAVITY_AGENT_ID,
  installSource: "Google 官方地址",
  loginArgs: ["login"],
  logoutArgs: ["logout"],
  describeAccount: (output: string) => /signed in as (\S+)/i.exec(output)?.[1],
  // Antigravity 命令行在 Windows 上是单个 exe，没有固定安装位置；T3 Code 会下载一份官方版本到这里。
  knownLocations: [
    {
      from: "T3 Code",
      home: ".t3/tools/antigravity-acp/*/versions/*/agy.exe",
    },
    {
      from: "T3 Code",
      home: ".t3/tools/antigravity-acp/*/versions/*/antigravity",
    },
  ],
  // 退出码 0 已登录，1 未登录；旧版没有这个命令、网络不通时算查不出来，不误报未登录。
  authArgs: ["login", "--status"],
  classifyAuth: ({
    code,
    stdout,
    stderr,
  }: {
    code: number;
    stdout: string;
    stderr: string;
  }) => {
    if (code === 0) return "authenticated" as const;
    return code === 1 &&
      !/unknown|not defined|time(d )?out|network|offline/i.test(
        `${stdout}\n${stderr}`,
      )
      ? ("unauthenticated" as const)
      : ("unknown" as const);
  },
  notFound: "本机没有找到 agy（Antigravity 编辑器不带它）",
};

export const resolveAntigravityExecutable = (
  value: string,
  host: HostCommands,
  signal?: AbortSignal,
) => resolveExecutable(value, antigravity, host, signal);
export const prepareAntigravityLaunch = prepareCliLaunch(antigravity);
export const {
  configuredExecutable,
  probe,
  probeAuthStatus,
  probeExecutable,
  initializeConfiguration,
  executableConfiguration,
} = cliAgentSettings(antigravity);
