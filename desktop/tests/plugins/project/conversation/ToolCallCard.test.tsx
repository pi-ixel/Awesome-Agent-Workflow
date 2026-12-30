import { getByHint } from "../../../helpers/hintQueries.ts";
import type { ToolCallItem } from "../../../../src/plugins/project/types.ts";
import { createConversationExpansion } from "../../../../src/plugins/project/conversation/expansion.ts";
import { extractEditPayload } from "../../../../src/plugins/agents/enhancements/icode/editPayload.ts";
/** 普通工具摘要、二级展开、输入输出和复制行为。 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToolCallCard } from "../../../../src/plugins/project/conversation/ui/ToolCallCard.tsx";
import { ExpansionScopeProvider } from "../../../../src/plugins/project/conversation/ui/expansionState.tsx";

function makeItem(overrides: Partial<ToolCallItem> = {}): ToolCallItem {
  return {
    kind: "tool",
    id: "tool-1",
    toolCallId: "t1",
    title: "run_command npm test",
    toolKind: "execute",
    status: "in_progress",
    rawInput: { command: "npm test", cwd: "desktop" },
    rawOutput: undefined,
    inputSummary: "command=npm test · cwd=desktop",
    resultSummary: "",
    startedAt: null,
    endedAt: null,
    edit:
      overrides.toolKind === "edit"
        ? (extractEditPayload(overrides.rawInput) ?? undefined)
        : undefined,
    ...overrides,
  };
}

describe("ToolCallCard", () => {
  it("完成的编辑折叠行给 +N/-N diffstat，改动卡移入展开区且片段默认折叠", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          status: "completed",
          toolKind: "edit",
          title: "edit_file app.ts",
          rawInput: {
            path: "app.ts",
            old_string: "before",
            new_string: "after",
          },
        })}
      />,
    );
    // 折叠行 diffstat（ZCode renderDiffCount）：+N 绿 / -N 红（专用 diff token）
    expect(screen.getByText("+1")).toHaveClass("action-plus");
    expect(screen.getByText("−1")).toHaveClass("action-minus");
    // 改动卡不再行下直出，随行展开出现
    expect(screen.queryByLabelText("工具改动")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("工具输出")).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    expect(screen.getByLabelText("工具改动")).toBeInTheDocument();
    expect(screen.getByLabelText("工具输出")).toBeInTheDocument();
    const card = screen.getByRole("button", { name: /修改片段/ });
    expect(card).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(card);
    expect(screen.getByLabelText("行级差异")).toHaveTextContent("before");
    expect(screen.getByLabelText("行级差异")).toHaveTextContent("after");
    await userEvent.click(card);
    expect(screen.queryByLabelText("行级差异")).not.toBeInTheDocument();
  });

  it("运行时扫光，原始命令仅在详情展示", () => {
    render(<ToolCallCard item={makeItem()} />);
    expect(screen.getByText("正在运行命令")).toHaveClass("turn-status-shimmer");
    expect(screen.queryByText("npm test")).toBeNull();
    expect(screen.queryByText("run_command npm test")).not.toBeInTheDocument();
    expect(
      screen.queryByText("command=npm test · cwd=desktop"),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("工具输入")).not.toBeInTheDocument();
  });

  it("点击展开显示完整 JSON 输入与输出，再点收起", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          status: "completed",
          rawOutput: "3 passed in 1.2s",
        })}
      />,
    );
    const toggle = screen.getByRole("button", { name: /运行|编辑|写入/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const input = screen.getByLabelText("工具输入");
    expect(input).toHaveTextContent('"command": "npm test"');
    expect(screen.getByLabelText("工具输出")).toHaveTextContent(
      "3 passed in 1.2s",
    );
    await userEvent.click(toggle);
    expect(screen.queryByLabelText("工具输入")).not.toBeInTheDocument();
  });

  it("对象型输出按美化的 JSON 呈现", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          status: "completed",
          rawOutput: { files: ["a.ts"] },
          resultSummary: '{"files":["a.ts"]}',
        })}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    expect(screen.getByLabelText("工具输出")).toHaveTextContent('"files": [');
    expect(screen.getByLabelText("工具输出")).toHaveTextContent('"a.ts"');
  });

  it("失败用自然语言，报错原文保留在详情", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          status: "failed",
          rawOutput: "exit 1",
          resultSummary: "exit 1",
        })}
      />,
    );
    expect(screen.getByText("运行命令失败")).not.toHaveClass("text-danger-ink");
    expect(screen.queryByText("exit 1")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    expect(screen.getByLabelText("工具输出")).toHaveTextContent("exit 1");
  });

  it("运行中手动展开的卡在完成后保持展开", async () => {
    const { rerender } = render(<ToolCallCard item={makeItem()} />);
    // 展开盯运行
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    expect(screen.getByLabelText("工具输入")).toBeInTheDocument();

    // 完成不覆盖用户选择
    rerender(
      <ToolCallCard
        item={makeItem({
          status: "completed",
          rawOutput: "ok",
          resultSummary: "exit 0",
        })}
      />,
    );
    expect(screen.getByLabelText("工具输入")).toBeInTheDocument();
  });

  it("会话切换隔离展开状态，返回后恢复", async () => {
    const expansion = createConversationExpansion();
    const card = (project: string, sessionId: string, agentKey = "a") => (
      <ExpansionScopeProvider
        project={project}
        sessionId={sessionId}
        agentKey={agentKey}
        state={expansion}
      >
        <ToolCallCard item={makeItem()} />
      </ExpansionScopeProvider>
    );
    const { rerender, unmount } = render(card("p1", "s1"));
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    rerender(card("p1", "s2"));
    expect(screen.queryByLabelText("工具输入")).not.toBeInTheDocument();
    rerender(card("p2", "s1"));
    expect(screen.queryByLabelText("工具输入")).not.toBeInTheDocument();
    rerender(card("p1", "s1", "b"));
    expect(screen.queryByLabelText("工具输入")).not.toBeInTheDocument();
    rerender(card("p1", "s1"));
    expect(screen.getByLabelText("工具输入")).toBeInTheDocument();
    unmount();
    render(card("p1", "s1"));
    expect(screen.getByLabelText("工具输入")).toBeInTheDocument();
  });

  it("失败不自动收起：输出是排障现场，需要被人看到", async () => {
    const { rerender } = render(<ToolCallCard item={makeItem()} />);
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );

    rerender(
      <ToolCallCard
        item={makeItem({
          status: "failed",
          rawOutput: "boom",
          resultSummary: "exit 1",
        })}
      />,
    );
    expect(screen.getByLabelText("工具输出")).toBeInTheDocument();
  });

  it("状态缺失时不推断成功或泄露命令", () => {
    render(<ToolCallCard item={makeItem({ status: null })} />);
    expect(screen.queryByText("已发起")).not.toBeInTheDocument();
    expect(screen.getByText("运行命令")).toBeVisible();
    expect(screen.queryByText("npm test")).toBeNull();
  });
});

// ---------------------------------------------------------------- 复制（M1）
describe("ToolCallCard 复制", () => {
  const writeText = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  it("展开后输入 / 输出段各带复制按钮，复制写入剪贴板", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          status: "completed",
          rawOutput: "3 passed",
        })}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "复制输出" }));
    expect(writeText).toHaveBeenCalledWith("3 passed");
    await userEvent.click(screen.getByRole("button", { name: "复制输入" }));
    expect(writeText).toHaveBeenCalledWith(
      JSON.stringify({ command: "npm test", cwd: "desktop" }, null, 2),
    );
  });
});

// ---------------------------------------------------------------- diff 与终端视图（M2）
describe("ToolCallCard edit diff / execute 终端输出", () => {
  const writeText = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  it("edit_file：折叠行 diffstat，展开区输入段替换为 diff 视图（路径 + 增删统计 + 行级差异）", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          toolKind: "edit",
          title: "edit_file src/app.ts",
          status: "completed",
          rawInput: {
            path: "src/app.ts",
            old_string: "const a = 1;",
            new_string: "const a = 2;",
          },
        })}
      />,
    );
    // 展开前：折叠行 diffstat（唯一一处 +1/-1）
    expect(screen.getByText("+1")).toBeInTheDocument();
    expect(screen.getByText("−1")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    // 改动段存在，原始输入 JSON 段不再渲染
    expect(screen.getByLabelText("工具改动")).toBeInTheDocument();
    expect(screen.queryByLabelText("工具输入")).not.toBeInTheDocument();
    // 片段默认折叠：行级差异不可见
    expect(screen.queryByLabelText("行级差异")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /修改片段/ }));
    expect(
      getByHint(screen.getByLabelText("工具改动"), "src/app.ts"),
    ).toHaveTextContent("src/app.ts");
    // 行级差异：删旧行、增新行
    const diff = screen.getByLabelText("行级差异");
    expect(diff).toHaveTextContent("const a = 1;");
    expect(diff).toHaveTextContent("const a = 2;");
  });

  it("write_file：新内容预览分支（新文件标记 + 内容）", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          toolKind: "edit",
          title: "write_file new.ts",
          rawInput: { path: "new.ts", content: "export const x = 1;" },
        })}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    expect(screen.queryByText("新文件")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("新文件内容预览")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /写入内容/ }));
    expect(screen.getByLabelText("新文件内容预览")).toHaveTextContent(
      "export const x = 1;",
    );
  });

  it("edit 类但形状不认识（缺路径）：回落原始输入 JSON", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          toolKind: "edit",
          title: "edit_file mystery",
          rawInput: { target: "unknown shape" },
        })}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    expect(screen.getByLabelText("工具输入")).toBeInTheDocument();
    expect(screen.queryByLabelText("工具改动")).not.toBeInTheDocument();
  });

  it("非 edit 类工具不出现改动段", async () => {
    render(<ToolCallCard item={makeItem()} />);
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    expect(screen.getByLabelText("工具输入")).toBeInTheDocument();
    expect(screen.queryByLabelText("工具改动")).not.toBeInTheDocument();
  });

  it("execute 类输出段替换为终端视图（5 行窗口）", async () => {
    render(
      <ToolCallCard
        item={makeItem({
          status: "completed",
          rawOutput: "ok 1\nok 2\nok 3\nok 4\nok 5\nok 6\nok 7",
        })}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: /运行|编辑|写入/ }),
    );
    const terminal = screen.getByLabelText("终端输出");
    expect(terminal).toBeInTheDocument();
    expect(terminal.style.height).toBe("8.125em");
    // 复制输出按钮仍复制全文
    await userEvent.click(screen.getByRole("button", { name: "复制输出" }));
    expect(writeText).toHaveBeenCalledWith(
      "ok 1\nok 2\nok 3\nok 4\nok 5\nok 6\nok 7",
    );
  });

  it("读取行以文件名展示并支持展开", () => {
    render(
      <ToolCallCard
        item={makeItem({
          toolKind: "read",
          title: "read_file src/app.ts",
          rawInput: { path: "src/app.ts" },
          status: "completed",
          rawOutput: "file body",
          resultSummary: "file body",
        })}
      />,
    );
    expect(
      screen.queryByRole("button", { name: /read_file src\.app\.ts/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("工具输出")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "读取了 app.ts" })).toBeVisible();
    expect(getByHint(document.body, "src/app.ts")).toHaveTextContent("app.ts");
    expect(screen.queryByText("file body")).not.toBeInTheDocument();
  });

  it("search 行主文本为「搜索了 {query}」句式", () => {
    render(
      <ToolCallCard
        item={makeItem({
          toolKind: "search",
          title: "search foo bar",
          rawInput: { query: "foo bar" },
          status: "completed",
          resultSummary: "3 matches",
        })}
      />,
    );
    expect(screen.getByText("搜索了 foo bar")).toBeInTheDocument();
    expect(screen.queryByText("3 matches")).not.toBeInTheDocument();
  });
});
it("超大差异不能退回请求片段计算统计", () => {
  render(
    <ToolCallCard
      item={makeItem({
        toolKind: "edit",
        status: "completed",
        rawInput: { file_path: "a.ts", old_string: "a", new_string: "b" },
        rawOutput: "@@ -1 +1 @@\n-a\n+" + "b".repeat(130000),
      })}
    />,
  );
  expect(screen.queryByText("+1")).toBeNull();
});
it("失败状态跟在文件名之后", () => {
  render(
    <ToolCallCard
      item={makeItem({
        toolKind: "edit",
        status: "failed",
        rawInput: { file_path: "a.ts" },
      })}
    />,
  );
  expect(screen.getByRole("button", { name: "编辑 a.ts 失败" })).toBeVisible();
});
it("完整多文件差异合计统计，详情列出每个文件", async () => {
  render(
    <ToolCallCard
      item={makeItem({
        toolKind: "edit",
        status: "completed",
        content: [
          { type: "diff", path: "a.ts", oldText: "a", newText: "b" },
          { type: "diff", path: "b.ts", oldText: "old", newText: "new\nline" },
        ],
      })}
    />,
  );
  expect(screen.getByText("+3")).toBeVisible();
  expect(screen.getByText("−2")).toBeVisible();
  await userEvent.click(screen.getByText("编辑了"));
  expect(screen.getByLabelText("工具文件位置")).toHaveTextContent("b.ts");
});

it("查看任务只展示与请求 ID 相符的完成结果主题", () => {
  const item = makeItem({
    toolName: "TaskGet",
    toolKind: "other",
    status: "completed",
    rawInput: { taskId: "1" },
    rawOutput: {
      success: true,
      task: { id: "1", subject: "核对天气", status: "pending" },
    },
  });
  const view = render(<ToolCallCard item={item} />);
  expect(screen.getByText("查看了任务「核对天气」")).toBeVisible();
  view.rerender(<ToolCallCard item={{ ...item, rawInput: { taskId: "2" } }} />);
  expect(screen.getByText("查看了任务")).toBeVisible();
});

it("大量搜索路径分批挂载，保留完整命中行", async () => {
  render(
    <ToolCallCard
      item={makeItem({
        toolName: "Grep",
        toolKind: "search",
        status: "completed",
        rawOutput: {
          matches: Array.from({ length: 102 }, (_, i) => ({
            path: "src/x.ts",
            line: i + 1,
          })),
        },
      })}
    />,
  );
  await userEvent.click(screen.getByText("搜索了内容"));
  expect(screen.queryByText("src/x.ts:102")).toBeNull();
  await userEvent.click(screen.getByText("显示更多文件位置"));
  expect(screen.getByText("src/x.ts:102")).toBeVisible();
});
