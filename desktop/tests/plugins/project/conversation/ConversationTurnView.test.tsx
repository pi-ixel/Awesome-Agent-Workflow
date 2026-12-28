import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ConversationTurnView } from "../../../../src/plugins/project/conversation/ui/ConversationTurnView.tsx";
import type { ConversationTurn } from "../../../../src/plugins/project/conversation/ui/conversationTurns.ts";
import type { ToolCallItem } from "../../../../src/plugins/project/conversation/types.ts";

const tool = (id: string): ToolCallItem => ({
  kind: "tool",
  id,
  toolCallId: id,
  title: `工具 ${id}`,
  toolKind: "read",
  status: "completed",
  rawInput: { path: "file-" + id + ".ts" },
  rawOutput: null,
  inputSummary: "",
  resultSummary: "",
  startedAt: null,
  endedAt: null,
});

const base: ConversationTurn = {
  id: "u",
  running: true,
  history: [
    {
      kind: "assistant",
      id: "progress",
      text: "intermediate",
      isStreaming: false,
      createdAt: "",
    },
  ],
  answer: {
    kind: "assistant",
    id: "final",
    text: "final answer",
    isStreaming: false,
    createdAt: "",
  },
};
const renderItem = (item: { id: string }) => <p>{item.id}</p>;

describe("ConversationTurnView", () => {
  it("只摆说过的话时不显示过程，但没做成的原因和没再开口的最后一句要说出来", () => {
    const notice = (id: string, level: "info" | "error") => ({
      kind: "system" as const,
      id,
      level,
      text: id,
    });
    const show = (turn: Partial<ConversationTurn>) => (
      <ConversationTurnView
        turn={{ ...base, running: false, ...turn }}
        isTalkOnly
        renderItem={renderItem}
      />
    );
    const history = [
      ...base.history,
      tool("step"),
      notice("已切换模型", "info"),
      notice("额度用完了", "error"),
    ];
    const view = render(show({ history }));
    expect(screen.getByText("final")).toBeVisible();
    expect(screen.getByText("额度用完了")).toBeVisible();
    for (const hidden of ["progress", "step", "已切换模型", "已处理"])
      expect(screen.queryByText(hidden)).toBeNull();
    // 最后做的是事、没有再说话：之前说的那句就是回答；还在做时先不摆。
    view.rerender(show({ history, answer: undefined, running: true }));
    expect(screen.queryByText("progress")).toBeNull();
    view.rerender(show({ history, answer: undefined, stopped: true }));
    expect(screen.getByText("progress")).toBeVisible();
    expect(screen.getByText("已停止")).toBeVisible();
  });
  it("keeps all reply text visible when work details collapse at completion", async () => {
    const turn = {
      ...base,
      history: [tool("first step"), ...base.history, tool("second step")],
    };
    const view = render(
      <ConversationTurnView turn={turn} renderItem={renderItem} />,
    );
    expect(screen.getByText("工作中")).toBeVisible();
    const intermediate = screen.getByText("intermediate");
    expect(intermediate).toBeVisible();
    // 复制和时间只属于最终回答。
    expect(
      screen
        .getByRole("button", { name: "复制消息" })
        .closest("[data-item-id]"),
    ).toHaveAttribute("data-item-id", "final");
    view.rerender(
      <ConversationTurnView
        turn={{ ...turn, running: false }}
        renderItem={renderItem}
      />,
    );
    expect(screen.getByText("intermediate")).toBe(intermediate);
    expect(intermediate).toBeVisible();
    expect(screen.getByText("final answer")).toBeVisible();
    expect(screen.queryByRole("button", { name: /用量/ })).toBeNull();
    expect(screen.queryByText("first step")).not.toBeInTheDocument();
    expect(screen.queryByText("second step")).not.toBeInTheDocument();
    expect(screen.getByText("已处理")).toBeVisible();
    expect(screen.queryByRole("button", { name: "已处理" })).toBeNull();
    const first = screen.getByRole("button", {
      name: "读取了 file-first step.ts",
    });
    const second = screen.getByRole("button", {
      name: "读取了 file-second step.ts",
    });
    expect(screen.getByText(/2 次工具调用/)).toBeVisible();
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(first);
    expect(screen.getByText("first step")).toBeVisible();
    expect(screen.queryByText("second step")).not.toBeInTheDocument();
    await userEvent.click(second);
    expect(
      screen
        .getAllByText(/^(first step|intermediate|second step|final answer)$/)
        .map((element) => element.textContent),
    ).toEqual(["first step", "intermediate", "second step", "final answer"]);
    await userEvent.click(second);
    expect(screen.getByText("first step")).toBeVisible();
    expect(intermediate).toBeVisible();
    expect(screen.queryByText("second step")).not.toBeInTheDocument();
  });

  it("流式结束时原位显示用量，保留回答行和正文节点", () => {
    const turn: ConversationTurn = {
      ...base,
      history: [],
      answer: { ...base.answer!, isStreaming: true },
      tokenCounts: { inputTokens: 20, outputTokens: 3, totalTokens: 23 },
    };
    const view = render(
      <ConversationTurnView turn={turn} renderItem={renderItem} />,
    );
    const reply = screen.getByText("final answer").closest("[data-reply-text]");
    const row = reply?.closest("[data-item-id]");
    expect(row).toHaveAttribute("data-item-id", "final");
    expect(screen.queryByRole("button", { name: /用量/ })).toBeNull();

    view.rerender(
      <ConversationTurnView
        turn={{ ...turn, running: false, answer: base.answer }}
        renderItem={renderItem}
      />,
    );
    expect(screen.getByText("final answer").closest("[data-reply-text]")).toBe(
      reply,
    );
    const badge = screen.getByRole("button", { name: "用量 23 tok" });
    expect(badge.closest("[data-item-id]")).toBe(row);
  });

  it("运行中折叠区尾部有常驻加载指示；结束即消失", () => {
    const view = render(
      <ConversationTurnView turn={base} renderItem={renderItem} />,
    );
    // 运行中：工作块末尾的品牌点阵球（role=status），标记「还有内容在路上」
    const indicator = screen.getByRole("status", { name: "工作中" });
    expect(indicator).toBeInTheDocument();
    expect(indicator.querySelector("canvas")).not.toBeNull();
    view.rerender(
      <ConversationTurnView
        turn={{ ...base, running: false }}
        renderItem={renderItem}
      />,
    );
    // 回合结束：加载指示消失
    expect(
      screen.queryByRole("status", { name: "工作中" }),
    ).not.toBeInTheDocument();
  });

  it("运行中且零工作条目：头部与加载指示照常渲染（空窗期不显示会像卡死）", () => {
    const empty: ConversationTurn = {
      id: "empty",
      running: true,
      history: [],
    };
    render(<ConversationTurnView turn={empty} renderItem={renderItem} />);
    expect(screen.getByText("工作中")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "工作中" })).toBeInTheDocument();
  });
});

