import { getByHint, queryByHint } from "../../../helpers/hintQueries.ts";
import { useWorkbenchUiStore } from "../../../helpers/layout.ts";
import { testComposer } from "../../../helpers/composer.ts";
import { useRegisteredSnapshot } from "../../../../src/shared/state/useRegisteredSnapshot.ts";
import {
  useSessionStore,
  useRuntimeStatusStore,
} from "../../../helpers/foreground.ts";
/**
 * 输入区交互：Enter 发送 / Shift+Enter 换行 / IME 组词 / 运行中变「停止」；
 * 悬浮形态（面板圆角、透明输入行、下行元信息条）见「悬浮形态」组。
 */
import {
  act,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PropsWithChildren } from "react";
import { createStore } from "zustand";
import type { ReadonlySnapshot } from "../../../../src/shared/state/readonlySnapshot.ts";
import {
  ConversationDocumentContext,
  type FileCandidates,
} from "../../../../src/plugins/project/conversation/ui/documentView.ts";
import { decodeAnnotationMessage } from "../../../../src/plugins/project/composer/annotationMessage.ts";
import { WORKSPACE_FILE_MIME } from "../../../../src/shared/workspaceFileReference.ts";
import type { ContextType } from "react";
import type { SkillCatalog } from "../../../../src/plugins/host/types.ts";
import type { SkillsService } from "../../../../src/plugins/skills/service.ts";
import type { ProjectSlashEntry } from "../../../../src/plugins/project/ui/extension.ts";
import { slashSkillCatalog } from "../../../../src/plugins/skills/sources/slashSkillCatalog.ts";
import {
  createTestSkills,
  skillsWorkbenchFixture,
} from "../../../helpers/skills.tsx";
import {
  createTestProjectPreferences,
  projectPreferencesWrapper,
} from "../../../helpers/projectPreferences.tsx";

const openDiagnostics = vi.fn();

import {
  ChatInput,
  type ChatInputProps,
} from "../../../../src/plugins/project/conversation/ui/ChatInput.tsx";
import { createAnnotationDraftStore } from "../../../../src/plugins/project/composer/annotationDraftStore.ts";
import { webviewStorage } from "../../../../src/plugins/host/storage/storage.ts";
import {
  draftScopeKey,
  readDraft,
  writeDraft,
} from "../../../../src/plugins/project/composer/draftStore.ts";
import { notifyDraftSelected } from "../../../../src/plugins/project/composer/runtimeDraft.ts";

const projectPreferences = createTestProjectPreferences();
const PreferencesWrapper = projectPreferencesWrapper(projectPreferences);

function setup(
  options: {
    isAgentRunning?: boolean;
    skills?: ReturnType<typeof skillsWorkbenchFixture>;
    openDiagnostics?: () => void;
    documentsWorkbench?: ReturnType<typeof createTestProjectWorkbench>;
    fileCandidates?: ReadonlySnapshot<FileCandidates | undefined>;
    fileCandidateProjects?: readonly string[];
    resolveSlashSkills?: SkillsService["resolveSlashSkills"];
    skillWorkspace?: string | null;
    extensionEntries?: readonly ProjectSlashEntry[];
    extensionGroup?: string;
    fileContext?: ContextType<typeof ConversationDocumentContext>;
    draftOwner?: string;
  } = {},
) {
  const onSend = vi.fn<ChatInputProps["onSend"]>();
  const onEnqueue = vi.fn<ChatInputProps["onEnqueue"]>();
  const onSteer = vi.fn<NonNullable<ChatInputProps["onSteer"]>>();
  const onCancel = vi.fn();
  const Workbench =
    options.skills?.Wrapper ?? options.documentsWorkbench?.Wrapper;
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <PreferencesWrapper>
        <ConversationDocumentContext.Provider value={options.fileContext}>
          {Workbench ? <Workbench>{children}</Workbench> : children}
        </ConversationDocumentContext.Provider>
      </PreferencesWrapper>
    );
  }
  function TestInput() {
    const skillCandidates = useRegisteredSnapshot(
      options.skills?.candidates,
      (state) => state,
    );
    const fileCandidates = useRegisteredSnapshot(
      options.fileCandidates,
      (state) => state,
    );
    return (
      <ChatInput
        fileCandidates={fileCandidates}
        fileCandidateProjects={options.fileCandidateProjects}
        skillCandidates={skillCandidates}
        resolveSlashSkills={options.resolveSlashSkills}
        skillWorkspace={options.skillWorkspace}
        openDiagnostics={options.openDiagnostics}
        extensionEntries={options.extensionEntries}
        extensionGroup={options.extensionGroup}
        draftOwner={options.draftOwner}
        isAgentRunning={options.isAgentRunning ?? false}
        onSend={onSend}
        onEnqueue={onEnqueue}
        onSteer={onSteer}
        onCancel={onCancel}
      />
    );
  }
  const view = render(<TestInput />, { wrapper: Wrapper });
  return { onSend, onEnqueue, onSteer, onCancel, unmount: view.unmount };
}

function getTextarea(): HTMLTextAreaElement {
  return screen.getByLabelText("消息输入框");
}

// 草稿/输入历史现在按（工作区 × 会话）持久化到 localStorage：
// 不清仓会让前一个用例的草稿被下一个用例恢复，破坏 @ 触发等前置条件
beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  // 引导能力与轮次状态由个别用例注入，收口避免影响其他用例。
  useSessionStore.setState({ supportsSteer: false, turnState: "idle" });
});

