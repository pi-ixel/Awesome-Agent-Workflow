/** 插件给自己的工具起中文名，会话里每一步就写这个名字。 */
import { expect, it } from "vitest";
import {
  friendlyWorkflowTool,
  registerToolLabel,
} from "../../../../src/plugins/project/conversation/ui/workflowToolLabel.ts";

const step = (extra: {
  readonly toolName?: string;
  readonly title: string;
}) => ({
  toolName: undefined,
  rawInput: {},
  resultSummary: "### 给 Agent 看的结果",
  ...extra,
});

it("起过名的写这个名字，不带给 Agent 看的结果；撤掉之后不再认", () => {
  const release = registerToolLabel((name) =>
    name === "notes_read" ? "读笔记" : undefined,
  );
  // 有的 Agent 给工具名，有的只给标题。
  for (const item of [
    step({ toolName: "notes_read", title: "查一下" }),
    step({ title: "notes_read" }),
  ]) {
    expect(friendlyWorkflowTool(item)).toEqual({ label: "读笔记" });
    expect(friendlyWorkflowTool(item, true)).toEqual({ label: "正在读笔记" });
  }
  expect(friendlyWorkflowTool(step({ title: "npm test" }))).toBeNull();
  release();
  expect(friendlyWorkflowTool(step({ title: "notes_read" }))).toBeNull();
});
