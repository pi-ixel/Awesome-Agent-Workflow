import type { NativeInvoke } from "./invoke.ts";

export interface CodehubAuthStatus {
  configured: boolean;
  masked: string | null;
  source: "env" | "codeagent" | null;
}

export interface CodehubRunResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  failure?: "missing" | "spawn" | "timeout";
  durationMs: number;
}

export interface CodehubHost {
  authStatus(): Promise<CodehubAuthStatus>;
  run(
    args: readonly string[],
    cwd?: string | null,
    timeoutMs?: number,
  ): Promise<CodehubRunResult>;
}

export function createCodehubHost(invoke: NativeInvoke): CodehubHost {
  return {
    authStatus: () => invoke("codehub_auth_status"),
    run: (args, cwd, timeoutMs) =>
      invoke("codehub_run", {
        args: [...args],
        cwd: cwd ?? null,
        timeoutMs: timeoutMs ?? null,
      }),
  };
}
