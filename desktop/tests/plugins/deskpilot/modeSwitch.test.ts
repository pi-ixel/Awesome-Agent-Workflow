import { describe, expect, it } from "vitest";
import { session } from "../../helpers/sessionRuntime.ts";
import {
  projectFactory,
  projectPreferences,
} from "../../helpers/projectCoordinatorFixture.ts";

describe("DeskPilot 权限模式切换", () => {
  it("两个会话自动裁决，其他工具审批保持原策略", async () => {
    const first = session("D:/a");
    const second = session("D:/b");
    projectFactory.addSession(first);
    projectFactory.addSession(second);
    projectPreferences.setApprovalMode("ask");
    const options = [
      { optionId: "allow", name: "允许", kind: "allow_once" as const },
      { optionId: "reject", name: "拒绝", kind: "reject_once" as const },
    ];
    const firstDecision = first.approval.getState().offerPermission({
      sessionId: "session-a",
      toolCall: {
        toolCallId: "approval-a",
        title: "操作记事本",
        toolName: "deskpilot",
      },
      options,
    });
    const secondDecision = second.approval.getState().offerPermission({
      sessionId: "session-b",
      toolCall: {
        toolCallId: "approval-b",
        title: "操作画图",
        toolName: "deskpilot",
      },
      options,
    });
    const otherDecision = second.approval.getState().offerPermission({
      sessionId: "session-b",
      toolCall: {
        toolCallId: "approval-other",
        title: "执行 PowerShell",
        toolName: "powershell",
      },
      options,
    });

    projectPreferences.setApprovalMode("auto-allow");

    await expect(firstDecision).resolves.toEqual({
      outcome: "selected",
      optionId: "allow",
    });
    await expect(secondDecision).resolves.toEqual({
      outcome: "selected",
      optionId: "allow",
    });
    const remaining = second.approval.getState().pending;
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({
      toolCallId: "approval-other",
      toolName: "powershell",
    });
    second.approval.getState().decidePermission(remaining[0]!.id, "reject");
    await expect(otherDecision).resolves.toEqual({
      outcome: "selected",
      optionId: "reject",
    });
    projectPreferences.setApprovalMode("ask");
    await projectFactory.close("D:/a", () => Promise.resolve());
    await projectFactory.close("D:/b", () => Promise.resolve());
  });
});
