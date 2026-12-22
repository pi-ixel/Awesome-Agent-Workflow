import { listen } from "@tauri-apps/api/event";
import type { AgentInstallHost, AgentInstallProgress } from "../types.ts";
import type { NativeInvoke } from "./invoke.ts";

/** 代为安装命令行 Agent（src-tauri/src/agent_install.rs）。 */
export function createAgentInstallHost(invoke: NativeInvoke): AgentInstallHost {
  return {
    read: (agent) => invoke("agent_install_read", { agent }),
    start: async (agent, onProgress) => {
      const stop = await listen<AgentInstallProgress & { agent: string }>(
        "agent-install",
        ({ payload }) => {
          if (payload.agent === agent) onProgress(payload);
        },
      );
      try {
        return await invoke("agent_install_start", { agent });
      } finally {
        stop();
      }
    },
    cancel: (agent) => invoke("agent_install_cancel", { agent }),
    remove: (agent) => invoke("agent_install_remove", { agent }),
    login: (program, args) => invoke("agent_login", { program, args }),
  };
}
