import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { createEmbeddedSessionView } from "../../../../src/plugins/project/conversation/ui/EmbeddedSessionView.tsx";
import { createSessionStore } from "../../../../src/plugins/project/conversation/sessionStore.ts";
import { createApprovalStore } from "../../../../src/plugins/project/interactions/approvalStore.ts";

const target = { sessionId: "s", agentKey: "chrys", workspacePath: "D:/draft" };

it("内嵌对话里能直接回答所属会话的授权和提问", async () => {
  const store = createSessionStore();
  const approval = createApprovalStore();
  const View = createEmbeddedSessionView({
    findStore: () => store, findApproval: () => approval, send: () => true, cancel: () => {},
  });
  render(<View target={target} />);
  expect(screen.queryByRole("dialog")).toBeNull();

  let permission: Promise<unknown>;
  act(() => {
    permission = approval.getState().offerPermission({
      sessionId: "s", toolCall: { toolCallId: "t", title: "写入 listen.ps1", rawInput: { command: "Set-Content listen.ps1" } },
      options: [{ optionId: "yes", name: "允许", kind: "allow_once" }, { optionId: "no", name: "拒绝", kind: "reject_once" }],
    });
  });
  expect(screen.getByRole("dialog", { name: "权限审批" })).toHaveTextContent("Set-Content listen.ps1");
  await userEvent.click(screen.getByRole("button", { name: "允许" }));
  expect(await permission!).toMatchObject({ outcome: "selected", optionId: "yes" });
  expect(screen.queryByRole("dialog")).toBeNull();

  let answer: Promise<unknown>;
  act(() => {
    answer = approval.getState().offerQuestions({
      sessionId: "s", requestId: "q", callerName: null,
      questions: [{ question: "盯哪个群？", header: "群", multiSelect: false, options: [{ label: "值班群", description: "" }, { label: "发布群", description: "" }] }],
    });
  });
  await userEvent.click(screen.getByRole("radio", { name: /发布群/ }));
  await userEvent.click(within(screen.getByRole("region", { name: "结构化问答" })).getByRole("button", { name: "发送" }));
  expect(JSON.stringify(await answer!)).toContain("发布群");
});
