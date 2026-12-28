import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import ts from "typescript";
import { expect, it } from "vitest";
import { checkButtonDimensions } from "./buttonDimensions.ts";

it("更新入口在下载、校验和重试期间复用同一按钮与共享浮层", () => {
  const source = readFileSync("src/plugins/updates/ui/DesktopUpdate.tsx", "utf8");
  const button = source.split("export function UpdateButton(")[1]?.split("export function UpdateSettings(")[0] ?? "";
  expect(button.match(/<ActionButton\b/g)).toHaveLength(1);
  expect(button).toContain("<UpdateReleaseNotes");
  expect(button).toContain("<Spinner");
  expect(button).not.toMatch(/<button\b|<dialog\b|<progress\b/);
  expect(source).toContain("<ProgressBar");
});

const commandComponents = new Set(["ActionButton", "DangerButton"]);
const buttonModule = /(?:^|\/)controls(?:\.tsx)?$/;
const changesAlignment =
  /(?:^|[\s"'`:{!])(?:items-(?!center\b)|justify-(?!center\b|self-)|text-(?:start|end|left|right|justify)|leading-|-?translate-[xy]-|p[betbslr]-|(?:grid|block|inline-block)(?=[\s"'`}]|$)|flex-(?:col|row-reverse)|\[(?:padding|line-height|align-items|justify-content|text-align|transform|translate|inset|top|bottom):)/;
const changesCompactSize =
  /(?:^|[\s"'`:{!])(?:p[xy]?-|space-[xy]-|gap(?:-[xy])?-|(?:min-|max-)?h-|size-|text-ui-(?:[2-9]?xs|caption|base|lg|xl)|border-[0-9]|border-[xysetbrl]-)/;
const undersizedCommandFont =
  /(?:^|[\s"'`:{!])text-(?:ui-(?:[2-9]?xs)|2xs)(?=[\s"'`!}]|$)|--text-(?:ui-(?:[2-9]?xs)|2xs)\b/;
const changesCssAlignment =
  /^(?:align-items|justify-content|place-(?:items|content)|text-align|text-indent|font|line-height|transform|translate|vertical-align|position|inset(?:-.+)?|top|bottom|padding-(?:top|bottom|block-start|block-end))$/;
const specializedStyles = new Set([
  "plugins/tools/ui/tools.css#.aaw-tools .tools-tabs button",
  "plugins/workflow/ui/workflowPanel.css#.workflow-review-files li>button,.workflow-review-files li>span",
]);

function inspectButtons(file: string, text: string) {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const aliases = new Set(commandComponents);
  const namespaces = new Set<string>();
  const issues: string[] = [];
  const compoundUses: string[] = [];
  const toolNativeUses: string[] = [];
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !buttonModule.test(statement.moduleSpecifier.text)
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings))
      namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const item of bindings.elements) {
        if (commandComponents.has((item.propertyName ?? item.name).text))
          aliases.add(item.name.text);
      }
    }
  }

  const dimensions = checkButtonDimensions(file, source, aliases, namespaces);
  const report = (node: ts.Node, message: string) => {
    const line =
      source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    issues.push(`${file}:${line} ${message}`);
  };

  function inspectLabel(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const presentationalSpan =
        node.tagName.getText(source) === "span" &&
        node.attributes.properties.every(
          (prop) =>
            ts.isJsxAttribute(prop) &&
            prop.name.getText(source) === "aria-live",
        );
      if (!presentationalSpan)
        report(
          node,
          "文字直接作为按钮内容，图标通过 leadingIcon 或 trailingIcon 传入",
        );
    }
    ts.forEachChild(node, inspectLabel);
  }

  function visit(node: ts.Node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      dimensions.inspect(open);
      const tag = open.tagName;
      const callerClasses =
        open.attributes.properties
          .find(
            (prop) =>
              ts.isJsxAttribute(prop) &&
              prop.name.getText(source) === "className",
          )
          ?.getText(source) ?? "";
      if (
        file !== "shared/ui/Callout.tsx" &&
        /\[[^\s"'`]*(?:data-action-button|action-button-label|ui-control-label|>button)[^\s"'`]*\]:/.test(
          callerClasses,
        )
      ) {
        report(open, "业务容器不可用选择器覆盖共享按钮布局");
      }
      const isCommand =
        (ts.isIdentifier(tag) && aliases.has(tag.text)) ||
        (ts.isPropertyAccessExpression(tag) &&
          namespaces.has(tag.expression.getText(source)) &&
          commandComponents.has(tag.name.text));
      if (
        isCommand ||
        (ts.isIdentifier(tag) &&
          tag.text === "button" &&
          file.startsWith("plugins/tools/"))
      ) {
        const props = new Map(
          open.attributes.properties
            .filter(ts.isJsxAttribute)
            .map((attr) => [attr.name.getText(source), attr.initializer]),
        );
        if (!isCommand) {
          const semantic = ["aria-pressed", "aria-expanded", "aria-haspopup"]
            .filter((name) => props.has(name))
            .join("+");
          toolNativeUses.push(
            `${file}#${props.get("className")?.getText(source)}#${semantic}`,
          );
        } else if (
          props.has("contentLayout") &&
          file !== "shared/ui/controls.tsx"
        ) {
          compoundUses.push(file);
        } else {
          const classes = props.get("className")?.getText(source) ?? "";
          const style = props.get("style")?.getText(source) ?? "";
          const size = props.get("size")?.getText(source) ?? "";
          if (
            file === "plugins/workbench/ui/right-panel/PanelTabStrip.tsx" &&
            (size || !/\btext-ui-base\b/.test(classes))
          ) {
            report(open, "标签栏文字按钮与标签使用同一 text-ui-base 字号");
          }
          const gitForm = file.startsWith("plugins/git/ui/") || file === "plugins/project/ui/CloneProject.tsx" || file === "shared/ui/BranchSelect.tsx";
          if (gitForm && !/["'](?:compact|dialog|field|regular)["']/.test(size) && !/\bp-\d|\bpx-\d.*\bpy-\d/.test(classes))
            report(open, "Git 操作必须声明控件尺寸，避免按钮退化为裸文字");
          if (file === "shared/ui/BranchSelect.tsx" && !/["']field["']/.test(size))
            report(open, "分支选择器使用表单控件尺寸");
          if (undersizedCommandFont.test(classes))
            report(open, "普通命令按钮字号不得低于共享 text-ui-sm 刻度");
          if (
            changesAlignment.test(classes) ||
            (props.has("align") && /\b(?:justify|text)-center\b/.test(classes)) ||
            (/["'](?:compact|field|dialog|regular)["']/.test(size) && changesCompactSize.test(classes))
          ) {
            report(
              open,
              "按钮排版由共享规格提供，不可覆盖行高、对齐、位移或预设内边距",
            );
          }
          if (style && !/^\{\{\s*animationDelay:\s*[^\n]*\s*\}\}$/.test(style))
            report(open, "按钮不接受行内布局样式");
          if (props.has("dangerouslySetInnerHTML") || props.has("children"))
            report(open, "按钮文字由共享控件渲染");
          if (ts.isJsxElement(node)) node.children.forEach(inspectLabel);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { issues, compoundUses, toolNativeUses, sizeIssues: dimensions.issues };
}

function inspectCss(file: string, text: string) {
  const issues: string[] = [];
  postcss.parse(text, { from: file }).walkRules((rule) => {
    if (
      /(?:data-action-(?:button|align)|action-button-label|ui-control-label)/.test(
        rule.selector,
      ) ||
      (/(?:^|[\s>+,(])button(?:$|[\s>+,.:[)])/i.test(rule.selector) &&
        !specializedStyles.has(`${file}#${rule.selector}`) &&
        rule.nodes.some((node) => {
          if (node.type !== "decl") return false;
          if (
            node.prop === "font-size" &&
            undersizedCommandFont.test(node.value)
          )
            return true;
          if (changesCssAlignment.test(node.prop)) return true;
          if (node.prop === "display")
            return !/^(?:none|inline-flex|flex)$/.test(node.value);
          if (node.prop !== "padding" && node.prop !== "padding-block")
            return false;
          const padding = postcss.list.space(node.value);
          return node.prop === "padding"
            ? padding.length >= 3 && padding[0] !== padding[2]
            : padding.length === 2 && padding[0] !== padding[1];
        }))
    )
      issues.push(
        `${file}:${rule.source?.start?.line} 按钮文字和图标布局样式由共享层持有`,
      );
  });
  return issues;
}

it("普通文字按钮使用共享内容和对齐，复合按钮仅保留已登记的语义控件", () => {
  const issues: string[] = [];
  const compoundUses: string[] = [];
  const toolNativeUses: string[] = [];
  for (const entry of readdirSync("src", {
    recursive: true,
    encoding: "utf8",
  })) {
    const file = entry.replaceAll("\\", "/");
    if (!/\.(?:tsx|css)$/.test(file)) continue;
    const text = readFileSync(join("src", entry), "utf8");
    if (file.endsWith(".css")) {
      if (file !== "shared/styles/index.css")
        issues.push(...inspectCss(file, text));
    } else {
      const result = inspectButtons(file, text);
      issues.push(...result.issues, ...result.sizeIssues);
      compoundUses.push(...result.compoundUses);
      toolNativeUses.push(...result.toolNativeUses);
    }
  }
  expect(issues).toEqual([]);
  expect(compoundUses.sort()).toEqual([
    // 结构树、导航候选和全文结果保留多列、命中高亮和独立的置信度提示。
    "plugins/documents/codeNavigation/FileStructure.tsx",
    "plugins/documents/codeNavigation/NavigationPopup.tsx",
    "plugins/documents/search/TextSearch.tsx",
    "plugins/project/conversation/ui/ImageAttachmentThumbnail.tsx",
    "plugins/project/conversation/ui/SessionPerformanceBadge.tsx",
    "plugins/project/conversation/ui/SessionStatusOverlay.tsx",
    "plugins/project/conversation/ui/TurnUsageBadge.tsx",
    "plugins/updates/ui/DesktopUpdate.tsx",
    // 组合键录入器逐键渲染 kbd，保留独立键帽与分隔符。
    "plugins/voiceInput/ui/Settings.tsx",
    "plugins/workflow/ui/RunManager.tsx",
    "plugins/workflow/ui/RunView.tsx",
    "shared/ui/markdown/MarkdownImage.tsx",
  ]);
  expect(toolNativeUses.sort()).toEqual([
    'plugins/tools/ui/ToolManagement.tsx#"mg-section-head focus-visible:keyboard-focus-marker"#aria-expanded',
    'plugins/tools/ui/ToolProjects.tsx#"build-project-toggle"#aria-expanded',
    'plugins/tools/ui/ToolsPanel.tsx#"tool-row-more"#aria-expanded+aria-haspopup',
    'plugins/tools/ui/ToolsPanel.tsx#{tab === "library" ? btnSecondary : btnGhost}#aria-pressed',
    'plugins/tools/ui/ToolsPanel.tsx#{tab === "projects" ? btnSecondary : btnGhost}#aria-pressed',
  ]);
}, 20_000);

it("拦截自排图文、样式覆盖及新增复合布局，识别共享控件的导入别名", () => {
  const { issues, compoundUses } = inspectButtons(
    "Plugin.tsx",
    `
    import { ActionButton as Command } from './shared/ui/controls.tsx';
    import * as UI from './shared/ui/controls';
    const A = <Command tone="primary" size="compact" className={active ? 'pt-1' : 'mt-2'}><PlusIcon/>添加</Command>;
    const B = <UI.DangerButton style={{ transform: 'translateY(-1px)' }}>删除</UI.DangerButton>;
    const C = <Command tone="primary"><span className="-translate-y-1">添加</span></Command>;
    const D = <Command tone="primary" contentLayout="custom">添加</Command>;
    const E = <Command tone="primary" className="mt-4" leadingIcon={<PlusIcon/>}>添加</Command>;
    const F = <div className="[&>button]:items-start"><Command tone="primary">添加</Command></div>;
  `,
  );
  expect(issues.map((issue) => issue.match(/Plugin\.tsx:(\d+)/)?.[1])).toEqual([
    "4",
    "4",
    "5",
    "6",
    "9",
  ]);
  expect(compoundUses).toEqual(["Plugin.tsx"]);
  expect(
    inspectCss(
      "feature.css",
      `
    .card .action-button-label { translate: 0 -1px; }
    .card button > span { line-height: 1; }
    .card button { padding: 1px 4px 0; }
    .card button { margin-top: 1rem; }
  `,
    ),
  ).toHaveLength(3);
  expect(
    inspectCss(
      "feature.css",
      ".card button span { font-size: var(--text-ui-xs); }",
    ),
  ).toHaveLength(1);
  expect(
    inspectCss("feature.css", ".card button { font-size: var(--text-ui-sm); }"),
  ).toEqual([]);
});

it("普通与紧凑按钮均拒绝小字号，覆盖别名、命名空间、条件类和变量字号", () => {
  for (const classes of [
    '"text-ui-xs"',
    "'text-ui-2xs'",
    '{busy ? "text-ui-xs" : "text-ui-sm"}',
    "{`px-3 hover:text-ui-xs`}",
    '"text-[length:var(--text-ui-xs)]"',
    '"text-2xs"',
  ]) {
    const { issues } = inspectButtons(
      "Plugin.tsx",
      `import { ActionButton as Command } from './shared/ui/controls';
       import * as UI from './shared/ui/controls';
       const A = <Command tone="secondary" className=${classes}>操作</Command>;
       const B = <UI.DangerButton size='compact' className=${classes}>删除</UI.DangerButton>;`,
    );
    expect(
      issues.filter((issue) => issue.includes("字号不得低于")),
    ).toHaveLength(2);
  }
  expect(
    inspectButtons(
      "Plugin.tsx",
      `
    const A = <ActionButton tone="secondary" className="text-ui-sm">操作</ActionButton>;
    const B = <DangerButton className="text-ui-base">删除</DangerButton>;
  `,
    ).issues,
  ).toEqual([]);
});

it("指定内容对齐的按钮不得叠加会覆盖共享样式的居中工具类", () => {
  const { issues } = inspectButtons("Plugin.tsx", `
    const a = <ActionButton tone="ghost" align="start" className="w-full justify-center">分支</ActionButton>;
    const b = <DangerButton align="start" className="hover:text-center">删除</DangerButton>;
    const c = <ActionButton tone="ghost" align="start" className="w-full">远程</ActionButton>;
  `);
  expect(issues).toHaveLength(2);
});

it("共享文字层设置相对字号下限，避免继承小字并保留较大文字与等宽内容", () => {
  const css = postcss.parse(
    readFileSync("src/shared/styles/index.css", "utf8"),
  );
  const fontSizes: string[] = [];
  css.walkRules(".action-button-label", (rule) => {
    rule.walkDecls("font-size", (decl) => {
      fontSizes.push(decl.value);
    });
  });
  expect(fontSizes).toEqual(["max(var(--text-ui-sm), 1em)"]);
});

it("Git 弹窗防止遗漏按钮大小或用普通按钮替代表单控件",()=>{
  const bare='<ActionButton tone="secondary">取消</ActionButton>';
  expect(inspectButtons("plugins/git/ui/PullForm.tsx",bare).issues).toHaveLength(1);
  expect(inspectButtons("plugins/project/ui/CloneProject.tsx",bare).issues).toHaveLength(1);
  expect(inspectButtons("shared/ui/BranchSelect.tsx",bare.replace("tone=", 'size="compact" tone=')).issues).toHaveLength(1);
  expect(inspectButtons("shared/ui/BranchSelect.tsx",bare.replace("tone=", 'size="field" tone=')).issues).toEqual([]);
});

it("全页面实体命令逐分支核对双轴尺寸，兼容组件别名、转发和内联语义", () => {
  const check = (code: string) =>
    inspectButtons("plugins/sample/ui/Panel.tsx", `
      import { ActionButton as Command } from "./controls";
      import * as UI from "./controls";
      const Choice = danger ? UI.DangerButton : "button";
      const Alias = Command;
      ${code}
    `).sizeIssues;
  for (const bad of [
    '<Command tone="secondary">修复</Command>',
    '<UI.DangerButton>删除</UI.DangerButton>',
    'const rest = { size: undefined }; const e = <Command tone="primary" size="regular" {...rest}/>;',
    'const pad = "p-3"; function Demo({ pad }) { return <Command tone="primary" className={pad}/>; }',
    'const pad = "p-3"; function Demo(props) { const { x: pad } = props; return <Command tone="primary" className={pad}/>; }',
    '<Alias tone="primary" className="px-3">保存</Alias>',
    '<Choice className="min-h-8">继续</Choice>',
    'const local = "px-3"; function Other(){ const local = "p-2"; } const a = <Choice className={local}/>;',
    'const pad = "p-2"; function Panel(pad){ return <Choice className={pad}/>; }',
    'const x = y, y = x; const a = <Choice className={x}/>;',
    'const x = x; const a = <Choice className={x}/>;',
    '<DangerButton className="p-0 hover:p-2">删除</DangerButton>',
    '<DangerButton size={busy ? "compact" : undefined}>提交</DangerButton>',
    '<Command tone="secondary" className={x ? "px-2" : "py-1"}>更新</Command>',
    'const styles = x ? {size:"dialog"} : {}; const e = <DangerButton {...styles}>删除</DangerButton>;',
  ]) expect(check(bad), bad).toHaveLength(1);
  for (const good of [
    '<Command tone="primary" size="regular">确认</Command>',
    '<UI.DangerButton size={busy ? "compact" : "dialog"}>删除</UI.DangerButton>',
    '<Alias tone="secondary" className="min-h-7 px-3">修复</Alias>',
    '<Choice className="py-0.5 px-2">继续</Choice>',
    '<Command tone="ghost" className="absolute inset-0" />',
    '<Command tone="menu">选择</Command>',
    'const styles = x ? {size:"dialog"} : {className:"p-2"}; const e = <DangerButton {...styles}>删除</DangerButton>;',
  ]) expect(check(good), good).toEqual([]);
});
