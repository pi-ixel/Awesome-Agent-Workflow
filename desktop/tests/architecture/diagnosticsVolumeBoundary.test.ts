/**
 * 日志过量治理边界守卫（Issue #1124）：
 *
 * 1. `collector.ts` 与 `LogSink` 默认 `info` 级，不得无条件锁死 `debug`，也不得随诊断窗口打开自动放开，
 *    必须由显式 Debug 日志开关控制；
 * 2. `acp-raw` 必须启用流式文本分片合并与批量上报（禁止退回 `batchSize: 1`）；
 * 3. `host` 通道对高频只读/布局/台账/输入命令在快速成功时静默，防止淹没「公共日志」；
 * 4. 原生 `diagnostics.rs` 必须保持结构化日志与 `acp-raw` 队列隔离、批量写入及显式 `debug_logging` 开关。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { isQuietHostCommand } from "../../src/plugins/host/adapters/invoke.ts";

const desktop = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(resolve(desktop, path), "utf8");

it("采集器与 LogSink 默认不常驻锁死 debug，不随开窗自动切换，且 acp-raw 走分片合并与批量通道", () => {
  const config = read("src/plugins/diagnostics/config.ts");
  expect(config).not.toMatch(/new\s+LogSink\([^)]*"debug"/);
  const collector = read("src/plugins/diagnostics/capture/collector.ts");
  expect(collector).not.toMatch(/^\s*sink\.setLevel\("debug"\);/m);
  expect(collector).not.toMatch(/observing\s*\|\|/);
  expect(collector).toContain("status.debugLogging");
  expect(collector).toContain("createAcpRawCoalescer");
  expect(collector).toContain("diagnostics_acp_append_batch");
  const rawLaneMatch = collector.match(
    /const raw = createDeliveryLane<AcpRawRecord>\(\{([\s\S]*?)\}\);/,
  );
  expect(rawLaneMatch?.[1]).toBeTruthy();
  const batchMatch = rawLaneMatch?.[1]?.match(/batchSize:\s*(\d+)/);
  expect(Number(batchMatch?.[1] ?? 0)).toBeGreaterThan(1);
});

it("host 高频与 Supervisor 命令在快速成功时静默", () => {
  for (const command of [
    "supervisor_docs_list",
    "supervisor_docs_put",
    "supervisor_ledger_append",
    "supervisor_ledger_read",
    "supervisor_home",
    "browser_set_bounds",
    "browser_set_occlusion",
    "browser_capture_preview",
    "browser_restore_save",
    "pty_write",
    "acp_stdin_write",
    "session_record_read",
    "panel_git_status",
    "turn_changes",
    "tools_panel_layout",
  ]) {
    expect(isQuietHostCommand(command), command).toBe(true);
  }
  for (const lifecycle of [
    "acp_spawn",
    "update_check",
    "update_install",
    "force_close",
    "agent_delete_session",
  ]) {
    expect(isQuietHostCommand(lifecycle), lifecycle).toBe(false);
  }
});

it("原生日志服务隔离结构化日志与 acp-raw 队列并注册批量写入与显式 debug 开关命令", () => {
  const rs = read("src-tauri/src/diagnostics.rs");
  expect(rs).toContain("struct WriterQueue");
  expect(rs).toContain("pub fn diagnostics_acp_append_batch");
  expect(rs).toContain("debug_logging: AtomicBool");
  expect(rs).toContain("pub fn diagnostics_set_debug");
  expect(rs).not.toContain("observing_debug");
  expect(rs).toContain("exclude_channels: Vec<String>");

  const lib = read("src-tauri/src/lib.rs");
  expect(lib).toContain("diagnostics::diagnostics_acp_append_batch");
  expect(lib).toContain("diagnostics::diagnostics_set_debug");
});