describe("ChatInput", () => {
  it("Enter 发送并清空草稿", async () => {
    const { onSend } = setup();
    await userEvent.type(getTextarea(), "帮我跑下测试{Enter}");
    expect(onSend).toHaveBeenCalledWith("帮我跑下测试");
    expect(getTextarea()).toHaveValue("");
  });

  it("Shift+Enter 换行而不发送", async () => {
    const { onSend } = setup();
    await userEvent.type(getTextarea(), "第一行{Shift>}{Enter}{/Shift}第二行");
    expect(onSend).not.toHaveBeenCalled();
    expect(getTextarea()).toHaveValue("第一行\n第二行");
  });

  it("输入法组词中的 Enter 不发送", () => {
    const { onSend } = setup();
    const textarea = getTextarea();
    fireEvent.change(textarea, { target: { value: "拼字中" } });
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("拼字中");
  });

  it("空输入（纯空白）禁用发送", async () => {
    const { onSend } = setup();
    const sendButton = screen.getByRole("button", { name: "发送" });
    expect(sendButton).toBeDisabled();
    await userEvent.type(getTextarea(), "   ");
    expect(sendButton).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("运行中：无草稿=停止钮；有草稿=发送（入队）钮，Enter 入队不发送", async () => {
    const { onSend, onEnqueue, onCancel } = setup({ isAgentRunning: true });
    // 无草稿：停止钮（发送钮不出现）
    expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "加入队列" }),
    ).not.toBeInTheDocument();

    // 打字后：切换为「加入队列」发送钮，Enter 入队（不直接发送）
    await userEvent.type(getTextarea(), "排队消息{Enter}");
    expect(onEnqueue).toHaveBeenCalledWith("排队消息");
    expect(onSend).not.toHaveBeenCalled();
    expect(getTextarea()).toHaveValue("");

    // 草稿清空后回到停止钮，点击触发取消
    expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("运行中排队模式：Ctrl+Enter 立即发送，作为独立的一轮发出；Enter 仍加入队列", async () => {
    useSessionStore.setState({ supportsSteer: true, turnState: "running" });
    const { onSend, onEnqueue, onSteer } = setup({ isAgentRunning: true });
    await userEvent.type(getTextarea(), "马上处理{Control>}{Enter}{/Control}");
    // 与「立即发送」按钮入口一致：不标「补充」。
    expect(onSteer).toHaveBeenCalledWith("马上处理", undefined, {
      sendNow: true,
    });
    expect(onEnqueue).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(getTextarea()).toHaveValue("");
    await userEvent.type(getTextarea(), "稍后处理{Enter}");
    expect(onEnqueue).toHaveBeenCalledWith("稍后处理");
    expect(onSteer).toHaveBeenCalledTimes(1);
  });

  it("点击发送按钮仍是加入队列，不会被当成立即发送", async () => {
    useSessionStore.setState({ supportsSteer: true, turnState: "running" });
    const { onEnqueue, onSteer } = setup({ isAgentRunning: true });
    await userEvent.type(getTextarea(), "排队消息");
    await userEvent.click(screen.getByRole("button", { name: "加入队列" }));
    expect(onEnqueue).toHaveBeenCalledWith("排队消息");
    expect(onSteer).not.toHaveBeenCalled();
  });

  it("Agent 不支持引导时，Ctrl+Enter 与 Enter 一样加入队列", async () => {
    useSessionStore.setState({ turnState: "running" });
    const { onEnqueue, onSteer } = setup({ isAgentRunning: true });
    await userEvent.type(getTextarea(), "排队消息{Control>}{Enter}{/Control}");
    expect(onEnqueue).toHaveBeenCalledWith("排队消息");
    expect(onSteer).not.toHaveBeenCalled();
  });
});

describe("ChatInput 悬浮形态", () => {
  afterEach(() => {
    // 模型 / 审批模式元信息是本组注入的，收口避免影响其他用例
    useSessionStore.setState({ modelLabel: null, approvalMode: null });
    useRuntimeStatusStore.getState().reset();
  });

  it("模型标识：runtime 模型名优先，回落 sessionStore 的 profile id；短格式与占位 —", () => {
    useSessionStore.setState({
      modelLabel: "0123456789abcdef0123456789abcdef",
    });
    const { rerender } = render(
      <ChatInput
        isAgentRunning={false}
        onSend={vi.fn()}
        onEnqueue={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    // runtime 无模型信息：回落 sessionStore 的 modelLabel（裸 hash 截 12 位）
    expect(getByHint(document.body, /0123456789abcdef/)).toHaveTextContent(
      "0123456789ab",
    );

    // runtimeDetails 带模型名时优先于 profile id
    useRuntimeStatusStore.getState().handleSessionEvent({
      type: "agent_runtime",
      sessionId: "s-test",
      runtime: {
        modelProfileId: "glm-max",
        modelName: "glm-5.3-flash",
        modelProvider: "zhipu",
      },
    });
    rerender(
      <ChatInput
        isAgentRunning={false}
        onSend={vi.fn()}
        onEnqueue={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(getByHint(document.body, /glm-5/)).toHaveTextContent("glm-5.3-flash");

    // 两处都无模型时占位 —
    useSessionStore.setState({ modelLabel: null });
    useRuntimeStatusStore.getState().reset();
    rerender(
      <ChatInput
        isAgentRunning={false}
        onSend={vi.fn()}
        onEnqueue={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("卡片顶部一行排在排队消息上面，排队消息紧挨输入框", () => {
    render(
      <ChatInput
        header={<div data-testid="composer-header" />}
        queue={<section data-testid="composer-queue" />}
        isAgentRunning={false}
        onSend={vi.fn()}
        onEnqueue={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const header = screen.getByTestId("composer-header");
    const queue = screen.getByTestId("composer-queue");
    expect(header.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(queue.compareDocumentPosition(getTextarea()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("仅显示 AAW 审批策略，不展示 Agent 模式徽标", () => {
    useSessionStore.setState({
      approvalMode: { id: "manual", name: "手动审批" },
    });
    render(
      <ChatInput
        isAgentRunning={false}
        onSend={vi.fn()}
        onEnqueue={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(queryByHint(document.body, "审批模式")).toBeNull();
    expect(screen.queryByText("手动审批")).toBeNull();
    expect(
      screen.getByRole("button", { name: "审批默认模式" }),
    ).toBeInTheDocument();
  });

  it("发送为圆角主钮：空输入禁用、填写后可用并发出", async () => {
    const onSend = vi.fn();
    render(
      <ChatInput
        isAgentRunning={false}
        onSend={onSend}
        onEnqueue={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const sendButton = screen.getByRole("button", { name: "发送" });
    expect(sendButton).toHaveClass(
      "rounded-control",
      "bg-brand",
      "text-foreground-inverse",
    );
    expect(sendButton).toHaveAttribute("data-icon-button-size", "standard");
    expect(sendButton.querySelector("svg")).toHaveClass("ui-icon-16");
    expect(sendButton.querySelector("svg")).toHaveAttribute("stroke-width", "2");
    expect(sendButton).toBeDisabled();
    await userEvent.type(getTextarea(), "悬浮输入");
    expect(sendButton).toBeEnabled();
    await userEvent.click(sendButton);
    expect(onSend).toHaveBeenCalledWith("悬浮输入");
  });

  it("运行中停止钮为 ZCode 式次级钮", () => {
    render(
      <ChatInput
        isAgentRunning={true}
        onSend={vi.fn()}
        onEnqueue={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "停止" })).toHaveClass(
      "rounded-control",
      "bg-raised",
    );
  });

  it("附件占位已移除：功能接入前不留可点却无动作的图标", () => {
    render(
      <ChatInput
        isAgentRunning={false}
        onSend={vi.fn()}
        onEnqueue={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText(/附件/)).not.toBeInTheDocument();
    expect(queryByHint(document.body, /附件/)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------- 输入历史 / @ 提及
import { createTestWorkspace } from "../../../helpers/workspace.ts";
const useWorkspaceStore = createTestWorkspace();
import type { DocumentFileHost } from "../../../../src/plugins/host/types.ts";
import { documentFileHost } from "../../../helpers/documents.ts";
import { createTestDocuments } from "../../../helpers/documents.ts";
import { formatRemoteProjectPath } from "../../../../src/shared/panelPaths.ts";
import { createTestProjectWorkbench } from "../../../helpers/projectWorkbench.tsx";

const listWorkspaceFiles = vi.fn<DocumentFileHost["listWorkspaceFiles"]>();

describe("ChatInput 编辑器自动引用", () => {
  const focus = {
    docId: "doc",
    path: "src/File.java",
    version: 8,
    cursor: { line: 1, column: 3 },
    selection: {
      from: { line: 1, column: 0 },
      to: { line: 1, column: 3 },
      text: " x ",
    },
  };
  const owner = (isAgentRunning = false) => {
    useWorkspaceStore.setState({ activePath: "D:/example" });
    useSessionStore.setState({ agentKey: "agent", activeSessionId: "one" });
    const verify = vi.fn(() => Promise.resolve(true));
    let selected = focus;
    let token = {};
    const alternateToken = {};
    const read = vi.fn(() => ({ ...selected, before: "不发送", after: "不发送" }));
    const listeners = new Set<() => void>();
    let quote: (() => boolean) | undefined;
    const editorContext = {
      onQuote(handler: () => boolean) {
        quote = handler;
        return () => { quote = undefined; };
      },
      verify, read,
      selectionToken: (project: string) => project === "D:/other" ? alternateToken : token,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
    const select = (next = focus, explicit = true) => {
      token = {};
      selected = next;
      listeners.forEach((notify) => notify());
      if (explicit) quote?.();
    };
    const fileContext = { fileReferences: { ...documentFileHost, editorContext } };
    const output = setup({ fileContext, isAgentRunning });
    act(() => select(focus, false));
    expect(screen.queryByLabelText("移除本次编辑器引用")).toBeNull();
    act(() => select());
    return { ...output, verify, select };
  };
  afterEach(() => {
    act(() => {
      useWorkspaceStore.setState({ activePath: null });
      useSessionStore.setState({ agentKey: undefined, activeSessionId: null });
    });
  });
  it("普通选区不带入聊天，发送成功后清除主动引用，下一条消息不重复发送原选区", async () => {
    const { onSend } = owner();
    await userEvent.type(getTextarea(), "一次{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect(screen.queryByLabelText("移除本次编辑器引用")).toBeNull();
    await userEvent.type(getTextarea(), "二次{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenLastCalledWith("二次"));
  });
  it("拒绝或抛错保留引用，成功入队后可以重新选择完全相同的代码", async () => {
    const { onEnqueue, select } = owner(true);
    onEnqueue.mockReturnValueOnce(false).mockImplementationOnce(() => { throw new Error("拒绝"); });
    await userEvent.type(getTextarea(), "排队");
    for (const count of [1, 2]) {
      await userEvent.type(getTextarea(), "{Enter}");
      await waitFor(() => expect(onEnqueue).toHaveBeenCalledTimes(count));
      expect(getTextarea()).toHaveValue("排队");
      expect(screen.getByLabelText("移除本次编辑器引用")).toBeTruthy();
    }
    await userEvent.type(getTextarea(), "{Enter}");
    await waitFor(() => expect(onEnqueue).toHaveBeenCalledTimes(3));
    expect(screen.queryByLabelText("移除本次编辑器引用")).toBeNull();
    act(() => select());
    await userEvent.type(getTextarea(), "再次{Enter}");
    await waitFor(() => expect(onEnqueue).toHaveBeenLastCalledWith("再次", undefined, {
      editorContext: { version: 1, references: [focus] },
    }));
  });
  it("发送过程中新增的选区仍可随下一条消息发送", async () => {
    const { onSend, select } = owner();
    const next = { ...focus, path: "next.java", docId: "next" };
    onSend.mockImplementationOnce(() => { select(next); });
    await userEvent.type(getTextarea(), "首次{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect(screen.getByLabelText("移除本次编辑器引用")).toBeTruthy();
    await userEvent.type(getTextarea(), "后续{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenLastCalledWith("后续", undefined, {
      editorContext: { version: 1, references: [next] },
    }));
  });
  it("切换项目不会屏蔽另一项目的引用，也不会复活已经发送的旧引用", async () => {
    const { onSend, select } = owner();
    await userEvent.type(getTextarea(), "首次{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    act(() => useWorkspaceStore.setState({ activePath: "D:/other" }));
    expect(screen.queryByLabelText("移除本次编辑器引用")).toBeNull();
    act(() => select());
    expect(screen.getByLabelText("移除本次编辑器引用")).toBeVisible();
    await userEvent.type(getTextarea(), "另一项目{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText("移除本次编辑器引用")).toBeNull();
    act(() => useWorkspaceStore.setState({ activePath: "D:/example" }));
    expect(screen.queryByLabelText("移除本次编辑器引用")).toBeNull();
  });
  it("移除后普通发送不会复活旧选区，重新选择后可引用且历史不混入源码", async () => {
    const { onSend, verify, select } = owner();
    const remove = screen.getByRole("button", { name: "移除本次编辑器引用" });
    expect(verify).not.toHaveBeenCalled();
    fireEvent.click(remove);
    await userEvent.type(getTextarea(), "一次{Enter}");
    expect(onSend).toHaveBeenCalledWith("一次");
    expect(screen.queryByLabelText("移除本次编辑器引用")).toBeNull();
    await userEvent.type(getTextarea(), "你好{Enter}");
    expect(onSend).toHaveBeenLastCalledWith("你好");
    expect(verify).not.toHaveBeenCalled();
    act(() => select());
    await userEvent.type(getTextarea(), "二次{Enter}");
    expect(verify).toHaveBeenCalledWith("D:/example", "agent", focus);
    await waitFor(() => expect(onSend).toHaveBeenLastCalledWith("二次", undefined, {
      editorContext: { version: 1, references: [focus] },
    }));
    await userEvent.type(getTextarea(), "{ArrowUp}");
    expect(getTextarea()).toHaveValue("二次");
  });
  it("复核期间切换会话不会投递到新会话", async () => {
    const { onSend, verify } = owner();
    let complete!: (ok: boolean) => void;
    verify.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
    await userEvent.type(getTextarea(), "旧输入{Enter}");
    expect(verify).toHaveBeenCalledOnce();
    act(() => useSessionStore.setState({ activeSessionId: "two" }));
    await act(() => { complete(true); return Promise.resolve(); });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("未保存的手动模式先提醒，取消保留草稿，保存成功才发送", async () => {
    const project = formatRemoteProjectPath("fixture", "/repo");
    const path = project + "/A.java";
    useWorkspaceStore.setState({ activePath: project });
    useSessionStore.setState({ agentKey: "agent", activeSessionId: "one" });
    const documents = createTestDocuments();
    try {
      const { editor } = documents;
      editor.receive(path, "initial");
      editor.edit(path, "draft");
      const save = vi.spyOn(editor, "save").mockImplementation(() => {
        editor.receive(path, "draft");
        return Promise.resolve(true);
      });
      const { onSend } = setup({ fileContext: { fileReferences: documents } });
      await userEvent.type(getTextarea(), "检查{Enter}");
      expect(onSend).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "取消" }));
      expect(getTextarea()).toHaveValue("检查");
      expect(save).not.toHaveBeenCalled();
      await userEvent.type(getTextarea(), "{Enter}");
      await userEvent.click(screen.getByRole("button", { name: "保存后发送" }));
      expect(save).toHaveBeenCalledWith(path);
      expect(onSend).toHaveBeenCalledWith("检查");
    } finally {
      documents.dispose();
    }
  });
});

describe("ChatInput 输入历史", () => {
  it("空输入按 ↑ 回溯最近发送，↑↑ 再上一条，↓ 前进并回到空草稿", async () => {
    testComposer.history.setScope("reset-test");
    testComposer.history.setScope(null);
    const { onSend } = setup();
    const textarea = getTextarea();
    await userEvent.type(textarea, "第一条{Enter}");
    await userEvent.type(textarea, "第二条{Enter}");
    expect(onSend).toHaveBeenCalledTimes(2);

    await userEvent.type(textarea, "{ArrowUp}");
    expect(textarea).toHaveValue("第二条");
    await userEvent.type(textarea, "{ArrowUp}");
    expect(textarea).toHaveValue("第一条");
    await userEvent.type(textarea, "{ArrowDown}");
    expect(textarea).toHaveValue("第二条");
    await userEvent.type(textarea, "{ArrowDown}");
    // 退出浏览：回到起步时的草稿（空）
    expect(textarea).toHaveValue("");
  });

  it("非空输入且不在浏览态时 ↑ 不劫持（多行编辑自由移动光标）", async () => {
    const { onSend } = setup();
    const textarea = getTextarea();
    await userEvent.type(textarea, "多行内容不劫持");
    await userEvent.type(textarea, "{ArrowUp}");
    expect(textarea).toHaveValue("多行内容不劫持");
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("ChatInput @ 文件提及", () => {
  const fileCandidates = createStore<FileCandidates | undefined>(
    () => undefined,
  );
  let documents: ReturnType<typeof createTestDocuments>;
  beforeEach(() => {
    documents = createTestDocuments({
      ...documentFileHost,
      listWorkspaceFiles,
    });
    fileCandidates.setState(documents, true);
  });
  afterEach(() => {
    fileCandidates.setState(undefined, true);
    documents.dispose();
  });
  it("输入 @ 弹候选面板，Enter 插入 @路径 并关闭面板", async () => {
    useWorkspaceStore.setState({ activePath: "D:/dev/demo" });
    vi.mocked(listWorkspaceFiles).mockResolvedValue([
      "README.md",
      "src/app.ts",
    ]);
    setup({ fileCandidates });
    const textarea = getTextarea();
    await userEvent.type(textarea, "看 @rea");
    const option = await screen.findByRole("option", { name: /README/ });
    expect(option).toBeInTheDocument();

    await userEvent.type(textarea, "{Enter}");
    expect(textarea).toHaveValue("看 @README.md ");
    expect(
      screen.queryByRole("listbox", { name: "提及候选" }),
    ).not.toBeInTheDocument();
  });

  it("同名项目的文件候选按工作目录区分并插入所选项目的路径", async () => {
    const primary = "D:/one/demo";
    const secondary = "D:/other/demo";
    useWorkspaceStore.setState({ activePath: primary });
    listWorkspaceFiles.mockResolvedValue(["README.md"]);
    setup({ fileCandidates, fileCandidateProjects: [primary, secondary] });
    const textarea = getTextarea();
    await userEvent.type(textarea, "@");
    const options = await screen.findAllByRole("option", { name: /README/ });
    expect(screen.getByText(`demo · ${primary}`)).toBeInTheDocument();
    expect(screen.getByText(`demo · ${secondary}`)).toBeInTheDocument();
    await userEvent.click(options[1]!);
    expect(textarea).toHaveValue(`@${secondary}/README.md `);
  });

  it("文档服务重装时重新获取候选并忽略旧实例的迟到结果", async () => {
    useWorkspaceStore.setState({ activePath: "D:/dev/demo" });
    let finish!: (paths: readonly string[]) => void;
    listWorkspaceFiles.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    setup({ fileCandidates });
    await userEvent.type(getTextarea(), "@");
    await screen.findByText("正在读取文件列表…");
    const replacement = createTestDocuments({
      ...documentFileHost,
      listWorkspaceFiles: () => Promise.resolve(["new-instance.md"]),
    });
    try {
      act(() => {
        documents.dispose();
        fileCandidates.setState(replacement, true);
      });
      expect(
        await screen.findByRole("option", { name: /new-instance\.md/ }),
      ).toBeInTheDocument();
      await act(() => {
        finish(["retired-instance.md"]);
        return Promise.resolve();
      });
      expect(
        screen.queryByRole("option", { name: /retired-instance\.md/ }),
      ).toBeNull();
    } finally {
      act(() => fileCandidates.setState(undefined, true));
      replacement.dispose();
      finish([]);
    }
  });

  it("无匹配显示空态提示，Esc 关闭面板", async () => {
    useWorkspaceStore.setState({ activePath: "D:/dev/demo" });
    vi.mocked(listWorkspaceFiles).mockResolvedValue(["README.md"]);
    setup({ fileCandidates });
    const textarea = getTextarea();
    await userEvent.type(textarea, "@zzz");
    expect(
      await screen.findByText("没有匹配的文件或 skill"),
    ).toBeInTheDocument();
    await userEvent.type(textarea, "{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("面板内 ↑↓ 移动选中项（aria-selected 跟随）", async () => {
    useWorkspaceStore.setState({ activePath: "D:/dev/demo" });
    vi.mocked(listWorkspaceFiles).mockResolvedValue([
      "README.md",
      "src/app.ts",
      "docs/guide.md",
    ]);
    setup({ fileCandidates });
    const textarea = getTextarea();
    await userEvent.type(textarea, "@");
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    await userEvent.type(textarea, "{ArrowDown}");
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    await userEvent.type(textarea, "{ArrowUp}");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
  });
});

// ---------------------------------------------------------------- 草稿持久化（M1）
describe("ChatInput 草稿按（工作区 × 会话）持久化", () => {
  it("未发送的新会话按项目保留文字，切到历史会话或其他项目不串档", async () => {
    useSessionStore.setState({ activeSessionId: null });
    const view = setup();
    await userEvent.type(getTextarea(), "项目A未发送");
    act(() => useSessionStore.setState({ activeSessionId: "history" }));
    expect(getTextarea()).toHaveValue("");
    await userEvent.type(getTextarea(), "历史会话文字");
    act(() => {
      useWorkspaceStore.setState({ activePath: "D:/dev/other" });
      useSessionStore.setState({ activeSessionId: null });
    });
    expect(getTextarea()).toHaveValue("");
    await userEvent.type(getTextarea(), "项目B未发送");
    act(() => useWorkspaceStore.setState({ activePath: "D:/dev/demo" }));
    expect(getTextarea()).toHaveValue("项目A未发送");
    await userEvent.type(getTextarea(), "{Enter}");
    expect(view.onSend).toHaveBeenCalledWith("项目A未发送");
    act(() => useWorkspaceStore.setState({ activePath: "D:/dev/other" }));
    expect(getTextarea()).toHaveValue("项目B未发送");
    act(() => useWorkspaceStore.setState({ activePath: "D:/dev/demo" }));
    expect(getTextarea()).toHaveValue("");
  });

  beforeEach(() => {
    useWorkspaceStore.setState({ activePath: "D:/dev/demo" });
    useSessionStore.setState({ activeSessionId: "s-1" });
  });

  it("草稿落盘；重挂载恢复；发送后存稿清空", async () => {
    const first = setup();
    await userEvent.type(getTextarea(), "写到一半的");
    first.unmount();

    const second = setup();
    expect(getTextarea()).toHaveValue("写到一半的");
    await userEvent.type(getTextarea(), "{Enter}");
    expect(second.onSend).toHaveBeenCalledWith("写到一半的");
    expect(getTextarea()).toHaveValue("");
    second.unmount();

    // 发送即清存稿：再挂载不再恢复
    setup();
    expect(getTextarea()).toHaveValue("");
  });

  it("选择目标端草稿后同一输入框立即更新，不回写旧稿或自动发送", async () => {
    const view = setup();
    const key = draftScopeKey("D:/dev/demo", "s-1", useSessionStore.getState().agentKey);
    await userEvent.type(getTextarea(), "原稿");
    act(() => {
      writeDraft(key, "选中的稿");
      notifyDraftSelected({ text: { [key]: "选中的稿" }, images: {} });
    });
    expect(getTextarea()).toHaveValue("选中的稿");
    expect(view.onSend).not.toHaveBeenCalled();
    act(() => useSessionStore.setState({ activeSessionId: "s-2" }));
    expect(readDraft(key)).toBe("选中的稿");
    expect(getTextarea()).toHaveValue("");
  });

  it("切换会话档位：各会话草稿互不串档", async () => {
    const first = setup();
    await userEvent.type(getTextarea(), "会话一草稿");
    first.unmount();

    useSessionStore.setState({ activeSessionId: "s-2" });
    const second = setup();
    expect(getTextarea()).toHaveValue("");
    second.unmount();

    useSessionStore.setState({ activeSessionId: "s-1" });
    setup();
    expect(getTextarea()).toHaveValue("会话一草稿");
  });

  it("写明归在哪个对话的：背后换了会话、换了 Agent 都还在，别的对话看不到", async () => {
    const first = setup({ draftOwner: "main" });
    await userEvent.type(getTextarea(), "写到一半的");
    act(() =>
      useSessionStore.setState({ activeSessionId: "s-2", agentKey: "agent-b" }),
    );
    expect(getTextarea()).toHaveValue("写到一半的");
    first.unmount();

    const other = setup({ draftOwner: "m-1" });
    expect(getTextarea()).toHaveValue("");
    other.unmount();
    const plain = setup();
    expect(getTextarea()).toHaveValue("");
    plain.unmount();

    useSessionStore.setState({ activeSessionId: "s-3" });
    const again = setup({ draftOwner: "main" });
    expect(getTextarea()).toHaveValue("写到一半的");
    await userEvent.type(getTextarea(), "{Enter}");
    expect(again.onSend).toHaveBeenCalledWith("写到一半的");
    again.unmount();
    setup({ draftOwner: "main" });
    expect(getTextarea()).toHaveValue("");
  });

  it("以前跟着会话存的草稿，第一次打开时搬到对话名下", () => {
    const { agentKey } = useSessionStore.getState();
    const before = draftScopeKey("D:/dev/demo", "s-1", agentKey);
    writeDraft(before, "以前写的");
    setup({ draftOwner: "main" });
    expect(getTextarea()).toHaveValue("以前写的");
    expect(readDraft(before)).toBe("");
  });
});

// ---------------------------------------------------------------- Slash 命令面板（M6）

describe("ChatInput slash 命令面板", () => {
  let skills: ReturnType<typeof createTestSkills>;
  let skillWorkbench: ReturnType<typeof skillsWorkbenchFixture>;
  let documents: ReturnType<typeof createTestDocuments>;
  beforeEach(() => {
    skills = createTestSkills();
    skillWorkbench = skillsWorkbenchFixture(skills);
    skillWorkbench.workbench.navigation
      .getState()
      .openView("session", "D:/slash");
    documents = createTestDocuments({
      ...documentFileHost,
      listWorkspaceFiles,
    });
    useSessionStore.getState().clear();
    useWorkbenchUiStore.setState({
      overlay: null,
    });
    useRuntimeStatusStore.getState().reset();
  });
  afterEach(async () => {
    documents.dispose();
    skillWorkbench.dispose();
    await skills.dispose();
  });

  // 「工作流入口」分组与 /sr 向导定位随旧 workflow 状态模型退役（ADR 024：
  // 启动改由工作流面板的启动器承担），本组只覆盖命令与 Skills。
  it("行首 / 弹面板（命令/Skills 分组）；Enter 执行 /diagnostics 并移除 token", async () => {
    useRuntimeStatusStore.setState({
      runtime: {
        ...useRuntimeStatusStore.getState().runtime,
        skillNames: ["aaw-workflow"],
        skillInvocations: {
          "aaw-workflow": "请使用 skill「aaw-workflow」来处理这次任务",
        },
      },
    });
    setup({ skills: skillWorkbench, openDiagnostics });
    const textarea = getTextarea();
    await userEvent.type(textarea, "/");
    // 空查询：命令与 Skills 分组齐全
    const panel = await screen.findByRole("listbox", { name: "命令面板" });
    expect(panel.textContent).toContain("命令");
    expect(panel.textContent).toContain("Skills");
    act(skillWorkbench.release);
    expect(panel).not.toHaveTextContent("aaw-workflow");
    expect(panel).toHaveTextContent("命令");
    // 过滤到 diagnostics
    await userEvent.type(textarea, "dia");
    expect(panel).toHaveTextContent("/diagnostics");

    await userEvent.type(textarea, "{Enter}");
    // 诊断单独打开，不阻挡主窗口操作。
    expect(openDiagnostics).toHaveBeenCalled();
    expect(useWorkbenchUiStore.getState().overlay).not.toBe("settings");
    // action 执行后 /token 从草稿移除
    expect(textarea).toHaveValue("");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("扩展条目带图标时和技能行一样显示图标、名称前不加 /", async () => {
    function MarkIcon({ className }: { readonly className?: string }) {
      return <svg data-testid="extension-icon" className={className} />;
    }
    setup({
      extensionGroup: "工作流入口",
      extensionEntries: [
        { id: "wf", label: "AAW 轻量开发", description: "启动这个工作流", Icon: MarkIcon, run: vi.fn() },
        { id: "plain", label: "plain-entry", description: "没有图标", run: vi.fn() },
      ],
    });
    await userEvent.type(getTextarea(), "/");
    const panel = await screen.findByRole("listbox", { name: "命令面板" });
    const withIcon = within(panel).getByRole("option", { name: /AAW 轻量开发/ });
    expect(within(withIcon).getByTestId("extension-icon")).toBeInTheDocument();
    expect(withIcon).not.toHaveTextContent("/AAW 轻量开发");
    expect(within(panel).getByRole("option", { name: /plain-entry/ })).toHaveTextContent("/plain-entry");
  });

  describe("发送对象（ADR 039）", () => {
    function selectTarget(submit: ProjectSlashEntry["submit"]) {
      useWorkspaceStore.setState({ activePath: "D:/dev/demo" });
      useSessionStore.setState({ agentKey: "agent-a", activeSessionId: "s-1" });
      const run = vi.fn();
      const view = setup({
        extensionGroup: "工作流入口",
        extensionEntries: [{ id: "wf", label: "AAW 轻量开发", description: "启动", run, submit, placeholder: "本次需求，Enter 开始运行" }],
      });
      return { ...view, run };
    }

    it("选中后显示为输入框里的标签，Enter 把文字交给扩展而不是发给 Agent", async () => {
      const submit = vi.fn(() => Promise.resolve());
      const { onSend, run } = selectTarget(submit);
      const textarea = getTextarea();
      await userEvent.type(textarea, "/AAW");
      await userEvent.type(textarea, "{Enter}");
      expect(run).not.toHaveBeenCalled();
      expect(screen.getByTestId("composer-send-target")).toHaveTextContent("AAW 轻量开发");
      expect(textarea).toHaveAttribute("placeholder", "本次需求，Enter 开始运行");
      await userEvent.type(textarea, "给登录页加验证码{Enter}");
      await waitFor(() => expect(submit).toHaveBeenCalledWith({
        session: { workspacePath: "D:/dev/demo", agentKey: "agent-a", sessionId: "s-1" },
        text: "给登录页加验证码",
      }));
      expect(onSend).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByTestId("composer-send-target")).not.toBeInTheDocument());
      expect(textarea).toHaveValue("");
    });

    it("预填时可以一并放上发送对象；新会话建好后标签还在，换到别的会话就不带过去", async () => {
      const submit = vi.fn(() => Promise.resolve());
      selectTarget(submit);
      // 刚新建、还没建好的会话。
      act(() => useSessionStore.setState({ activeSessionId: null }));
      await waitFor(() => expect(getTextarea()).not.toBeDisabled());
      let accepted = true;
      act(() => { accepted = testComposer.prefill("上次的需求", [], { target: "missing" }); });
      expect(accepted).toBe(false);
      act(() => { testComposer.prefill("上次的需求", [], { target: "wf" }); });
      expect(getTextarea()).toHaveValue("上次的需求");
      expect(screen.getByTestId("composer-send-target")).toHaveTextContent("AAW 轻量开发");
      // 新会话刚建好：同一份草稿迁到它名下，标签留着。
      act(() => useSessionStore.setState({ activeSessionId: "s-new" }));
      expect(screen.getByTestId("composer-send-target")).toBeInTheDocument();
      act(() => useSessionStore.setState({ activeSessionId: "s-other" }));
      expect(screen.queryByTestId("composer-send-target")).not.toBeInTheDocument();
    });

    it("交接中输入框照常可用：这时按 Enter 排队，不直接发给 Agent", async () => {
      const { onSend, onEnqueue } = setup();
      act(() => useSessionStore.setState({ handoff: { text: "给登录页加验证码", label: "正在启动工作流…" } }));
      const textarea = getTextarea();
      expect(textarea).not.toBeDisabled();
      await userEvent.type(textarea, "顺便看下样式{Enter}");
      expect(onSend).not.toHaveBeenCalled();
      expect(onEnqueue).toHaveBeenCalledWith("顺便看下样式");
      act(() => useSessionStore.setState({ handoff: null }));
    });

    it("扩展拒绝时那句话和标签回到输入框，并显示原因；行首退格去掉标签", async () => {
      const submit = vi.fn(() => Promise.reject(new Error("没能开始：Agent 未配置")));
      selectTarget(submit);
      const textarea = getTextarea();
      await userEvent.type(textarea, "/AAW{Enter}");
      await userEvent.type(textarea, "做一件事{Enter}");
      expect(await screen.findByRole("alert")).toHaveTextContent("没能开始：Agent 未配置");
      expect(textarea).toHaveValue("做一件事");
      expect(screen.getByTestId("composer-send-target")).toBeInTheDocument();
      textarea.setSelectionRange(0, 0);
      await userEvent.keyboard("{Backspace}");
      expect(screen.queryByTestId("composer-send-target")).not.toBeInTheDocument();
      expect(textarea).toHaveValue("做一件事");
    });
  });

  it("行中 / 不触发；顿号行首归一触发", async () => {
    setup();
    const textarea = getTextarea();
    await userEvent.type(textarea, "看 /cl");
    expect(
      screen.queryByRole("listbox", { name: "命令面板" }),
    ).not.toBeInTheDocument();
    await userEvent.clear(textarea);
    await userEvent.type(textarea, "、");
    expect(
      await screen.findByRole("listbox", { name: "命令面板" }),
    ).toBeInTheDocument();
  });

  it("/clear 清空会话条目", async () => {
    useSessionStore.getState().beginTurn("待清空的消息");
    const fixture = createTestProjectWorkbench({
      conversation: { clear: () => useSessionStore.getState().clear() },
    });
    try {
      setup({ documentsWorkbench: fixture });
      await userEvent.type(getTextarea(), "/clear{Enter}");
      expect(useSessionStore.getState().items).toHaveLength(0);
    } finally {
      fixture.dispose();
    }
  });

  it("iCode 的技能候选保留会话来源，选中后显示引用并发送斜杠命令", async () => {
    useSessionStore.setState({ agentKey: JSON.stringify(["chrys"]) });
    useRuntimeStatusStore.setState({
      runtime: {
        ...useRuntimeStatusStore.getState().runtime,
        skillNames: ["aaw-workflow"],
        skillInvocations: {
          "aaw-workflow": "请使用 skill「aaw-workflow」来处理这次任务",
        },
      },
    });
    const listDescriptions = vi.fn(() =>
      Promise.resolve({
        descriptions: new Map([
          ["aaw-workflow", "从需求澄清开始，按阶段执行工作流"],
          ["local-only", "没有被本次会话上报"],
        ]),
      }),
    );
    const resolveSlashSkills = vi.fn(() => ({ listDescriptions }));
    const { onSend } = setup({
      skills: skillWorkbench,
      openDiagnostics,
      resolveSlashSkills,
      skillWorkspace: "D:/demo",
    });
    const textarea = getTextarea();
    await userEvent.type(textarea, "/aaw");
    const panel = await screen.findByRole("listbox", { name: "命令面板" });
    expect(panel).toHaveTextContent("Skills");
    expect(panel).toHaveTextContent("aaw-workflow");
    expect(
      await screen.findByText("从需求澄清开始，按阶段执行工作流"),
    ).toBeInTheDocument();
    expect(panel).not.toHaveTextContent("关联技能");
    expect(listDescriptions).toHaveBeenCalledWith("D:/demo");
    // 选中 skill 项：面板首项此时应为 skill（aaw 无静态命令命中）
    await userEvent.type(textarea, "{Enter}");
    const reference = screen.getByText("aaw-workflow", {
      exact: true,
    }).parentElement;
    expect(reference?.querySelector("svg")).toBeInTheDocument();
    expect(reference?.querySelector("button")).toBeNull();
    expect(reference?.querySelector(".bg-clip-text")).toBeInTheDocument();
    expect(textarea.value).toBe("");
    expect(resolveSlashSkills).toHaveBeenCalledWith("chrys");
    await userEvent.type(textarea, "{Backspace}");
    expect(
      screen.queryByText("aaw-workflow", { exact: true }),
    ).not.toBeInTheDocument();
    await userEvent.type(textarea, "/aaw{Enter}");
    await userEvent.type(textarea, "{Enter}");
    expect(onSend).toHaveBeenCalledWith("/aaw-workflow", undefined, {
      skillReferences: [
        { name: "aaw-workflow", command: "aaw-workflow", offset: 0 },
      ],
    });
  });

  it("CodeAgent 按本地文件列出技能，关联后显示图标并发送原生命令", async () => {
    const project = "D:/demo";
    const source = "D:/home/.cac/skills";
    const projectSource = project + "/.cac/skills";
    const otherSource = "D:/other/.cac/skills";
    const global = {
      name: "review",
      path: source + "/review",
      realPath: source + "/review",
      source,
      description: "全局检查",
      preview: "",
      kind: "directory" as const,
      revision: "r",
      isLink: false,
      status: "正常",
    };
    const catalog: SkillCatalog = {
      profile: null,
      profiles: [],
      trash: [],
      warnings: [],
      sources: [source, projectSource, otherSource].map((path) => ({
        path,
        label: ".cac",
        kind: "directory",
        enabled: true,
        canImport: true,
        project:
          path === source
            ? null
            : path === projectSource
              ? project
              : "D:/other",
      })),
      entries: [
        global,
        {
          ...global,
          path: projectSource + "/project-review",
          realPath: projectSource + "/project-review",
          source: projectSource,
          description: "项目检查",
        },
        {
          ...global,
          name: "alias",
          path: projectSource + "/alias",
          source: projectSource,
        },
        {
          ...global,
          name: "broken",
          path: source + "/broken",
          status: "YAML 格式错误",
        },
        {
          ...global,
          name: "other",
          path: otherSource + "/other",
          source: otherSource,
        },
      ],
    };
    const list = vi.fn((path: string | null) =>
      Promise.resolve(slashSkillCatalog(catalog, path)),
    );
    useWorkspaceStore.setState({ activePath: project });
    useSessionStore.setState({ agentKey: JSON.stringify(["codeagent"]) });
    useRuntimeStatusStore.setState({
      availableCommands: [
        "REVIEW",
        "project-review",
        "alias",
        "broken",
        "review-all",
      ].map((name) => ({
        name,
        description: null,
        inputHint: null,
      })),
    });
    const { onSend } = setup({
      resolveSlashSkills: () => ({ listCatalog: list }),
    });
    await userEvent.type(getTextarea(), "/rev");
    await screen.findByRole("option", { name: /项目检查/ });
    expect(screen.getByText("全局技能")).toBeInTheDocument();
    expect(screen.getByText("当前项目技能")).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByText("/review-all")).toBeInTheDocument();
    const textarea = getTextarea();
    await userEvent.clear(textarea);
    await userEvent.type(textarea, "后缀");
    textarea.setSelectionRange(0, 0);
    await userEvent.type(textarea, "/", { skipClick: true });
    await screen.findByText("项目检查");
    expect(
      screen.queryByText(/broken|\/alias|\/project-review/),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("other")).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("option", { name: /项目检查/ }));
    const reference = screen.getByText("review", { exact: true }).parentElement;
    expect(reference?.querySelector("svg")).toBeInTheDocument();
    expect(textarea).toHaveValue("后缀");
    expect(textarea.selectionStart).toBe(0);

    await userEvent.type(
      textarea,
      "检查这次改动{Shift>}{Enter}{/Shift}核对结果{Enter}",
      { skipClick: true },
    );
    expect(onSend).toHaveBeenCalledWith(
      "/REVIEW 检查这次改动\n核对结果后缀",
      undefined,
      {
        skillReferences: [
          {
            name: "review",
            command: "REVIEW",
            path: projectSource + "/project-review/SKILL.md",
            offset: 0,
          },
        ],
      },
    );
    expect(
      screen.queryByText("review", { exact: true }),
    ).not.toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith(project);
  });

  it("@ 多源：skill 名与文件同面板分组出现", async () => {
    useWorkspaceStore.setState({ activePath: "D:/dev/demo" });
    useRuntimeStatusStore.setState({
      runtime: {
        ...useRuntimeStatusStore.getState().runtime,
        skillNames: ["aaw-workflow"],
        skillInvocations: {
          "aaw-workflow": "请使用 skill「aaw-workflow」来处理这次任务",
        },
      },
    });
    vi.mocked(listWorkspaceFiles).mockResolvedValue(["aaw-config.ts"]);
    const fileCandidates = createStore<FileCandidates | undefined>(
      () => documents,
    );
    setup({ skills: skillWorkbench, fileCandidates });
    const textarea = getTextarea();
    await userEvent.type(textarea, "@aaw");
    const options = await screen.findAllByRole("option");
    const labels = options.map((option) => option.textContent ?? "");
    expect(labels.some((l) => l.includes("aaw-config.ts"))).toBe(true);
    expect(labels.some((l) => l.includes("aaw-workflow"))).toBe(true);
  });
});

// ---------------------------------------------------------------- 审批默认模式切换器（重构后）
describe("ChatInput 审批默认模式切换器", () => {
  beforeEach(() => {
    projectPreferences.setApprovalMode("ask");
  });

  it("芯片显示当前策略；菜单两项（无自动拒绝）即时切换", async () => {
    setup();
    expect(
      screen.getByRole("button", { name: "审批默认模式" }),
    ).toHaveTextContent("每次询问");
    await userEvent.click(screen.getByRole("button", { name: "审批默认模式" }));
    const menu = screen.getByRole("menu", { name: "审批默认模式" });
    // ZCode 式富行：标题 + 一句描述
    expect(menu).toHaveTextContent("每次询问");
    expect(menu).toHaveTextContent("收到权限请求时，由你确认。");
    expect(menu).toHaveTextContent("自动放行");
    expect(menu).toHaveTextContent("自动批准可放行的请求，其余仍询问。");
    // 「自动拒绝」已下线：菜单不再出现
    expect(menu).not.toHaveTextContent("自动拒绝");

    await userEvent.click(screen.getByRole("menuitemradio", { name: "自动放行" }));
    expect(projectPreferences.getState().approvalMode).toBe("auto-allow");
    expect(
      screen.queryByRole("menu", { name: "审批默认模式" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "审批默认模式" }),
    ).toHaveTextContent("自动放行");
  });
});

it("上键只读当前会话回放，切换后重置浏览，重开后仍可恢复", () => {
  useWorkspaceStore.setState({ activePath: "D:/history-project" });
  const item = (id: string, text: string) => ({
    kind: "user" as const,
    id,
    text,
    createdAt: "2026-11-04T00:00:00Z",
  });
  useSessionStore.setState({
    activeSessionId: "A",
    items: [item("a", "A历史")],
  });
  const view = setup();
  fireEvent.keyDown(getTextarea(), { key: "ArrowUp" });
  expect(getTextarea()).toHaveValue("A历史");
  act(() =>
    useSessionStore.setState({
      activeSessionId: "B",
      items: [item("b", "B历史")],
    }),
  );
  expect(getTextarea()).toHaveValue("");
  fireEvent.keyDown(getTextarea(), { key: "ArrowUp" });
  expect(getTextarea()).toHaveValue("B历史");
  view.unmount();
  testComposer.history.setScope("reset-test");
  testComposer.history.setScope(null);
  setup();
  fireEvent.change(getTextarea(), { target: { value: "" } });
  fireEvent.keyDown(getTextarea(), { key: "ArrowUp" });
  expect(getTextarea()).toHaveValue("B历史");
  act(() => useSessionStore.setState({ activeSessionId: null, items: [] }));
  expect(getTextarea()).toHaveValue("");
  fireEvent.keyDown(getTextarea(), { key: "ArrowUp" });
  expect(getTextarea()).toHaveValue("");
});

describe("图片粘贴和拖入", () => {
  afterEach(() => useSessionStore.setState({ supportsImages: false }));
  it("升级锁拒收消息后重新打开会话仍可编辑原文和截图", async () => {
    useWorkspaceStore.setState({ activePath: "D:/upgrade-draft" });
    useSessionStore.setState({ supportsImages: true, agentKey: "chrys", activeSessionId: "idle-update" });
    const first = setup();
    first.onSend.mockReturnValue(false);
    await act(async () => {});
    fireEvent.change(getTextarea(), { target: { value: "升级后再发送" } });
    fireEvent.paste(getTextarea(), {
      clipboardData: { files: [new File(["image"], "shot.png", { type: "image/png" })] },
    });
    await screen.findByRole("button", { name: "预览 shot.png" });
    fireEvent.keyDown(getTextarea(), { key: "Enter" });
    expect(first.onSend).toHaveBeenCalledOnce();
    first.unmount();
    const reopened = setup();
    expect(getTextarea()).toHaveValue("升级后再发送");
    await screen.findByRole("button", { name: "预览 shot.png" });
    expect(reopened.onSend).not.toHaveBeenCalled();
  });

  it("仅有图片时可以发送", async () => {
    useSessionStore.setState({ supportsImages: true });
    const { onSend } = setup();
    await act(async () => {});
    fireEvent.paste(getTextarea(), { clipboardData: { files: [new File(["image"], "shot.png", { type: "image/png" })] } });
    await screen.findByRole("button", { name: "预览 shot.png" });
    fireEvent.keyDown(getTextarea(), { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("", [expect.objectContaining({ type: "image", mimeType: "image/png" })]);
  });
  it("粘贴图片显示缩略图，随消息发送且清空附件", async () => {
    useSessionStore.setState({ supportsImages: true });
    const { onSend } = setup();
    await act(async () => {});
    expect(document.querySelector('input[type="file"]')).toBeNull();
    fireEvent.paste(getTextarea(), {
      clipboardData: {
        files: [new File(["image"], "shot.png", { type: "image/png" })],
      },
    });
    expect(
      await screen.findByRole("button", { name: "预览 shot.png" }),
    ).toBeInTheDocument();
    await userEvent.type(getTextarea(), "看看{Enter}");
    expect(onSend).toHaveBeenCalledWith("看看", [
      expect.objectContaining({ type: "image", mimeType: "image/png" }),
    ]);
    expect(screen.queryByRole("button", { name: "预览 shot.png" })).toBeNull();
  });
  it("不支持图片时粘贴明确提示，不添加附件", async () => {
    useSessionStore.setState({ supportsImages: false });
    setup();
    await act(async () => {});
    fireEvent.paste(getTextarea(), {
      clipboardData: {
        files: [new File(["image"], "shot.png", { type: "image/png" })],
      },
    });
    expect(
      await screen.findByText("当前 Agent 不支持图片"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "预览 shot.png" })).toBeNull();
  });
  it("拖入多图时保留上限内的图片，并可逐个移除", async () => {
    useSessionStore.setState({ supportsImages: true });
    setup();
    await act(async () => {});
    const files = Array.from(
      { length: 6 },
      (_, i) => new File(["image"], `${i}.png`, { type: "image/png" }),
    );
    fireEvent.drop(getTextarea(), { dataTransfer: { files } });
    expect(
      await screen.findByText(/每条消息最多添加 5 张图片/),
    ).toBeInTheDocument();
    await screen.findByRole("button", { name: "预览 1.png" });
    expect(screen.queryByRole("button", { name: "预览 5.png" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "移除 0.png" }));
    expect(screen.queryByRole("button", { name: "预览 0.png" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "预览 1.png" }),
    ).toBeInTheDocument();
  });
});

describe("文件和目录引用", () => {
  const project = "D:/compose-refs";
  const folder = { type: "directory", path: `${project}/src`, name: "src" };
  const pdf = `${project}/design notes.pdf`;
  const image = `${project}/preview.png`;
  function options(paths: readonly string[]) {
    const stat = vi.fn((path: string) => {
      if (path.endsWith("missing.txt"))
        return Promise.reject(new Error("路径不存在"));
      return Promise.resolve({
        path,
        name: path.split("/").at(-1) ?? path,
        directory: path === folder.path,
        symlink: false,
      });
    });
    const fileClipboard = {
      read: vi.fn(() =>
        Promise.resolve({ paths, reference: null as string | null }),
      ),
      write: vi.fn(() => Promise.resolve()),
      listenDrop: vi.fn(() => Promise.resolve(() => {})),
    };
    const showToast = vi.fn();
    const openPath = vi.fn(() => Promise.resolve(true));
    const fileContext = {
      showToast,
      openPath,
      fileReferences: {
        stat,
        fileClipboard,
        preview: vi.fn(() =>
          Promise.resolve({
            kind: "image" as const,
            content: "aW1hZ2U=",
            mime: "image/png",
            bytes: 5,
          }),
        ),
      },
    };
    return { fileContext, fileClipboard, showToast, openPath, stat };
  }
  const paste = () =>
    fireEvent.paste(getTextarea(), {
      clipboardData: { files: [], types: ["Files"], getData: () => "" },
    });

  it("系统多选保留文件目录和图片，部分失败仅提示一次，引用随消息发送", async () => {
    useWorkspaceStore.setState({ activePath: project });
    useSessionStore.setState({
      activeSessionId: "multi-files",
      agentKey: "chrys",
      supportsImages: true,
    });
    const { fileContext, showToast } = options([
      pdf,
      folder.path,
      image,
      `${project}/missing.txt`,
    ]);
    const { onSend } = setup({ fileContext });
    await act(async () => {});
    paste();
    await screen.findByRole("button", { name: "预览 preview.png" });
    await screen.findByRole("button", { name: "目录 src" });
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "已添加 3 项，1 项未添加（文件或目录不可访问）",
      }),
    );
    expect(getTextarea()).toHaveValue("");
    fireEvent.keyDown(getTextarea(), { key: "Enter" });
    expect(onSend).toHaveBeenCalledOnce();
    const [prompt, attachments] = onSend.mock.calls[0]!;
    expect(decodeAnnotationMessage(String(prompt))).toMatchObject({
      text: "",
      files: [{ path: pdf }, folder],
    });
    expect(attachments).toMatchObject([
      { type: "image", mimeType: "image/png" },
    ]);
    expect(screen.queryByLabelText("文件与目录引用")).toBeNull();
  });

  it("文件树拖入和复制粘贴去重，草稿重开后可继续编辑并排队", async () => {
    useWorkspaceStore.setState({ activePath: project });
    useSessionStore.setState({
      activeSessionId: "file-queue",
      agentKey: "chrys",
      supportsImages: false,
    });
    const { fileContext, fileClipboard } = options([]);
    fileClipboard.read.mockResolvedValue({
      paths: [],
      reference: JSON.stringify(folder),
    });
    const first = setup({ fileContext });
    await act(async () => {});
    const composer = getTextarea().closest(".composer-card");
    expect(composer).not.toBeNull();
    fireEvent.dragOver(getTextarea(), {
      dataTransfer: { types: [WORKSPACE_FILE_MIME] },
    });
    expect(composer).toHaveAttribute("data-file-drag-over");
    fireEvent.dragLeave(getTextarea(), { relatedTarget: document.body });
    expect(composer).not.toHaveAttribute("data-file-drag-over");
    fireEvent.dragOver(getTextarea(), {
      dataTransfer: { types: [WORKSPACE_FILE_MIME] },
    });
    fireEvent.drop(getTextarea(), {
      dataTransfer: {
        files: [],
        getData: (format: string) =>
          format === WORKSPACE_FILE_MIME ? JSON.stringify(folder) : "",
      },
    });
    expect(composer).not.toHaveAttribute("data-file-drag-over");
    await screen.findByRole("button", { name: "目录 src" });
    await act(async () => {
      paste();
      await Promise.resolve();
    });
    expect(screen.getAllByRole("button", { name: "目录 src" })).toHaveLength(1);
    first.unmount();
    const resumed = setup({ fileContext, isAgentRunning: true });
    await screen.findByRole("button", { name: "目录 src" });
    await userEvent.type(getTextarea(), "查看目录{Enter}");
    const [prompt] = resumed.onEnqueue.mock.calls[0]!;
    expect(decodeAnnotationMessage(String(prompt))).toMatchObject({
      text: "查看目录",
      files: [folder],
    });
  });

  it("SSH 会话拦截本机路径，在引用中使用远程原路径", async () => {
    const remote = "//aaw-remote/dev/workspace";
    useWorkspaceStore.setState({ activePath: remote });
    useSessionStore.setState({
      activeSessionId: "file-ssh",
      agentKey: "chrys",
      supportsImages: false,
    });
    const { fileContext, showToast } = options([pdf]);
    const { onSend } = setup({ fileContext });
    await act(async () => {});
    paste();
    await waitFor(() => expect(showToast).toHaveBeenCalledOnce());
    const remoteFile = {
      type: "file",
      path: `${remote}/remote.txt`,
      name: "remote.txt",
    };
    fireEvent.drop(getTextarea(), {
      dataTransfer: { files: [], getData: () => JSON.stringify(remoteFile) },
    });
    await screen.findByRole("button", { name: "文件 remote.txt" });
    fireEvent.keyDown(getTextarea(), { key: "Enter" });
    const [prompt] = onSend.mock.calls[0]!;
    expect(prompt).toContain('"path":"/workspace/remote.txt"');
    expect(decodeAnnotationMessage(String(prompt))?.files).toEqual([
      remoteFile,
    ]);
  });

  it("发送未确认后可取回引用，重开时标记已经删除的文件", async () => {
    useWorkspaceStore.setState({ activePath: project });
    useSessionStore.setState({
      activeSessionId: "file-failure",
      agentKey: "chrys",
      supportsImages: false,
    });
    const { fileContext, stat } = options([pdf]);
    const { onSend } = setup({ fileContext });
    await act(async () => {});
    paste();
    await screen.findByRole("button", { name: "文件 design notes.pdf" });
    fireEvent.keyDown(getTextarea(), { key: "Enter" });
    expect(onSend).toHaveBeenCalledOnce();
    stat.mockRejectedValue(new Error("文件已删除"));
    act(() => annotationDrafts.settle(onSend.mock.calls[0]![0], true));
    await userEvent.click(screen.getByRole("button", { name: "取回输入框" }));
    expect(
      await screen.findByRole("button", {
        name: "文件 design notes.pdf，路径不可用",
      }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "移除 design notes.pdf" }),
    );
    expect(screen.queryByLabelText("文件与目录引用")).toBeNull();
  });
});

it("新会话不导入旧版项目级草稿", async () => {
  const project = "D:/legacy-agent-draft";
  writeDraft(draftScopeKey(project, null), "旧版未发送文字");
  useWorkspaceStore.setState({ activePath: project });
  useSessionStore.setState({ agentKey: "agent-a", activeSessionId: null });
  setup();
  await act(async () => {});
  expect(getTextarea()).toHaveValue("");
});

it("取回图片和文字时保留已有草稿，会话切换隔离附件", async () => {
  useSessionStore.setState({
    supportsImages: true,
    activeSessionId: "image-a",
  });
  setup();
  await act(async () => {});
  await userEvent.type(getTextarea(), "已有草稿");
  act(() => {
    expect(
      testComposer.prefill("失败消息", [
        { type: "image", mimeType: "image/png", data: "aW1hZ2U=" },
      ]),
    ).toBe(true);
  });
  expect(getTextarea()).toHaveValue("已有草稿\n\n失败消息");
  expect(
    screen.getByRole("button", { name: "预览 图片 1" }),
  ).toBeInTheDocument();
  act(() => useSessionStore.setState({ activeSessionId: "image-b" }));
  expect(screen.queryByRole("button", { name: "预览 图片 1" })).toBeNull();
  act(() => useSessionStore.setState({ activeSessionId: "image-a" }));
  expect(
    screen.getByRole("button", { name: "预览 图片 1" }),
  ).toBeInTheDocument();
});

it("队列编辑只在草稿和附件为空时回填", async () => {
  useSessionStore.setState({
    supportsImages: true,
    activeSessionId: "queue-edit",
  });
  setup();
  await act(async () => {});
  await userEvent.type(getTextarea(), "现有草稿");
  act(() =>
    expect(testComposer.prefill("排队消息", [], { ifEmpty: true })).toBe(false),
  );
  expect(getTextarea()).toHaveValue("现有草稿");
  await userEvent.clear(getTextarea());
  act(() =>
    expect(
      testComposer.prefill(
        "",
        [{ type: "image", mimeType: "image/png", data: "aW1hZ2U=" }],
        { ifEmpty: true },
      ),
    ).toBe(true),
  );
  act(() =>
    expect(testComposer.prefill("排队消息", [], { ifEmpty: true })).toBe(false),
  );
  expect(getTextarea()).toHaveValue("");
});

it("草稿 A→B→A 保留文字图片和批注，等待和图片不兼容时可编辑但不发送", async () => {
  const project = "D:/switch-agent-composer";
  useWorkspaceStore.setState({ activePath: project });
  useSessionStore.setState({
    agentKey: "agent-a",
    activeSessionId: null,
    supportsImages: true,
  });
  const scope = draftScopeKey(project, null, "agent-a");
  const send = vi.fn();
  const props = {
    isAgentRunning: false,
    onSend: send,
    onEnqueue: vi.fn(),
    onCancel: vi.fn(),
  };
  const view = render(<ChatInput {...props} />);
  await act(async () => {});
  act(() => {
    testComposer.prefill("未发送文字", [
      { type: "image", mimeType: "image/png", data: "aW1hZ2U=" },
    ]);
    annotationDrafts.put(scope, [
      {
        id: "switch-comment",
        project,
        path: `${project}/a.md`,
        source: false,
        quote: "原文",
        prefix: "",
        suffix: "",
        offset: 0,
        revision: "r1",
        comment: "保留批注",
      },
    ]);
  });
  expect(
    screen.getByRole("button", { name: "预览 图片 1" }),
  ).toBeInTheDocument();
  act(() =>
    useSessionStore.setState({ agentKey: "agent-b", supportsImages: false }),
  );
  view.rerender(<ChatInput {...props} sendDisabled={true} />);
  expect(getTextarea()).toHaveValue("");
  expect(screen.queryByRole("button", { name: "预览 图片 1" })).toBeNull();
  fireEvent.change(getTextarea(), { target: { value: "B 的草稿" } });
  fireEvent.keyDown(getTextarea(), { key: "Enter" });
  expect(send).not.toHaveBeenCalled();
  view.rerender(<ChatInput {...props} sendDisabled={false} />);
  expect(
    annotationDrafts.getState().drafts[scope]?.annotations[0]?.comment,
  ).toBe("保留批注");
  act(() =>
    useSessionStore.setState({ agentKey: "agent-a", supportsImages: true }),
  );
  expect(getTextarea()).toHaveValue("未发送文字");
  expect(screen.getByRole("button", { name: "发送" })).toBeEnabled();
  expect(
    screen.getByRole("button", { name: "预览 图片 1" }),
  ).toBeInTheDocument();
  expect(readDraft(scope)).toBe("未发送文字");
  await waitFor(async () =>
    expect((await testComposer.imageDrafts.load())[scope]).toHaveLength(1),
  );
  const draftKeys = Object.keys(localStorage).filter(
    (key) => key.startsWith("aaw-desktop/draft/") && key.endsWith("/__new__"),
  );
  expect(draftKeys.sort()).toEqual([scope, draftScopeKey(project, null, "agent-b")].sort());
  view.unmount();
  render(<ChatInput {...props} />);
  expect(getTextarea()).toHaveValue("未发送文字");
  expect(
    await screen.findByRole("button", { name: "预览 图片 1" }),
  ).toBeInTheDocument();
});

const annotationOwner = createAnnotationDraftStore(webviewStorage);
const annotationDrafts = annotationOwner.service;
vi.mock(
  "../../../../src/plugins/project/ui/bindings/workspaceView.ts",
  async () => {
    const { workspaceViewFixture } =
      await import("../../../helpers/workspace.ts");
    return workspaceViewFixture(() => useWorkspaceStore);
  },
);

vi.mock(
  import("../../../../src/plugins/project/ui/bindings/annotationDraftView.ts"),
  async (original) => ({
    ...(await original()),
    useAnnotationDraftService: () => annotationOwner.composer,
  }),
);

vi.mock(
  "../../../../src/plugins/project/ui/bindings/conversationView.ts",
  async () => {
    const { conversationViewFixture } =
      await import("../../../helpers/foreground.ts");
    return conversationViewFixture();
  },
);

vi.mock(
  "../../../../src/plugins/project/ui/bindings/composerView.ts",
  async () => {
    const { testComposer } = await import("../../../helpers/composer.ts");
    return { useProjectComposer: () => testComposer };
  },
);

vi.mock(
  import("../../../../src/plugins/workbench/ui/bindings/layoutView.ts"),
  async (original) => {
    const { layoutViewFixture } = await import("../../../helpers/layout.ts");
    return { ...(await original()), ...layoutViewFixture() };
  },
);


it("按设置直接引导，发送区不显示提示、模式选择或首次确认", async () => {
  projectPreferences.setAgentInteraction("codeagent", "steer");
  useSessionStore.setState({ supportsSteer: true, steerAgentId: "codeagent", activeSessionId: "steer-ui", turnState: "running", isAwaitingUser: false });
  const steer = vi.fn(() => true);
  const enqueue = vi.fn();
  render(<ChatInput isAgentRunning onSend={vi.fn()} onEnqueue={enqueue} onCancel={vi.fn()} onSteer={steer} />, { wrapper: PreferencesWrapper });
  const input = screen.getByRole("textbox", { name: "消息输入框" });
  await userEvent.type(input, "第一条补充{Enter}");
  await userEvent.type(input, "第二条补充");
  await userEvent.click(screen.getByRole("button", { name: "发送" }));
  expect(steer.mock.calls).toEqual([["第一条补充"], ["第二条补充"]]);
  expect(enqueue).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "交互行为" })).not.toBeInTheDocument();
  expect(screen.queryByText(/会中断当前执行/)).not.toBeInTheDocument();
});

it("等待审批时禁用引导提交", async () => {
  projectPreferences.setAgentInteraction("codeagent", "steer");
  useSessionStore.setState({ supportsSteer: true, steerAgentId: "codeagent", activeSessionId: "steer-ui", turnState: "running", isAwaitingUser: true });
  const steer = vi.fn();
  render(<ChatInput isAgentRunning onSend={vi.fn()} onEnqueue={vi.fn()} onCancel={vi.fn()} onSteer={steer} />, { wrapper: PreferencesWrapper });
  await userEvent.type(screen.getByRole("textbox", { name: "消息输入框" }), "等待{Enter}");
  expect(steer).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "消息输入框" })).toHaveValue("等待");
});

it("会话未取得 ID 时可提交补充，审批中断后保留队列", async () => {
  useWorkspaceStore.setState({ activePath: "D:/new-steer-session" });
  useSessionStore.setState({
    supportsSteer: true, steerAgentId: "codeagent", agentKey: "codeagent",
    activeSessionId: null, turnState: "running", isAwaitingUser: false,
    isConnecting: false, queuedPrompts: [], activeSteerIds: [],
  });
  projectPreferences.setAgentInteraction("codeagent", "steer");
  const onSteer = vi.fn(() => true);
  const onEnqueue = vi.fn();
  const input = render(
    <ChatInput isAgentRunning onSend={vi.fn()} onEnqueue={onEnqueue} onCancel={vi.fn()} onSteer={onSteer} />,
    { wrapper: PreferencesWrapper },
  );
  try {
    await userEvent.type(getTextarea(), "补充{Enter}");
    expect(onSteer).toHaveBeenCalledExactlyOnceWith("补充");
    expect(onEnqueue).not.toHaveBeenCalled();
    expect(getTextarea()).toHaveValue("");
    act(() => useSessionStore.setState({
      isAwaitingUser: true,
      queuedPrompts: [{ id: "approval", text: "补充", attachments: [], steerDelivery: "pending", steerQuiet: true }],
    }));
    expect(getTextarea()).toHaveValue("");
    expect(useSessionStore.getState().queuedPrompts).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "发送" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  } finally {
    input.unmount();
    useSessionStore.setState({ queuedPrompts: [], activeSteerIds: [], isAwaitingUser: false });
  }
});

it("引导投递结果未知时保留原有草稿，且不回填、不提示或重发", async () => {
  const project = "D:/steer-recovery";
  useWorkspaceStore.setState({ activePath: project });
  useSessionStore.setState({
    activeSessionId: "recover",
    agentKey: "codeagent",
    supportsImages: true,
    isAwaitingUser: false,
    queuedPrompts: [],
    activeSteerIds: [],
    isConnecting: false,
    steerPhase: "cancelling",
  });
  projectPreferences.setAgentInteraction("codeagent", "steer");
  const onSend = vi.fn();
  const mount = () => render(
    <ChatInput isAgentRunning={false} onSend={onSend} onEnqueue={vi.fn()} onCancel={vi.fn()} onSteer={vi.fn()} />,
    { wrapper: PreferencesWrapper },
  );
  let input = mount();
  try {
    await userEvent.type(getTextarea(), "现有内容");
    act(() => useSessionStore.setState({
      queuedPrompts: [{
        id: "recovered",
        text: "未确认的补充",
        attachments: [{ type: "image", mimeType: "image/png", data: "abc" }],
        steerDelivery: "unknown",
      }],
      activeSteerIds: ["recovered"],
    }));
    expect(getTextarea()).toHaveValue("现有内容");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/正在保存引导|等待当前轮停止|稍后发送引导/)).not.toBeInTheDocument();
    act(() => useSessionStore.setState({ activeSteerIds: [], steerPhase: undefined }));
    expect(getTextarea()).toHaveValue("现有内容");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "图片 1" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    input.unmount();
    input = mount();
    await waitFor(() => expect(getTextarea()).toHaveValue("现有内容"));
    expect(screen.queryByRole("img", { name: "图片 1" })).not.toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
  } finally {
    input.unmount();
    useSessionStore.setState({ queuedPrompts: [], activeSteerIds: [], steerPhase: undefined });
  }
});

it("输入栏扩展在 Agent 执行时只回填选区，Enter 和 Esc 均不发送或停止 Agent",async()=>{
 const {registerComposerAction}=await import("../../../../src/contracts/composer/action.ts")
 const {Dictation}=await import("../../../../src/plugins/voiceInput/ui/Dictation.tsx")
 let respond:(event: unknown)=>void=()=>{}
 const host={devices:()=>Promise.resolve([]),start:vi.fn((_:unknown,f:typeof respond)=>{respond=f;return Promise.resolve()}),control:vi.fn(async()=>{})}
 const release=registerComposerAction(({field})=><Dictation field={field} host={host}/>)
 try{
 const {onSend,onEnqueue,onCancel}=setup({isAgentRunning:true})
 const el=getTextarea()
 fireEvent.change(el,{target:{value:"甲乙丙"}})
 el.setSelectionRange(1,2)
 fireEvent.click(screen.getByLabelText("语音输入"))
 expect(el.readOnly).toBe(true)
 const first=host.start.mock.calls[0]![0] as object
 act(()=>respond({...first,kind:"recording"}))
 const card=el.closest(".composer-card")!
 const fog=card.querySelector<HTMLElement>(".voice-fog")!
 expect(fog).toBeTruthy()
 act(()=>respond({...first,kind:"level",level:0.6}))
 expect(Number(fog.style.getPropertyValue("--voice-power"))).toBeGreaterThan(0)
 expect(screen.getByLabelText("确认听写").querySelectorAll("i")).toHaveLength(5)
 act(()=>respond({...first,kind:"preview",segment:0,rev:1,text:"预览"}))
 expect(screen.getByText("预览").closest("[data-composer-preview]")?.textContent).toBe("甲预览丙")
 expect(el.value).toBe("甲乙丙")
 act(()=>respond({...first,kind:"final",segment:0,rev:2,text:"测试"}))
 expect(el.value).toBe("甲测试丙")
 act(()=>respond({...first,kind:"final",segment:0,rev:3,text:"重复"}))
 fireEvent.keyDown(el,{key:"Enter"})
 expect(host.control).toHaveBeenCalledWith("stop",expect.any(String))
 const opts=host.start.mock.calls[0]![0] as object
 act(()=>{respond({...opts,kind:"final",rev:1,text:"测试"});respond({...opts,kind:"done"})})
 expect(el.value).toBe("甲测试丙")
 expect(card.querySelector(".voice-fog")).toBeNull()
 expect(el.readOnly).toBe(false)
 fireEvent.click(screen.getByLabelText("语音输入"))
 const second=host.start.mock.calls[1]![0] as object
 act(()=>respond({...second,kind:"final",segment:0,rev:1,text:"撤销"}))
 fireEvent.keyDown(el,{key:"Escape"})
 expect(onSend).not.toHaveBeenCalled()
 expect(onEnqueue).not.toHaveBeenCalled()
 expect(onCancel).not.toHaveBeenCalled()
 expect(el.value).toBe("甲测试丙")
 }finally{release()}
})

it("放大输入框：切换按钮同步状态与文案，放大态 Esc 先还原且文字不丢", async () => {
  useWorkspaceStore.setState({ activePath: "D:/expand-composer" });
  useSessionStore.setState({
    agentKey: "agent-a",
    activeSessionId: null,
    supportsImages: true,
  });
  const send = vi.fn();
  const onExpandedChange = vi.fn();
  render(
    <ChatInput
      isAgentRunning={false}
      onSend={send}
      onEnqueue={vi.fn()}
      onCancel={vi.fn()}
      onExpandedChange={onExpandedChange}
    />,
    { wrapper: PreferencesWrapper },
  );
  await act(async () => {});
  const el = getTextarea();
  const toggle = () => screen.getByRole("button", { name: /输入框$/ });
  expect(toggle()).toHaveAttribute("aria-label", "放大输入框");
  expect(toggle()).toHaveAttribute("aria-pressed", "false");
  fireEvent.change(el, { target: { value: "第一行\n第二行" } });
  await userEvent.click(toggle());
  expect(toggle()).toHaveAttribute("aria-label", "还原输入框");
  expect(toggle()).toHaveAttribute("aria-pressed", "true");
  expect(onExpandedChange).toHaveBeenLastCalledWith(true);
  expect(el).toHaveFocus();
  expect(el).toHaveValue("第一行\n第二行");
  // 放大态 Esc 只还原，并把事件消费掉，不触发全局停止
  const esc = fireEvent.keyDown(el, { key: "Escape" });
  expect(esc).toBe(false);
  expect(toggle()).toHaveAttribute("aria-pressed", "false");
  expect(onExpandedChange).toHaveBeenLastCalledWith(false);
  expect(el).toHaveValue("第一行\n第二行");
  expect(screen.getByRole("button", { name: "发送" })).toBeInTheDocument();
  // 还原态 Esc 不再被输入框消费，交还给全局处理
  expect(fireEvent.keyDown(el, { key: "Escape" })).toBe(true);
  await userEvent.click(toggle());
  expect(toggle()).toHaveAttribute("aria-pressed", "true");
})
