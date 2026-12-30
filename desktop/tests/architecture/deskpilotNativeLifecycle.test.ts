import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const overlay = readFileSync("src-tauri/src/deskpilot_overlay.rs", "utf8");
const desktop = readFileSync("src-tauri/src/lib.rs", "utf8");
const context = readFileSync(
  "src/plugins/project/sessions/sessionTools.ts",
  "utf8",
);
const coordinator = readFileSync(
  "src/plugins/project/sessions/sessionCoordinator.ts",
  "utf8",
);
const provider = readFileSync(
  "src/plugins/deskpilot/session/sessionTools.ts",
  "utf8",
);
const allowedApps = readFileSync("src-tauri/src/deskpilot_apps.rs", "utf8");
const deskpilot = readFileSync("src-tauri/src/deskpilot.rs", "utf8");
const acceptance = readFileSync(
  "scripts/deskpilotOverlayAcceptance.ts",
  "utf8",
);
const cursorRecoveryAcceptance = readFileSync(
  "scripts/deskpilotCursorRecoveryAcceptance.ps1",
  "utf8",
);

describe("DeskPilot 原生关闭与权限生产接线", () => {
  it("DP-O-01：提示层走独立销毁路径并豁免主窗退出守卫", () => {
    expect(overlay).toContain("let _ = window.destroy();");
    expect(desktop).toContain(
      "deskpilot_overlay::is_overlay_window(window.label())",
    );
    expect(desktop).toContain('if window.label() == "main"');
    expect(overlay).toContain('"--cursor-guardian"');
    expect(overlay).toContain("WaitForMultipleObjects");
    expect(overlay).toContain("SetEvent(self.stop");
    expect(overlay).toContain("restore_cursor_configuration");
    expect(cursorRecoveryAcceptance).toContain("Read-CursorSet");
    expect(cursorRecoveryAcceptance).toContain(
      "Stop-Process -Id $HostPid -Force",
    );
    expect(cursorRecoveryAcceptance).toContain("afterMatchesBefore");
  });

  it("DP-L-01：回合结束通过生产 watchTurns 释放接管", () => {
    const plugin = readFileSync("src/plugins/deskpilot/index.ts", "utf8");
    const commands = readFileSync("src-tauri/src/lib.rs", "utf8");
    expect(plugin).toContain("watchTurns");
    expect(plugin).toContain("releaseLease");
    expect(commands).toContain("deskpilot_release_lease");
  });

  it("DP-P-06：审批使用实时模式且生产协调器完成接线", () => {
    expect(context).toContain("readonly getApprovalMode?: () => ApprovalMode");
    expect(coordinator).toContain(
      "          getApprovalMode,\n          requestExtension",
    );
    expect(provider).toContain("context.requestPermission");
    expect(provider).not.toContain("context.approvalMode");
    expect(provider).not.toContain('console.log("deskpilot-auto');
  });

  it("真实验收脚本保留原生输入、窗口枚举与错误证据", () => {
    expect(acceptance).toContain("GetWindowRect");
    expect(acceptance).toContain("SetCursorPos");
    expect(acceptance).toContain("RegisterHotKey");
    expect(acceptance).toContain("OVERLAY_UNAVAILABLE");
    expect(acceptance).toContain("deskpilot-overlay-acceptance.json");
    expect(acceptance).toContain("deskpilot-permission-acceptance.json");
    expect(acceptance).toContain("execFileSync");
    expect(acceptance).toContain('conflict.once("exit"');
  });

  it("AP-R-05：模式切换通过真实协调器自动裁决 DeskPilot 待审批", () => {
    expect(coordinator).toContain("interactionPreferences.subscribe");
    expect(coordinator).toContain('item.toolName === "deskpilot"');
    expect(coordinator).toContain('decidePermission(item.id, "allow")');
    expect(provider).toContain('toolName: "deskpilot"');
  });

  it("AP-I-03/05：授权写入使用临时文件和原子替换", () => {
    expect(allowedApps).toContain('with_extension("tmp")');
    expect(allowedApps).toContain("std::fs::rename");
  });

  it("AP-U-05：原生审批决策同时校验会话和审批标识", () => {
    expect(deskpilot).toContain("session_id");
    expect(deskpilot).toContain("approval_id");
    expect(deskpilot).toContain("目标会话不匹配");
  });
});
