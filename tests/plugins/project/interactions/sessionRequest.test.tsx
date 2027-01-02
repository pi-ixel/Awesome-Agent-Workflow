/** 在别的页面上说明、处理一个会话的授权。 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createApprovalStore } from "../../../../src/plugins/project/interactions/approvalStore.ts";
import { describeRequest } from "../../../../src/plugins/project/interactions/sessionRequest.ts";
import { createSessionRequestDialog } from "../../../../src/plugins/project/interactions/ui/SessionRequestDialog.tsx";

const options = [
  { optionId: "yes", name: "Allow", kind: "allow_once" },
  { optionId: "no", name: "Reject", kind: "reject_once" },
] as const;
const target = { workspacePath: "D:/web", agentKey: "a", sessionId: "s-1" };

function offer(toolCall: Record<string, unknown>) {
  const store = createApprovalStore();
  const outcome = store
    .getState()
    .offerPermission({ sessionId: "s-1", toolCall, options });
  return { store, outcome, item: store.getState().pending[0]! };
}

it("一句话说清要做什么：命令去掉外壳，改文件写文件名，都没有时用标题", () => {
  const textOf = (toolCall: Record<string, unknown>) =>
    describeRequest(offer({ toolCallId: "t", ...toolCall }).item).text;
  expect(
    textOf({
      kind: "execute",
      rawInput: {
        command:
          "\"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -Command 'npm test'",
      },
    }),
  ).toBe("运行 npm test");
  expect(
    textOf({ kind: "execute", rawInput: { command: "git  commit\n-m x" } }),
  ).toBe("运行 git commit -m x");
  expect(
    textOf({
      kind: "edit",
      rawInput: { changes: [{ path: "D:\\web\\src\\a.ts" }, { path: "b.ts" }] },
    }),
  ).toBe("修改 a.ts、b.ts");
  expect(textOf({ kind: "fetch", title: "打开网页" })).toBe("打开网页");
  expect(textOf({ kind: "other", title: "D:\\docs\\公告" })).toBe(
    "访问 D:\\docs\\公告",
  );
});

it("关掉只是先不处理，选了才交给会话", async () => {
  const user = userEvent.setup();
  const { store, outcome, item } = offer({
    toolCallId: "t",
    kind: "execute",
    rawInput: { command: "npm test" },
  });
  const Dialog = createSessionRequestDialog(() => store);
  const onClose = vi.fn();
  render(<Dialog target={target} requestId={item.id} onClose={onClose} />);
  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(store.getState().pending).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "允许" }));
  expect(onClose).toHaveBeenCalledTimes(2);
  await expect(outcome).resolves.toMatchObject({ optionId: "yes" });
});