it("shows stopped even when the turn has no work items", () => {
  render(
    <ConversationTurnView
      turn={{ id: "stopped", stopped: true, running: false, history: [] }}
      renderItem={renderItem}
    />,
  );
  expect(screen.getByText("已停止")).toBeInTheDocument();
});

it("纯文字回答结轮后保留状态，从发送计到最终完成而非首字", () => {
  const turn: ConversationTurn = {
    ...base,
    history: [],
    user: {
      kind: "user",
      id: "u",
      text: "你好",
      createdAt: new Date(1000).toISOString(),
      performance: {
        startedAt: 1000,
        firstResponseAt: 2000,
        endedAt: 11000,
        tools: {},
        waits: [],
      },
    },
    answer: { ...base.answer!, createdAt: new Date(2000).toISOString() },
    running: false,
  };
  const view = render(
    <ConversationTurnView turn={turn} renderItem={renderItem} />,
  );
  expect(screen.getByText("已工作 10 秒")).toBeVisible();
  expect(screen.queryByRole("button", { name: /已工作/ })).toBeNull();
  view.rerender(
    <ConversationTurnView
      turn={{ ...turn, history: [tool("读取")] }}
      renderItem={renderItem}
    />,
  );
  expect(screen.getByText("已工作 10 秒")).toBeVisible();
});
