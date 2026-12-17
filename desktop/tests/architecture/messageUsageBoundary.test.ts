import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

const rawUsage =
  /\b(?:input_tokens|output_tokens|cache_read_input_tokens|cache_creation_input_tokens|total_tokens|step-finish)\b/;

it("V23 · 厂商计量字段只在运行插件解析，公共契约、视图和统计只读有范围的通用记录", () => {
  for (const example of [
    "reply.tokens?.input_tokens",
    'row["cache_creation_input_tokens"]',
    "const { cache_read_input_tokens: hits } = tokens",
    'part.type === "step-finish"',
  ])
    expect(example).toMatch(rawUsage);
  expect("event.usage.cachedWriteTokens").not.toMatch(rawUsage);
  for (const root of [
    "src/contracts/agent",
    "src/plugins/agentRuntime",
    "src/plugins/project/conversation",
    "src/plugins/project/usage",
  ]) {
    const violations = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) => rawUsage.test(readFileSync(root + "/" + file, "utf8")));
    expect(violations, root).toEqual([]);
  }
});

it("同一用量卡和会话汇总共用按消息归并的计量，悬停和点击打开相同内容", () => {
  const read = (file: string) =>
    readFileSync("src/plugins/project/conversation/" + file, "utf8");
  const card = read("ui/TurnUsageBadge.tsx");
  for (const file of [card, read("projection.ts"), read("messageUsage.ts")])
    expect(file).toContain("combinedTurn(");
  expect(card).toContain("onMouseEnter={open}");
  expect(card).toContain("onClick={open}");
  expect(card).not.toMatch(/isSdk|isAcp|codeagentSdk/);
});
