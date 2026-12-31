/**
 * Windows 扩展路径前缀（`\\?\`）边界守卫（Issue #1129）：
 *
 * `std::fs::canonicalize()` 在 Windows 上返回 `\\?\D:\...` 或 `\\?\UNC\...`
 * verbatim 路径。该前缀一旦持久化进 `storage-location.json` 或直接传给
 * Windows PowerShell 5.1（`-File` / `& '...'`）与 `explorer.exe`，会导致
 * PowerShell 以 `Illegal characters in path` 提前退出（连日志都来不及写）。
 *
 * 本守卫确保：
 * 1. `storage_location.rs` 在规划迁移、启动自愈、迁移落盘及读取路径时统一剥离 `\\?\`；
 * 2. 所有直接读取 `storage-location.json` 的 Rust 入口都剥离 `\\?\`；
 * 3. 所有生产代码中调用 PowerShell `-File` 或传递脚本路径的边界都经过路径归一化守卫。
 */
import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { expect, it } from "vitest";

const desktop = resolve(import.meta.dirname, "../..");
const srcTauri = resolve(desktop, "src-tauri/src");
const read = (path: string) => readFileSync(resolve(desktop, path), "utf8");

function collectRustFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectRustFiles(full));
    } else if (entry.name.endsWith(".rs")) {
      results.push(full);
    }
  }
  return results;
}

/** 裁掉文件尾部的 `#[cfg(test)] mod tests` 块，仅检查生产代码。 */
function productionPart(source: string): string {
  const idx = source.search(/#\[cfg\(test\)\]\s*(?:mod\s+tests|fn\s+)/);
  return idx === -1 ? source : source.slice(0, idx);
}

it("storage_location 持久化与读取均剥离 Windows verbatim 前缀并支持启动自愈", () => {
  const storage = productionPart(read("src-tauri/src/storage_location.rs"));
  expect(storage).toContain("pub(crate) fn strip_verbatim_prefix");
  expect(storage).toMatch(
    /if\s+state\.normalize\(\)\s*\{\s*write_record\(&control,\s*&state\)\?;/,
  );
  expect(storage).toContain(
    "active: Some(strip_verbatim_prefix(&pending.target))",
  );
  expect(storage).toContain(
    "let normalized_parent = strip_verbatim_prefix(&canonical_parent);",
  );
  expect(storage).toMatch(/fn\s+active_dir[\s\S]*?strip_verbatim_prefix/);
  expect(storage).toMatch(
    /fn\s+managed_mcp_data_dir[\s\S]*?strip_verbatim_prefix/,
  );

  const toolStore = productionPart(read("src-tauri/src/tools/store.rs"));
  expect(toolStore).toMatch(/fn\s+storage_root[\s\S]*?strip_verbatim_prefix/);
});

it("更新助手、恢复助手、资源管理器与事件任务脚本均归一化 Windows 路径", () => {
  const update = productionPart(read("src-tauri/src/desktop_update.rs"));
  expect(update).toContain("pub(super) fn shell_path(path: &Path) -> PathBuf");
  expect(update).toMatch(/fn\s+folder[\s\S]*?shell_path/);
  expect(update).toMatch(/fn\s+handoff_command[\s\S]*?shell_path/);
  expect(update).toMatch(/fn\s+update_open_folder[\s\S]*?shell_path/);

  const recovery = productionPart(
    read("src-tauri/src/desktop_update/recovery.rs"),
  );
  expect(recovery).toMatch(/fn\s+recovery_command[\s\S]*?shell_path/);
  expect(recovery).toMatch(/fn\s+recover_in[\s\S]*?shell_path/);

  const triggers = productionPart(
    read("src-tauri/src/task_triggers/source.rs"),
  );
  expect(triggers).toMatch(/fn\s+script_command[\s\S]*?strip_verbatim_prefix/);
});

it("生产代码中所有 PowerShell -File 调用点都必须经过 verbatim 路径归一化", () => {
  const offenders: string[] = [];
  for (const file of collectRustFiles(srcTauri)) {
    const rel = relative(desktop, file).replace(/\\/g, "/");
    if (/(?:_tests?|tests?)\.rs$|isolated_ui\.rs$/.test(rel)) {
      continue;
    }
    const prod = productionPart(readFileSync(file, "utf8"));
    const invokesPsFile =
      /powershell(?:\.exe)?/i.test(prod) && /["']-File["']/.test(prod);
    if (!invokesPsFile) {
      continue;
    }
    const sanitizes =
      /shell_path\s*\(|strip_verbatim_prefix\s*\(|display_path\s*\(/.test(prod);
    if (!sanitizes) {
      offenders.push(rel);
    }
  }
  expect(offenders).toEqual([]);
});

it("#899 安装目录与存储位置均支持手动编辑、合法性校验与自动创建目录", () => {
  const installerApp = read("src-tauri/installer/ui/app.js");
  expect(installerApp).toMatch(/<input\s+id="path"/);
  expect(installerApp).toMatch(/<button\s+id="browse"/);

  const installerRs = productionPart(read("src-tauri/src/installer_ui.rs"));
  expect(installerRs).toContain("fn validate_destination_filesystem");
  expect(installerRs).toContain("ParentDir");

  const nsi = read("src-tauri/installer/installer.nsi");
  expect(nsi).toContain('CreateDirectory "$INSTDIR"');
  expect(nsi).toContain("file-error:mkdir:-:$INSTDIR");

  const storageRs = productionPart(read("src-tauri/src/storage_location.rs"));
  expect(storageRs).toContain("fn normalize_user_directory");
  expect(storageRs).toMatch(/plan_scheduled_target[\s\S]*?fs::create_dir_all\(&parent\)/);
});
