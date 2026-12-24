import { listen } from "@tauri-apps/api/event";
import { HostResources } from "../lifecycle/effects.ts";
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

export interface CodehubInstallProgress {
  stage:
    | "checking"
    | "missing-prerequisite"
    | "installing"
    | "verifying"
    | "done"
    | "failed";
  message: string;
  output?: string;
}

export interface CodehubInstallResult {
  installed: boolean;
  version?: string;
  missing?: ("node" | "npm")[];
  failure?: "install" | "verify" | "timeout" | "persist" | "launch" | "version";
}

type ReceiveProgress = (progress: CodehubInstallProgress) => void;

export interface CodehubHost {
  authStatus(): Promise<CodehubAuthStatus>;
  readonly install?: (
    onProgress: ReceiveProgress,
  ) => Promise<CodehubInstallResult>;
  run(
    args: readonly string[],
    cwd?: string | null,
    timeoutMs?: number,
  ): Promise<CodehubRunResult>;
}

export function createCodehubHost(
  invoke: NativeInvoke,
  resources = new HostResources(),
): CodehubHost {
  // 审查页重新挂载时复用在途任务，仅在任务期间保留最近一次进度。
  let pending: Promise<CodehubInstallResult> | undefined;
  let latest: CodehubInstallProgress | undefined;
  const listeners = new Set<ReceiveProgress>();

  async function install() {
    let isActive = true;
    const stop = await resources.listen(() =>
      listen<CodehubInstallProgress>("aaw://codehub-install", ({ payload }) => {
        if (!isActive || !resources.isActive()) return;
        latest = payload;
        for (const receive of listeners) receive(payload);
      }),
    );
    try {
      return await resources.run(() =>
        invoke<CodehubInstallResult>("codehub_install"),
      );
    } finally {
      isActive = false;
      stop();
    }
  }

  return {
    authStatus: () => invoke("codehub_auth_status"),
    install: (onProgress) => {
      listeners.add(onProgress);
      if (latest) onProgress(latest);
      pending ??= install().finally(() => {
        pending = undefined;
        latest = undefined;
        listeners.clear();
      });
      return pending;
    },
    run: (args, cwd, timeoutMs) =>
      invoke("codehub_run", {
        args: [...args],
        cwd: cwd ?? null,
        timeoutMs: timeoutMs ?? null,
      }),
  };
}
