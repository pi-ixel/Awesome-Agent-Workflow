import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it.each([
  [
    "project/ui/ProjectTree.tsx",
    ["session.title", "group.title", "display?.title ?? session.title"],
  ],
  ["scheduledTasks/ui/TaskViews.tsx", ["task.name"]],
] as const)("%s 的列表标题复用共享字体组件", (file, titles) => {
  const content = readFileSync(`src/plugins/${file}`, "utf8");
  expect(content).toContain('from "../../../shared/ui/SidebarItemTitle.tsx"');
  const source = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found = new Set<string>();
  const violations: string[] = [];
  function visit(node: ts.Node): void {
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      ts.isJsxElement(node.parent)
    ) {
      const parentTag = node.parent.openingElement.tagName.getText(source);
      function checkTitle(expression: ts.Expression): void {
        if (ts.isConditionalExpression(expression)) {
          checkTitle(expression.whenTrue);
          checkTitle(expression.whenFalse);
        } else if (ts.isParenthesizedExpression(expression)) {
          checkTitle(expression.expression);
        } else {
          const title = expression.getText(source);
          if (titles.some((expected) => expected === title)) {
            found.add(title);
            if (parentTag !== "SidebarItemTitle") violations.push(title);
          }
        }
      }
      checkTitle(node.expression);
    }
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText(source) === "SidebarItemTitle"
    ) {
      for (const prop of node.attributes.properties) {
        if (
          ts.isJsxSpreadAttribute(prop) ||
          (ts.isJsxAttribute(prop) &&
            ["className", "style"].includes(prop.name.getText(source)))
        ) {
          violations.push("标题样式由共享组件管理");
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect([...found].sort()).toEqual([...titles].sort());
  expect(violations).toEqual([]);
});

it("共享侧栏标题跟随界面字号并保持常规字体", () => {
  const source = readFileSync("src/shared/ui/SidebarItemTitle.tsx", "utf8");
  expect(source).toContain("font-sans text-ui-base font-normal");
  expect(source).not.toMatch(
    /text-ui-(?:sm|caption)|font-mono|font-(?:medium|bold)|font-size/,
  );
});

it("项目侧栏和信息流通过同一运行指示器选择加载图形", () => {
  const tree = readFileSync("src/plugins/project/ui/ProjectTree.tsx", "utf8");
  const turn = readFileSync(
    "src/plugins/project/conversation/ui/ConversationTurnView.tsx",
    "utf8",
  );
  for (const source of [tree, turn]) {
    expect(source).toContain("SessionRunningIndicator.tsx");
    expect(source).not.toMatch(/<Spinner\b/);
    expect(source).not.toMatch(/<BrandOrb\b/);
  }
  expect(tree).toMatch(/<SessionRunningIndicator\s*\/>/);
  // 信息流的点阵球与工作组流光共用暂停条件
  expect(turn).toMatch(
    /<SessionRunningIndicator\s+surface="conversation"\s+paused=\{workGroupShimmerPaused\}\s*\/>/,
  );
  const indicator = readFileSync(
    "src/plugins/project/ui/SessionRunningIndicator.tsx",
    "utf8",
  );
  // 侧栏保留旋转圆环
  expect(indicator).toContain(
    '<Spinner className="ui-icon-16 shrink-0 text-ink-mute" />',
  );
  // 信息流用品牌点阵球：20 单位、品牌色
  expect(indicator).toContain(
    '<BrandOrb paused={paused} className="ui-icon-20" />',
  );
  expect(indicator).toContain(
    "ui-icon-20 shrink-0 items-center justify-center text-brand",
  );
});

it("点阵球只在当前会话的消息流里播放", () => {
  // 点阵球逐帧渲染，只允许对话信息流的运行指示器使用；其他位置的运行状态用 CSS 圆环
  const users = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"))
    .filter((file) =>
      /<BrandOrb\b/.test(readFileSync(join("src", file), "utf8")),
    );
  expect(users).toEqual(["plugins/project/ui/SessionRunningIndicator.tsx"]);
  // 设置页的信息流预览不属于当前会话：进行中的指示停在首帧
  const preview = readFileSync(
    "src/plugins/project/ui/MessageStreamPicker.tsx",
    "utf8",
  );
  expect(preview).toContain(
    "workGroupShimmerPaused={turns[phase].running === true}",
  );
});
