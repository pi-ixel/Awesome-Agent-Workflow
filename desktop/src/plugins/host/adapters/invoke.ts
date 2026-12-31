import {
  invoke as nativeInvoke,
  type InvokeArgs,
  type InvokeOptions,
} from "@tauri-apps/api/core";
import { createLogger, type Logger } from "../../../shared/logging/logger.ts";
import type { ExitDiagnostics } from "../types.ts";
const SLOW_IPC_MS = 1000;

/**
 * 高频只读、布局同步、流式输入、台账/快照读写等命令在快速成功时不产生常规日志，
 * 避免淹没「公共日志」与诊断队列；非零退出码、异常或慢调用（>= 1000ms）仍记录告警/错误。
 */
const QUIET_COMMANDS =
  /^(acp_stdin_write|pty_write|pty_resize|update_status|set_taskbar_unread|panel_window|panel_stat|panel_watch|panel_unwatch|panel_directory|panel_preview|panel_file_search_|panel_git_(status|branches|commits_since|diff|history|graph|inspect)|path_exists|list_dir_names|read_text_file|supervisor_(docs_|ledger_|home)|session_(record_read|search|tool_calls|quote_find|index_build|recovery_update|snapshot_|metadata_|runtime_)|browser_(set_|capture_preview|clear_viewport|restore_read|restore_save|restore_owners)|tools_panel_layout|agent_tools_(bind|unbind|reply)|turn_changes|codeagent_sdk_(request|subscribe|unsubscribe)|task_trigger_(view|pending|check|status)|deskpilot_(status|takeover_active|list_allowed_apps)|usage_statistics_|storage_)/;

export function isQuietHostCommand(command: string): boolean {
  return QUIET_COMMANDS.test(command);
}

/** Log operation metadata only; arguments/results can contain user files and credentials. */
async function invokeWithLogger<T>(
  logger: Logger,
  command: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
  beforeExit?: ExitDiagnostics,
): Promise<T> {
  const operationId = crypto.randomUUID();
  const started = performance.now();
  const handle =
    args &&
    typeof args === "object" &&
    "handle" in args &&
    typeof args.handle === "number"
      ? args.handle
      : undefined;
  const target =
    args && typeof args === "object"
      ? Object.fromEntries(
          Object.entries(args).filter(
            ([key, value]) =>
              ["path", "project", "cwd"].includes(key) &&
              typeof value === "string",
          ),
        )
      : {};
  const context = { operationId, command, handle, ...target };
  const quiet = !beforeExit && isQuietHostCommand(command);
  const entry = beforeExit
    ? logger.info("操作开始", { ...context, stage: "start" })
    : quiet
      ? undefined
      : logger.debug("操作开始", { ...context, stage: "start" });
  try {
    if (beforeExit) await beforeExit(entry);
    const result = await (options !== undefined
      ? nativeInvoke<T>(command, args, options)
      : args !== undefined
        ? nativeInvoke<T>(command, args)
        : nativeInvoke<T>(command));
    const durationMs = Math.round(performance.now() - started);
    const metadata =
      result && typeof result === "object"
        ? Object.fromEntries(
            Object.entries(result).filter(
              ([key, value]) =>
                ["code", "handle", "pid"].includes(key) &&
                typeof value === "number",
            ),
          )
        : {};
    const failed = typeof metadata.code === "number" && metadata.code !== 0;
    if (failed) {
      logger.warn("操作返回非零退出码", {
        ...context,
        ...metadata,
        stage: "error",
        durationMs,
      });
    } else if (quiet) {
      if (durationMs >= SLOW_IPC_MS) {
        logger.warn("操作耗时较长", {
          ...context,
          ...metadata,
          stage: "slow",
          durationMs,
        });
      }
    } else {
      logger.info("操作完成", {
        ...context,
        ...metadata,
        stage: "success",
        durationMs,
      });
    }
    return result;
  } catch (error) {
    logger.error("操作失败", {
      ...context,
      stage: "error",
      durationMs: Math.round(performance.now() - started),
      error: String(error),
    });
    throw error;
  }
}

export type NativeInvoke = <T>(
  command: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
  beforeExit?: ExitDiagnostics,
) => Promise<T>;

export function createInvoke(logger: Logger): NativeInvoke {
  return (command, args, options, beforeExit) =>
    invokeWithLogger(logger, command, args, options, beforeExit);
}

export const invoke = createInvoke(createLogger("host"));
