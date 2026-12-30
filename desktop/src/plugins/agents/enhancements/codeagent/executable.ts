import type { HostCommands } from "../../../host/types.ts";
import { prepareCliLaunch, resolveExecutable } from "../../launch/cliExecutable.ts";

const CODEAGENT = { command: "codeagent", label: "CodeAgent" };

export const prepareCodeAgentLaunch = prepareCliLaunch(CODEAGENT);
export const resolveCodeAgentExecutable = (value: string, host: HostCommands, signal?: AbortSignal) =>
  resolveExecutable(value, CODEAGENT, host, signal);
