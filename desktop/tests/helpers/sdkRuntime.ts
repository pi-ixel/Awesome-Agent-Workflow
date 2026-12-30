import fixture from "../fixtures/codeagent-1.2616.01.json";
import { sdkMessagePage } from "./sdkMessagePage.ts";
import { vi } from "vitest";
import { createDesktopRuntime } from "../../src/bootstrap/bootstrap.ts";
import { desktopSettingsKey } from "../../src/plugins/configuration/config.ts";
import type { CodeAgentSdkConnection } from "../../src/plugins/host/service.ts";

export function startSdkRuntime(mode: "sdk" | "acp", sessionLeases = false) {
  localStorage.setItem(
    desktopSettingsKey,
    JSON.stringify({
      activeAgentId: "codeagent",
      codeagentRuntime: mode,
    }),
  );
  let serial = 0;
  let emit: ((event: Record<string, unknown>) => void) | undefined;
  const stop = vi.fn(async () => {});
  const request = vi.fn<CodeAgentSdkConnection["request"]>((method, params) => {
    if (method === "session.create")
      return Promise.resolve({
        ...fixture.workspaceBindings.single,
        id: "sdk-" + ++serial,
        directory: params.directory,
      });
    if (method === "session.get")
      return Promise.resolve({
        ...fixture.workspaceBindings.single,
        id: params.sessionID,
        directory: params.directory,
      });
    if (method === "session.status")
      return Promise.resolve({ "sdk-1": { type: "idle" } });
    if (method === "session.promptAsync") {
      for (const type of ["busy", "idle"]) {
        emit?.({
          type: "session.status",
          properties: { sessionID: params.sessionID, status: { type } },
        });
      }
      return Promise.resolve(undefined);
    }
    if (method === "session.messages") return Promise.resolve(sdkMessagePage());
    if (method === "config.get") return Promise.resolve({});
    if (method === "config.providers")
      return Promise.resolve({ providers: [] });
    if (
      [
        "command.list",
        "session.list",
        "question.list",
        "permission.list",
      ].includes(method)
    )
      return Promise.resolve([]);
    throw new Error("未预期的请求 " + method);
  });
  const close = vi.fn(async () => {});
  const subscribe = vi.fn<CodeAgentSdkConnection["subscribe"]>(
    (_directory, _workspace, receive) => {
      emit = receive;
      return Promise.resolve(stop);
    },
  );
  const open = vi.fn((): Promise<CodeAgentSdkConnection> =>
    Promise.resolve({
      request,
      close,
      subscribe,
      version: "1.0",
    }),
  );
  const runtime = createDesktopRuntime(
    undefined,
    undefined,
    undefined,
    (ctx) => {
      Object.assign(ctx.host, { codeagentSdk: { open, sessionLeases } });
    },
  );
  const emitSdk = (type: string, properties: Record<string, unknown>) =>
    emit?.({ type, properties });
  return { runtime, request, close, open, stop, subscribe, emitSdk };
}
