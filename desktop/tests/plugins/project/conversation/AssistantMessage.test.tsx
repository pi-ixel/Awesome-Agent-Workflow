import type { AssistantMessageItem } from "../../../../src/plugins/project/types.ts";
/**
 * 助手消息渲染：Markdown + 代码块高亮 + 复制按钮（代码级与消息级）。
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AssistantMessage } from "../../../../src/plugins/project/conversation/ui/AssistantMessage.tsx";
import { useSessionStore } from "../../../helpers/foreground.ts";
import { createTestProjectWorkbench } from "../../../helpers/projectWorkbench.tsx";
import { createTestWorkspace } from "../../../helpers/workspace.ts";

const writeText = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});

function makeItem(
  overrides: Partial<AssistantMessageItem> = {},
): AssistantMessageItem {
  return {
    kind: "assistant",
    id: "a-1",
    text: "普通段落，包含 `行内代码`。",
    isStreaming: false,
    createdAt: "2026-10-26T10:00:00",
    ...overrides,
  };
}

describe("AssistantMessage", () => {
  it("渲染 Markdown 段落与行内代码", () => {
    render(<AssistantMessage item={makeItem()} />);
    expect(screen.queryByText("Agent")).not.toBeInTheDocument();
    expect(screen.getByText(/普通段落/)).toBeInTheDocument();
    expect(screen.getByText("行内代码")).toHaveClass("bg-inline-code");
  });

  it("回复操作栏与悬浮提示使用完整日期，缺少时间时留空", () => {
    const { container, rerender } = render(
      <AssistantMessage
        item={makeItem({ createdAt: "2024-01-02T03:04:05" })}
      />,
    );
    const reply = container.querySelector('[data-item-kind="assistant"]');
    expect(screen.getByText("2024-01-02 03:04")).toBeInTheDocument();
    expect(reply).toHaveAttribute("data-hint", "2024-01-02 03:04:05");
    rerender(<AssistantMessage item={makeItem({ createdAt: "" })} />);
    expect(container.querySelector("time")).toBeNull();
    expect(reply).not.toHaveAttribute("data-hint");
  });

  it("代码块带语言标签与复制按钮，复制写入剪贴板", async () => {
    render(
      <AssistantMessage
        item={makeItem({
          text: "示例：\n\n```ts\nconst answer = 42;\n```",
        })}
      />,
    );
    // ZCode 式语言标签:原始语言 token（示例文件名只用于解析头栏图标）
    expect(screen.getByText("ts")).toBeInTheDocument();
    // shiki 渲染出高亮 token
    expect(screen.getByText(/const/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "复制代码" }));
    expect(writeText).toHaveBeenCalledWith("const answer = 42;\n");
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });

  it("消息级复制写入完整 Markdown 源文本", async () => {
    render(<AssistantMessage item={makeItem()} />);
    await userEvent.click(screen.getByRole("button", { name: "复制消息" }));
    expect(writeText).toHaveBeenCalledWith("普通段落，包含 `行内代码`。");
  });

  it("流式中行内不再有「生成中」指示（正文直接流式渲染，对齐 ZCode）", () => {
    render(<AssistantMessage item={makeItem({ isStreaming: true })} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText("生成中…")).not.toBeInTheDocument();
  });

  it("V18 指定最后一条回复缺少必需游标时提示原因，不回退到整段分支", () => {
    const reply = makeItem({ messageId: "merged" });
    const workspace = createTestWorkspace();
    workspace.setState({ activePath: "D:/dev/fork" });
    const fixture = createTestProjectWorkbench({
      projects: { workspace },
      sessions: { forkSession: vi.fn() },
    });
    const previous = useSessionStore.getState();
    useSessionStore.setState({
      agentKey: "codeagent",
      activeSessionId: "source",
      supportsFork: true,
      supportsForkCursor: true,
      requiresReplyCursor: true,
      isBound: true,
      items: [reply],
      forkCursors: new Map(),
    });
    try {
      const view = render(<AssistantMessage item={reply} />, {
        wrapper: fixture.Wrapper,
      });
      const action = screen.getByRole("button", { name: "分支到新聊天" });
      expect(action).toBeDisabled();
      expect(action.getAttribute("data-hint")).toContain("无法定位");
      view.unmount();
    } finally {
      useSessionStore.setState({
        ...previous,
        requiresReplyCursor: previous.requiresReplyCursor,
      });
      fixture.dispose();
    }
  });

  it("忙闲与标题变化只更新分支操作，点击时才读当前标题，不重读历史正文", async () => {
    const readBody = vi.fn(() => "已完成的回复");
    const readTitle = vi.fn(() => "刚改过的标题");
    const trackedReply = (id: string): AssistantMessageItem => ({
      ...makeItem({ id }),
      get text() {
        return readBody();
      },
    });
    const intermediate = trackedReply("a-1");
    const reply = trackedReply("a-2");
    const workspacePath = "D:/dev/fork";
    const agentKey = "chrys";
    const sessionId = "source";
    const workspace = createTestWorkspace();
    workspace.setState({ activePath: workspacePath });
    const forkSession = vi.fn().mockResolvedValue(undefined);
    const fixture = createTestProjectWorkbench({
      projects: { workspace },
      sessions: { forkSession },
    });
    const previous = useSessionStore.getState();
    useSessionStore.setState({
      agentKey,
      activeSessionId: sessionId,
      sessions: [{ id: sessionId, title: "旧标题", updatedAt: null }],
      supportsFork: true,
      requiresReplyCursor: false,
      isBound: true,
      isAgentRunning: false,
      isAwaitingUser: false,
      items: [intermediate, reply],
    });
    const view = render(
      <>
        <AssistantMessage item={intermediate} showActions={false} />
        <AssistantMessage item={reply} />
      </>,
      { wrapper: fixture.Wrapper },
    );
    try {
      expect(readBody).toHaveBeenCalled();
      readBody.mockClear();
      const action = screen.getByRole("button", { name: "分支到新聊天" });
      expect(action).toBeEnabled();
      act(() => useSessionStore.setState({ isAgentRunning: true }));
      expect(action).toBeDisabled();
      act(() =>
        useSessionStore.setState({
          isAgentRunning: false,
          isAwaitingUser: true,
        }),
      );
      expect(action).toBeDisabled();
      act(() => useSessionStore.setState({ isAwaitingUser: false }));
      expect(action).toBeEnabled();
      act(() =>
        useSessionStore.setState({
          sessions: [
            {
              id: sessionId,
              get title() {
                return readTitle();
              },
              updatedAt: null,
            },
          ],
        }),
      );
      expect(readBody).not.toHaveBeenCalled();
      expect(readTitle).not.toHaveBeenCalled();
      fireEvent.click(action);
      expect(readTitle).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "确认分支" }));
      await waitFor(() =>
        expect(forkSession).toHaveBeenCalledExactlyOnceWith(
          { workspacePath, agentKey, sessionId },
          "刚改过的标题",
          reply.id,
          expect.any(Object),
        ),
      );
      expect(readBody).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      useSessionStore.setState({
        ...previous,
        requiresReplyCursor: previous.requiresReplyCursor,
      });
      fixture.dispose();
    }
  });

  it("在复制旁从指定旧回复分支，任何回合运行中均禁用", async () => {
    const reply = makeItem({ messageId: "agent-first" });
    const latest = makeItem({ id: "a-2", messageId: "agent-latest" });
    const workspacePath = "D:/dev/fork";
    const agentKey = "chrys";
    const sessionId = "source";
    const workspace = createTestWorkspace();
    workspace.setState({ activePath: workspacePath });
    const forkSession = vi.fn().mockResolvedValue(undefined);
    const fixture = createTestProjectWorkbench({
      projects: { workspace },
      sessions: { forkSession },
    });
    const previous = useSessionStore.getState();
    useSessionStore.setState({
      agentKey,
      activeSessionId: sessionId,
      supportsFork: true,
      supportsForkCursor: true,
      isBound: true,
      isAgentRunning: true,
      items: [reply, latest],
      forkCursors: new Map([
        ["agent-first", { id: "cursor-first", canFork: true }],
      ]),
    });
    try {
      const view = render(<AssistantMessage item={reply} />, {
        wrapper: fixture.Wrapper,
      });
      const action = screen.getByRole("button", { name: "分支到新聊天" });
      expect(
        screen.getByRole("button", { name: "复制消息" }).nextElementSibling,
      ).toBe(action);
      expect(action).toBeDisabled();
      act(() => useSessionStore.setState({ supportsForkCursor: false }));
      expect(screen.queryByRole("button", { name: "分支到新聊天" })).toBeNull();
      act(() => useSessionStore.setState({ supportsForkCursor: true }));
      act(() => useSessionStore.setState({ isAgentRunning: false }));
      const confirmedAction = screen.getByRole("button", {
        name: "分支到新聊天",
      });
      fireEvent.click(confirmedAction);
      expect(
        screen.getByText("新聊天将继承截至这条回复的历史。"),
      ).toBeInTheDocument();
      expect(forkSession).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "取消" }));
      expect(forkSession).not.toHaveBeenCalled();
      fireEvent.click(confirmedAction);
      fireEvent.click(screen.getByRole("button", { name: "确认分支" }));
      await waitFor(() =>
        expect(forkSession).toHaveBeenCalledExactlyOnceWith(
          { workspacePath, agentKey, sessionId },
          "",
          reply.id,
          expect.any(Object),
        ),
      );
      view.unmount();
    } finally {
      useSessionStore.setState(previous);
      fixture.dispose();
    }
  });
});
