import { act, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { useSessionStore } from "../../../helpers/foreground.ts";
import { useWorkbenchUiStore } from "../../../helpers/layout.ts";
import { createTestWorkspace } from "../../../helpers/workspace.ts";
import { SessionView } from "../../../../src/plugins/project/conversation/ui/SessionView.tsx";

const workspace = createTestWorkspace();

it("模型就绪前后保留问候、输入框和快捷入口，不插入准备横幅", () => {
  workspace.setState({ activePath: "D:/draft" });
  useWorkbenchUiStore.setState({ contextPath: "D:/draft" });
  useSessionStore.setState({ isDraftPreparing: true, isConnecting: true });
  render(<SessionView />);
  const hero = screen.getByTestId("draft-greeting-hero");
  const input = screen.getByRole("textbox", { name: "消息输入框" });
  const chip = screen.getByText("介绍这个项目");
  expect(screen.queryByText(/正在准备会话/)).not.toBeInTheDocument();
  input.focus();
  act(() => useSessionStore.setState({
    isDraftPreparing: false, isConnecting: false, activeSessionId: "ready",
    availableModels: [{ modelId: "a", name: "Alpha" }], currentModelId: "a",
  }));
  expect(screen.getByTestId("draft-greeting-hero")).toBe(hero);
  expect(screen.getByText("介绍这个项目")).toBe(chip);
  expect(input).toBeVisible();
  expect(input).toHaveFocus();
});
