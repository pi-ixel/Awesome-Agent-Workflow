import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { expect, it } from "vitest";

it("桌面仅随包交付 Rust PPTX 编辑器并继续禁止旧转换运行时", () => {
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
    packages: Record<string, unknown>;
  };
  const retired =
    /(?:^|\/)(?:@univerjs(?:-pro)?\/|@fortune-sheet\/|@docx-editor\.dev\/|(?:exceljs|pdfjs-dist|pdf-lib|pptist|aaw-office-runtime)$)/i;
  expect(
    Object.keys(lock.packages).filter((path) => retired.test(path)),
  ).toEqual([]);
  const config = JSON.parse(
    readFileSync("src-tauri/tauri.conf.json", "utf8"),
  ) as {
    build: { beforeBuildCommand: string; beforeDevCommand: string };
    bundle: { resources: Record<string, string> };
  };
  expect(config.bundle.resources["../prototypes/presentation/dist/"]).toBe(
    "presentation/",
  );
  expect(config.build.beforeBuildCommand).toBe(
    "node scripts/prepare-release-assets.mjs",
  );
  const prepare = readFileSync("scripts/prepare-release-assets.mjs", "utf8");
  expect(prepare).toContain(
    'run(process.execPath, ["scripts/build-presentation.mjs"], { env: sidecarEnv })',
  );
  expect(prepare).toContain('name.startsWith("CARGO_PROFILE_RELEASE_")');
  expect(config.build.beforeDevCommand).toContain(
    "npm run presentation:build:debug &&",
  );
  expect(JSON.stringify(config.bundle.resources)).not.toMatch(/office|pptist/i);
});

it("同一台 Windows 机器检查应用和 Node 类型并构建生产资源", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: { build: string; typecheck: string };
  };
  const workflow = readFileSync("../.github/workflows/desktop.yml", "utf8");
  expect(scripts.build).toBe("tsc --noEmit && vite build");
  expect(scripts.typecheck).toBe(
    "tsc --noEmit && tsc --noEmit -p tsconfig.node.json",
  );
  expect(workflow).toContain(
    "run: node node_modules/typescript/bin/tsc --noEmit -p tsconfig.node.json",
  );
  expect(workflow).toContain("run: npm run build");
});

it("发布校验覆盖全部前端和 Rust 矩阵作业", () => {
  const workflow = readFileSync("../.github/workflows/desktop.yml", "utf8");
  const frontend = Array.from(workflow.matchAll(/^\s*- \{ task:/gm)).length;
  const rust = workflow.match(/^\s+suite: \[(.+)\]$/m)?.[1]?.split(",").length;
  const native = workflow.match(/^\s+group: \[(.+)\]$/m)?.[1]?.split(",");
  expect(frontend).toBeGreaterThan(0);
  expect(rust).toBeGreaterThan(0);
  expect(native?.map((name) => name.trim())).toEqual([
    "unit", "editing", "navigation", "composer",
  ]);
  expect(workflow).toContain(
    `length == ${frontend + (rust ?? 0) + (native?.length ?? 0)} and all(.[];`,
  );
  expect(workflow).toContain(
    `Expected ${frontend} frontend, ${rust} Rust and ${native?.length} native checks to pass`,
  );
});

it("随 Rust 编辑器打包的内联脚本可以解析", () => {
  const html = readFileSync("prototypes/presentation/src/editor.html", "utf8");
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) {
    new Script(script[1] ?? "", { filename: "presentation/editor.html" });
  }
  new Script(
    readFileSync("prototypes/presentation/src/home-ribbon.js", "utf8"),
  );
});

it("PPTX 表格工具共用版本化布局事务、画布文字编辑与 Desktop 菜单", () => {
  const source = (name: string) =>
    readFileSync(`prototypes/presentation/src/${name}`, "utf8");
  const tools = source("table-tools.js");
  const editor = source("editor.html");
  const main = source("main.rs");
  expect(main).toContain('include_str!("table-tools.js")');
  expect(editor).toContain("/* AAW_EMBED_TABLE_TOOLS */");
  new Script(tools);
  expect(tools).not.toMatch(
    /\b(?:fetch|cmd|change|prompt|alert)\s*\(|contentEditable\s*=/,
  );
  expect(tools).toContain("restoreInlineCaret(");
  expect(tools).toContain("installSecondaryRibbon(root.id, [], sections)");
  expect(tools).toContain("if (tableFocus.whole) tableFocus.remove()");
  expect(tools).toContain("tablePreview(table)");
  expect(editor).toContain("tableRange(table, anchor, cell)");
  expect(editor).toContain("background: var(--editor-table-selection)");
  expect(editor).toContain("[data-table-frame] { color: var(--editor-table-outline); }");
  const drag = tools.slice(tools.indexOf("const next = positions.get(id)"), tools.indexOf("const finish = (ev)", tools.indexOf("const next = positions.get(id)")));
  expect(drag).toContain("positionSelection(");
  expect(drag).toContain("tableRange(table, cell, endpoint(next))");
  expect(drag).not.toMatch(/querySelectorAll|classList|paintCanvas|editTable/);
  expect(tools.slice(tools.indexOf("function navigateCell("), tools.indexOf("function tablePointer("))).not.toContain("paintCanvas(");
  expect(editor.slice(editor.indexOf("function selectTableRange("), editor.indexOf("function editTable("))).not.toContain("paintCanvas(");
  const ribbon = source("home-ribbon.js");
  expect(editor).toContain("context.commands = tableCommands(context)");
  expect(editor).toContain('context.commands.get("deleteTable").run');
  expect(tools).toContain("tableFocus !== context");
  expect(tools).toContain("context.commands.get(key)");
  expect(ribbon).toContain("tableFocus.commands.values()");
  for (const sourceText of [editor, tools, ribbon]) {
    expect(sourceText).not.toMatch(/(?:querySelector(?:All)?|closest)\([^)]*data-table-command|tableEditor[^\n]*\.click\(/);
  }
  expect(tools).toMatch(/hostTableTypography\(\s*\{/);
  expect(tools).toContain("installTableColors(");
  expect(tools).toContain("tableCentimeters(");
  expect(tools).toContain("tableBordersControl(context, quick, tool)");
  expect(tools).toContain("tableBordersControl(context, borders.menu, tool)");
  expect(tools).toContain('grid.className = "table-border-choices"');
  const floating = tools.split("function tableShortcuts(")[1]?.split("function placeTableHistory(")[0];
  expect(floating).toMatch(/tablePaintControls\(context,\s*menus,\s*tool,\s*true\)/);
  expect(floating).not.toMatch(/deleteTable|afterRow|afterColumn|beforeRow|beforeColumn/);
  expect(tools).toMatch(/tablePaintControls\(context,\s*design,\s*tool,\s*false\)/);
  expect(tools).toContain("context.previewStyle(id, controller.signal)");
  expect(editor).toMatch(/op:\s*"previewTableStyle",\s*object:\s*table.id,\s*version:\s*table.structure_version/);
  expect(editor.match(/id="homeFind"/g)).toHaveLength(1);
  expect(editor.match(/id="foldRibbon"/g)).toHaveLength(1);
  expect(ribbon).toMatch(/op:\s*"findText",\s*query:\s*options\(\)/);
  expect(ribbon).toMatch(/op:\s*"replaceText",\s*version:\s*revision,\s*query:\s*options\(\)/);
  expect(source("draft/find_text.rs").match(/editor_matches\(/g)).toHaveLength(2);
  expect(main).toContain("pptx::style_gallery()");
  expect(tools).toContain("/* AAW_TABLE_STYLES */");
  expect(tools).toContain("installRibbonPopover(menu, trigger)");
  expect(tools).toContain('document.createElement("template")');
  expect(tools).toContain("clipboardGrid(source, row, col)");
  expect(editor).toMatch(/addEventListener\(type,\s*tableClipboard,\s*true\)/);
  expect(editor).toContain('if (desktopEditing) $("drawTable")');
  expect(source("home-ribbon.js")).toContain("tableSelectionName(context)");
  expect(editor).toContain('op: "tableLayout"');
  expect(editor).toContain("version: table.structure_version");
  expect(main).toMatch(/Some\("table-edit"\)[^]*?"op":"tableLayout"/);
  expect(main).toMatch(/Some\("tableLayout"\)[^]*?d\.change_table\(/);
});

it("表格格式重选继承同一选区令牌，按排队后的版本写入，结构变化中断继承", () => {
  const editor = readFileSync("prototypes/presentation/src/editor.html", "utf8");
  const edits = editor.slice(editor.indexOf("function editTable("), editor.indexOf("const fillDetails", editor.indexOf("function editTable(")));
  expect(edits).toContain("queueHistory(async () =>");
  expect(edits).toContain("current?.selectionToken !== context.selectionToken");
  expect(edits).toContain("if (keep && tableFocus) tableFocus.selectionToken = focused.selectionToken");
  expect(edits).toContain("version: current.table.structure_version");
  expect(edits).toContain("build(current.items)");
  expect(edits).toContain("insert|delete|divide|merge|split");
  const tools = readFileSync("prototypes/presentation/src/table-tools.js", "utf8");
  expect(tools.match(/const tableBorderKinds =/g)).toHaveLength(1);
  expect(tools).toContain('diagonalDown:"斜下框线", diagonalUp:"斜上框线"');
  expect(tools).toContain("syncBorderPen(context)");
  expect(tools).toContain("event.shiftKey ? { ...borderTool, erase: true }");
});

it("表格图库预览和提交共用一次 Rust 样式变更，重排不触发指针预览", () => {
  const source = (name: string) =>
    readFileSync("prototypes/presentation/src/" + name, "utf8");
  const tools = source("table-tools.js");
  const gallery = tools.slice(
    tools.indexOf("function tablePresets("),
    tools.indexOf("function tablePreview("),
  );
  expect(gallery).toContain('chooseStyle({ kind: "style", id })');
  expect(gallery).toContain("populate(menu, gallery)");
  expect(gallery).toContain("b.onpointermove");
  expect(gallery).toContain("tableGalleryWindow?.tableId === table.id");
  expect(source("home-ribbon.js")).toContain('button.getAttribute("aria-pressed") === "true"');
  expect(gallery).not.toMatch(/onpointerenter|onmouseenter|onmouseover/);
  const preview = source("draft.rs")
    .split("pub fn preview_table_style(")[1]
    ?.split("pub fn change_table(")[0];
  expect(preview).toContain("TableOp::Style");
  expect(preview).toContain("crate::pptx::edit_table(");
  const patch = source("pptx/table.rs").split("fn change_grid(")[1];
  expect(patch).toMatch(
    /TableOp::Style \{ \.\. \} \| TableOp::ClearStyleOverrides/,
  );
  const editor = source("editor.html");
  expect(editor).toContain("original.structure_version !== target.version");
  expect(editor).toContain("target.slide");
});

it("原件和副本都在编辑队列内提交输入、测量并写盘，轮询不抢先接收结果", () => {
  const editor = readFileSync("prototypes/presentation/src/editor.html", "utf8");
  const saves = editor.slice(
    editor.indexOf("function saveDocument("),
    editor.indexOf('$("undo").onclick = action'),
  );
  expect(saves).toMatch(
    /return queueHistory\(async \(\) => \{\s*await commitNotes\(pendingNotes\(\)\);\s*await commit\(pendingEdits\(\)\);\s*await change\(\{ \.\.\.request, \.\.\.await measureAutoFitForSave\(\)/,
  );
  expect(saves).toContain('await saveDocument({ op: "save" })');
  expect(saves).toContain('await saveDocument({ op: "saveCopy", path: result.destination })');
  expect(editor.match(/await measureAutoFitForSave\(\)/g)).toHaveLength(1);
  expect(editor).toContain("!pendingHistory && !s.unchanged");
});

it("表格格式回包只续接未冲突的原格文字，失败时先清理外层预览", () => {
  const editor = readFileSync("prototypes/presentation/src/editor.html", "utf8");
  const transaction = editor.slice(
    editor.indexOf("const transaction =", editor.indexOf("function editTable(")),
    editor.indexOf("const apply = (edit,offset)"),
  );
  expect(transaction).toMatch(
    /finally \{[^{}]*tableFocus\?\.clearStylePreview\?\.\(\);\s*if \(restore\) restore\(\)/,
  );
  expect(transaction).toContain("result.rev === state.rev + 1");
  expect(transaction).toContain("receive(result, isFormatting ? payload.object : null)");
  const drafts = editor.split("function retainTableDrafts(")[1]?.split("function receive(")[0];
  expect(drafts).toContain("cell?.id !== oldCell.id || cell.cell.covered");
  expect(drafts).toMatch(
    /old\.version !== entry\.version \|\| old\.text !== current\.text\) continue;\s*entry\.version = current\.version/,
  );
  expect(drafts).toContain("retained.has(entry)");
  const commit = editor.split("async function commit(entries,")[1]?.split("if (deferRender)")[0];
  expect(commit).toContain("if (pending === entry) drafts.delete(key)");
  expect(commit).toContain("pending.version === entry.version");
  expect(drafts).toContain('$("tableDraftTexts").append(text)');
});

it("演示文稿批量读取恢复文件，连续改色复用旧批次并原子保存", () => {
  const draft = readFileSync("prototypes/presentation/src/draft.rs", "utf8");
  const recovery = readFileSync(
    "prototypes/presentation/src/draft/recovery.rs",
    "utf8",
  );
  const checkpoint = draft.split("pub fn checkpoint(")[1]?.split("pub fn recover(")[0];
  const restore = draft.split("fn restore_snapshot(")[1]?.split("fn require_preserved_imports(")[0];
  expect(restore).toMatch(/fs::read\(path\)\?[\s\S]*serde_json::from_slice\(&bytes\)/);
  expect(restore).toContain("serde_json::from_str::<Batch>(raw.get())");
  expect(restore).toContain("raw.to_owned()");
  expect(restore).toContain("to_raw_value(batch)?");
  expect(recovery).toContain("serde_json::from_slice(&bytes)");
  expect(checkpoint).not.toContain("self.history.clone()");
  expect(checkpoint).toContain("self.encode_history()?");
  expect(checkpoint).toMatch(/writer\.flush\(\)\?[\s\S]*sync_all\(\)\?[\s\S]*persist\(path\)/);
});

it("演示文稿按开发构建复用程序，首屏不等待字体枚举", () => {
  const service = readFileSync("src-tauri/src/presentation_service.rs", "utf8");
  const launcher = service
    .split("async fn open_editor(")[1]
    ?.split("pub async fn presentation_release(")[0];
  expect(service).toContain("dev_directory(&root)?");
  expect(launcher).toContain("Command::new(&executable)");
  expect(launcher).not.toContain("fs::copy(");
  expect(launcher).toContain('session.path().join("session.json")');
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const ribbon = readFileSync(
    "prototypes/presentation/src/home-ribbon.js",
    "utf8",
  );
  const sidecar = readFileSync("prototypes/presentation/src/main.rs", "utf8");
  const serve =
    sidecar.split("fn serve(")[1]?.split("fn send_editor_response(")[0] ?? "";
  expect(serve.split('op == "fontFamilies"')[0]).not.toContain("fonts::installed");
  expect(serve).toMatch(
    /if query_fonts =>[^]*?std::thread::spawn\(move \|\|[^]*?fonts::installed\(\)/,
  );
  const poll = editor.split("async function poll()")[1];
  expect(poll).toMatch(
    /render\(\);[^]*?requestAnimationFrame[^]*?new Event\("aaw:first-slide"\)/,
  );
  expect(ribbon).toMatch(
    /addEventListener\("aaw:first-slide"[^]*?cmd\(\{ op: "fontFamilies"/,
  );
});

it("表格和开始页共用字体列表，首帧不为全部字体排版，关闭时回收预览任务", () => {
  const ribbon = readFileSync("prototypes/presentation/src/home-ribbon.js", "utf8");
  const render = ribbon.slice(ribbon.indexOf("function displayFonts()"), ribbon.indexOf('void cmd({ op: "fontFamilies"'));
  expect(render).toContain("fontObserver.observe(button)");
  expect(render).not.toMatch(/style\.fontFamily|style\.setProperty\(["']font-family/);
  expect(ribbon).toContain("new window.IntersectionObserver");
  expect(ribbon).toContain("requestAnimationFrame(paintVisibleFonts)");
  expect(ribbon).toContain("fontObserver.disconnect()");
  expect(ribbon).toContain("window.cancelAnimationFrame(previewFrame)");
});

it("单个文本框和形状的属性响应校验版本，复用绘制器局部更新画布与缩略图", () => {
  const source = (name: string) =>
    readFileSync("prototypes/presentation/src/" + name, "utf8");
  const rust = source("main.rs");
  const editor = source("editor.html");
  const local = editor
    .split("function refreshShape(")[1]
    ?.split("let shapeWrites")[0];
  expect(rust).toContain("draft.single_shape_update(since, &target)");
  expect(rust).toContain(
    "dispatch_with_state(draft, v, human, editor_metadata)",
  );
  expect(editor).toContain("shapeSince: before.rev");
  expect(editor).toContain("shape && inSync && refreshShape(");
  expect(editor).toContain("!shapeWrites && !pendingHistory && !s.unchanged");
  expect(local).toContain("paintSheetObjects(canvas, slide");
  expect(local).toContain("paintSheetObjects(thumb, slide");
  expect(local).toContain("refreshHistoryControls()");
  expect(local).not.toMatch(/\b(?:paintCanvas|render|renderThumbnails|cmd)\(/);
});

it("批量框线操作按阶段合并，稳定选区只更新框线层", () => {
  const source = (name: string) => readFileSync("prototypes/presentation/src/" + name, "utf8");
  const rust = source("pptx/table.rs");
  const tools = source("table-tools.js");
  const editor = source("editor.html");
  const range = rust.split("pub(crate) fn edit_table(")[1]?.split("if let TableOp::Batch { edits } = operation")[0];
  const preview = rust.split("pub(crate) fn preview_borders(")[1]?.split("pub(crate) fn style_thumbnails(")[0];
  expect(preview).toContain("range_borders(self,");
  expect(preview).toContain("shared_borders(&self.rows");
  expect(preview).not.toMatch(/\b(?:edit_table_grid|restore_table|checkpoint)\(/);
  expect(source("main.rs").split("fn command_reads_draft(")[1]?.split("fn apply_draft_write(")[0])
    .toContain('"previewTableBorders"');
  expect(range).toContain("for edits in [paints, strokes]");
  expect(range).not.toMatch(/\bedit_table\(/);
  const patch = tools.split("function refreshTableLines(")[1]?.split("function tableMoveFrame(")[0];
  expect(patch).toContain("replaceTableLines(");
  expect(patch).not.toMatch(/\b(?:paintCanvas|render|renderThumbnails|selectTableRange)\(/);
  expect(editor).toMatch(/payload\.edit\.kind === "setBorders"[^]*?refreshTableLines\(focused, updated\)/);
});

it("表格边框与全字替换由 CLI 和编辑器共用 Rust 写入规则", () => {
  const source = (name: string) => readFileSync('prototypes/presentation/src/' + name, "utf8");
  const tools = source("table-tools.js");
  const table = source("pptx/table.rs");
  expect(tools).toContain("if (count < max)");
  expect(tools).not.toMatch(/count === max \? whole|recolorBorders|kind:\s*"setBorder(?:Paint|Stroke)"/);
  expect(tools).toContain('borderRequest(tool, context.area, range), mode: "range"');
  const pen = tools.slice(tools.indexOf("function tablePenControls("), tools.indexOf("function tableFrameControls("));
  expect(pen).toContain('kind: "setBorders", mode: key, range: "all"');
  expect(pen).not.toContain("borderTool = {");
  expect(tools).not.toContain("paint.popoverTargetElement");
  expect(tools.match(/strokePicker\(context, tool\.(?:width|dash)\)/g)).toHaveLength(4);
  expect(table).toContain("enum BorderMode");
  // 画布和属性写入必须按同一规则解析相邻格共用的边。
  const range = table.slice(table.indexOf("fn range_borders("), table.indexOf("pub(crate) fn edit_table("));
  const render = table.slice(table.indexOf("fn shared_borders("), table.indexOf("fn visible_border("));
  for (const consumer of [range, render]) expect(consumer).toContain("shared_border_style(");
  expect(source("main.rs")).toContain("color/width/dash");
  expect(tools).toContain("borderRequest(tool, area, sides[edge])");
  expect(tools).toContain("lines.before(layer)");
  expect(table).toContain("range_borders(table,");
  expect(table).toContain("cell_owners(&table.rows)");
  expect(table).toContain("cell_owners(rows)");
  const find = source("draft/find_text.rs");
  expect(find).toContain("literal_pattern(&self.find, self.whole_word, self.case_sensitive)");
  expect(find).toContain("literal_pattern(&edit.find, edit.whole_word, true)");
  expect(source("pptx/object_effects/xml.rs")).toContain("alpha_fill(edit, source, xml, t)?");
});

it("形状与文字特效复用 Rust 默认值和版本事务，预览不提交或重建画布", () => {
  const source = (name: string) => readFileSync(`prototypes/presentation/src/${name}`, "utf8");
  const fx = source("object-effects.js");
  const editor = source("editor.html");
  const main = source("main.rs");
  new Script(fx);
  expect(main).toContain('include_str!("object-effects.js")');
  expect(main).toContain("object_effects::editor_defaults()");
  expect(editor).toContain("objectEffects.mount(x,");
  expect(editor).toContain("objectEffects.mount(node,");
  expect(source("home-ribbon.js")).toContain("objectEffects.refresh()");
  const preview = fx.split("const makePreview =")[1]?.split("const commit =")[0];
  expect(preview).toContain("requestAnimationFrame(");
  expect(preview).not.toMatch(/\b(?:change|commit|cmd|render)\(/);
  expect(fx).not.toMatch(/\b(?:fetch|paintCanvas|cmd)\(/);
  expect(fx).toContain('property: "effects"');
  expect(fx).toContain('change({ op: "set", changes })');
  expect(fx).toContain("model.effects_version");
  expect(fx).toContain("slide.grouping_version");
  expect(editor).toContain("shapeHandlePresets[");
  expect(editor).toContain("dragShapeHandle(");
  expect(main).toContain('include_str!("shape-handles.js")');
  const complete = editor.replace("/* AAW_EMBED_OBJECT_EFFECTS */", fx)
    .replace("/* AAW_EMBED_THUMBNAILS */", () => source("thumbnails.js"))
    .replace("/* AAW_EMBED_HOME_RIBBON */", () => [source("home-ribbon.js"), source("selection-tools.js")].join("\n"))
    .replace("/* AAW_EMBED_TABLE_TOOLS */", () => source("table-tools.js"))
    .replace("/* AAW_EMBED_SHAPE_HANDLES */", () => source("shape-handles.js"));
  for (const script of complete.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script[1] ?? "");
});

it("PPTX 字体选择共用系统字体目录和选区解析，预览不写入草稿", () => {
  const source = (file: string) =>
    readFileSync(`prototypes/presentation/src/${file}`, "utf8");
  const ribbon = source("home-ribbon.js");
  const editor = source("editor.html");
  expect(source("main.rs")).toContain("fonts::installed()");
  expect(source("draft/text_flow.rs")).toContain("crate::fonts::slots(");
  expect(source("pptx/rich_text.rs")).toContain("edits.script_fonts");
  expect(editor).toContain("runFontLabel(shape, run)");
  expect(ribbon).toContain("runFontLabel(target.shape, run");
  expect(ribbon).not.toContain("for (const common of [");
  const preview = ribbon
    .split("function preview(family)")[1]
    ?.split("function chooseFont")[0];
  expect(preview).toContain("renderRunText(");
  expect(preview).not.toMatch(/\b(?:cmd|change|commit|format|recordFont)\(/);
});

it("独立 PPTX 编辑器使用 Desktop 控件 token，功能区命令与选区批注共用浮层样式", () => {
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const host = readFileSync(
    "src/plugins/office/ui/PresentationEditor.tsx",
    "utf8",
  );
  const ribbon = readFileSync(
    "prototypes/presentation/src/home-ribbon.js",
    "utf8",
  );
  for (const token of [
    "radius-control",
    "radius-popover",
    "radius-panel",
    "icon-unit",
  ]) {
    expect(host).toContain(
      `"${token}": "--${token === "icon-unit" ? "ui-" : ""}${token}"`,
    );
  }
  expect(host).toContain('"shadow-floating": "--shadow-md"');
  for (const selector of [
    ".toolbar-menu, #zoomPicker, #selectionTools, #selectionNote, #homeFindDialog",
    "main select::picker(select)",
  ]) {
    const rule = editor
      .split(selector)
      .slice(1)
      .map((part) => part.split("}")[0] ?? "");
    expect(
      rule.some(
        (body) =>
          body.includes("var(--editor-radius-popover)") &&
          body.includes("var(--editor-shadow-floating)"),
      ),
    ).toBe(true);
  }
  expect(editor).toMatch(/main dialog \{[^}]*var\(--editor-radius-panel\)/);
  for (const command of ["insertShape", "insertChart", "insertPlaceholder"]) {
    expect(ribbon).toMatch(new RegExp(`${command}: \\["\\w+Menu",`));
  }
  expect(editor).not.toMatch(/inspectorOpenTimer|inspectorPointerActive/);
  expect(editor).not.toContain('id="history"');
  expect(editor).toContain("state.history.findLast((b) => !b.undone)?.id");
  expect(editor).toContain(": state.redoTarget;");
  expect(editor).toContain("s.cell && !edited && historyShortcut(event, field)");
  expect(editor).toContain("function moveHistory(command) {\n      return queueHistory(");
  expect(editor).toContain("await change({ op: command, id })");
  expect(ribbon).toContain('op: "setParagraphBatch"');
  expect(ribbon).toContain("paragraphHost.append(paragraphControls)");
  expect(ribbon).toContain("button.append(ribbonIcon(icon))");
  expect(ribbon).toContain('mark.setAttribute("d", paragraphMarks[name])');
  expect(editor).toContain('label.prepend(ribbonIcon("lineSpace"))');
  expect(editor).toContain("choiceLabel.prepend(ribbonIcon(");
  expect(editor).toContain("stroke: var(--editor-focus)");
  expect(editor).toMatch(
    /\.inspector-paint-row\s*:is\([\s\S]*?border-radius: var\(--editor-radius-control\)/,
  );
  expect(editor).toMatch(
    /\.inspector-swatch input\s*\{[^}]*var\(--editor-radius-control\)/,
  );
  expect(editor).toMatch(
    /\.inspector-paint-type input\s*\{[^}]*accent-color: var\(--editor-focus\)/,
  );
  expect(editor).toMatch(
    /\.editor-footer \.footer-button:not\(\[hidden\]\)\s*\{[^}]*var\(--editor-radius-control\)/,
  );
  expect(editor).toContain('$("footerSlideshow").onclick = startPresentation(');
  expect(editor).toContain(
    '$("footerFitCanvas").onclick = () => setCanvasZoom(null)',
  );
  expect(editor).toMatch(
    /#inspectorBody\s*\{[^}]*overflow: auto;[^}]*scrollbar-gutter: stable;/,
  );
  expect(ribbon).toContain("sections.append(body)");
});

it("PPTX 选区浮条与属性面板复用画布、表格、文字和 Rust 批次入口", () => {
  const source = (name: string) => readFileSync(`prototypes/presentation/src/${name}`, "utf8");
  const tools = source("selection-tools.js");
  const editor = source("editor.html");
  const ribbon = source("home-ribbon.js");
  expect(source("main.rs")).toContain('include_str!("selection-tools.js")');
  expect(source("table-tools.js")).toContain("selectionTools.tablePanel(context)");
  expect(ribbon).toContain("selectionTools.install(chooseColor)");
  expect(ribbon).toContain("selectionTools.refresh()");
  expect(editor).toContain("selectionTools.members(slide)");
  expect(editor).toContain("selectionTools.localFrame(");
  expect(tools).toContain("shapeFrameEdits(shape, values, initial)");
  expect(tools).toContain("installTableColors(");
  expect(tools).toContain("tableBatch(context,");
  expect(tools).toMatch(/queueHistory\(\(\) => change\(\{\s*op:\s*"set",\s*changes/);
  expect(tools).not.toMatch(/\b(?:fetch|cmd|paintCanvas|render)\(|\.title\s*=/);
  const preview = tools.slice(tools.indexOf("function preview(values)"), tools.indexOf("const commit = action"));
  expect(preview).toContain("previewFrame");
  expect(preview).not.toMatch(/\b(?:queueHistory|change|save)\(/);
  expect(editor.match(/id="selectionTools"/g)).toHaveLength(1);
});

it("PPTX 属性开关、原位文本和插入入口复用同一编辑路径", () => {
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const ribbon = readFileSync(
    "prototypes/presentation/src/home-ribbon.js",
    "utf8",
  );
  for (const [command, menu] of [
    ["insertTextBox", "insertTextBoxMenu"],
    ["insertTable", "insertTableMenu"],
    ["insertShape", "homeShapeMenu"],
    ["insertChart", "homeChartMenu"],
  ]) {
    expect(editor).toContain(`popovertarget="${menu}"`);
    expect(ribbon).toContain(`${command}: ["${menu}",`);
  }
  expect(editor).toMatch(/id="closeInspector"[^>]+aria-label="关闭属性"/);
  expect(ribbon).toMatch(
    /closeInspector"\)\.onclick[^]*?setInspectorOpen\(false\)/,
  );
  expect(ribbon).toContain('$("inspectorText").append($(id))');
  expect(ribbon).toContain('$("inspectorPaint").append($(id))');
  expect(editor.match(/field\.dataset\.inlineText = ""/g)).toHaveLength(1);
  expect(editor).toContain(
    'addEventListener("aaw:edit-slide-text", (event) => editHere(event, false, event.detail))',
  );
  expect(editor).toContain('dispatchEvent(new Event("aaw:edit-slide-text"))');
  expect(editor).toContain(
    'new CustomEvent("aaw:edit-slide-text", { bubbles: true, detail: offset })',
  );
  expect(editor).toContain("return editHere(e, false)");
  expect(ribbon).toContain("return placeTable(rows, cols)");
  expect(editor).toContain('placeTable($("newTableRows").valueAsNumber');
  expect(editor).toContain('beginObjectPlacement("放置表格"');
  expect(editor).toContain('beginObjectPlacement("放置形状"');
  expect(editor).toContain("placement.place(frame, [...start, ...end], bind)");
});

it("正式安装包包含语音和唯一的 PPTX 编辑器，沿用现有更新通道", () => {
  const workflow = readFileSync("../.github/workflows/desktop.yml", "utf8");
  const verifier = readFileSync("scripts/test-package-contents.ps1", "utf8");
  expect(workflow).not.toMatch(/portable\.zip|AAW_FULL_OFFLINE|desktop-update-full-offline/);
  expect(workflow).toContain('VITE_FULL_OFFLINE = "1"');
  expect(workflow).toContain("--features full-offline");
  expect(workflow).toContain("src-tauri/tauri.full-offline.conf.json");
  expect(workflow).toMatch(/prepare-ci\.ps1[\s\S]+npm run tauri -- build[\s\S]+test-package-contents\.ps1[\s\S]+\$checksums =/);
  expect(verifier).toContain("tinyasr/zh.tzf");
  expect(verifier).toContain("aaw-voice.exe");
  expect(workflow).toContain("./scripts/test-package-contents.ps1 -Installer");
  expect(workflow).toContain(
    "-SlidesBinary prototypes/presentation/dist/aaw-slides.exe",
  );
  expect(verifier).toContain("$setup.Length -gt 512MB");
  expect(verifier).toContain("$editors.Count -ne 1");
  expect(verifier).toContain(
    "$slidesArchive = if ($ComponentCache) { $ComponentCache } else { $archive.FullName }",
  );
  expect(verifier).toContain(
    "$slidesEntry = if ($ComponentCache) { 'aaw-slides.exe' } else { $editors[0] }",
  );
  expect(verifier).toContain(
    "(Get-ArchiveEntrySHA256 $archive.FullName $inner) -cne (Get-FileHash $ComponentCache).Hash",
  );
  expect(verifier).toContain("if (!$Delta -and $setup.Length -gt 192000000)");
  expect(verifier).toContain(
    "(Get-ArchiveEntrySHA256 $slidesArchive $slidesEntry) -cne $builtSlidesHash",
  );
});

it("PPTX 形状和字体工具复用文稿渲染与格式化能力", () => {
  const source = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const ribbon = readFileSync(
    "prototypes/presentation/src/home-ribbon.js",
    "utf8",
  );
  const service = readFileSync("prototypes/presentation/src/main.rs", "utf8");
  expect(source).not.toContain('list="homeFonts"');
  for (const name of [
    "homeFontChoices",
    "homeSizeChoices",
    "homeHighlightMenu",
    "homeColorMenu",
    "homeSpacingMenu",
  ]) {
    expect(source).toMatch(
      new RegExp(`id="${name}" class="toolbar-menu[^"]*" popover`),
    );
  }
  expect(ribbon).toContain("installHomeTypography(format)");
  expect(ribbon).toContain('cmd({ op: "fontFamilies" })');
  expect(service).toContain("kind.default_guides()");
  const gallery =
    ribbon
      .split("function shapeGalleryIcon(")[1]
      ?.split("function installInsertMenus")[0] ?? "";
  expect(gallery).toContain("shapeLayout(");
  expect(gallery).toContain("connectorCorners(");
  expect(gallery).toContain("icon.getBBox()");
  expect(gallery).not.toContain("drawShape(");
  expect(gallery).not.toContain('ribbonIcon("shape")');
  const placement =
    source
      .split("function paintObjectPlacement(")[1]
      ?.split("function pathSegment(")[0] ?? "";
  expect(placement).toContain("drawShape(");
  expect(placement).toContain("connectorCorners(");
  expect(placement).toContain("routePath(");
});

it("PPTX 格式控件共用图形预览，色标只在拖动结束时提交", () => {
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const ribbon = readFileSync(
    "prototypes/presentation/src/home-ribbon.js",
    "utf8",
  );
  expect(editor).toContain("formatPicker(select, shapeGalleryIcon)");
  expect(editor).toContain("formatPicker(mask, shapeGalleryIcon)");
  expect(ribbon).toContain(
    "button.replaceChildren(shapeGalleryIcon(option, arrow))",
  );
  expect(editor.match(/connectorSnap\(sheet,/g)).toHaveLength(3);
  expect(editor).toContain("target: p.id, index: p.site");
  expect(editor).toContain("drag, bind,");
  expect(editor).toContain(
    "dashSample(option.value, geometry.lineDashPattern)",
  );
  expect(editor).toContain("marker.setPointerCapture(pointer)");
  expect(editor).toMatch(
    /if \(commit && marker\.isConnected && next !== stop\.position\)\s+void action\(\(\) => moveStop\(index, next\)\)\(\)/,
  );
  expect(editor).not.toContain(
    "#cropEditor[hidden] + #pictureAppearanceEditor",
  );
  expect(editor).toContain('$("pictureAppearanceEditor").hidden = !canCrop');
});

it("PPTX 缩略图和属性栏共用抽屉动画，选中指示器只动画 transform", () => {
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const ribbon = readFileSync(
    "prototypes/presentation/src/home-ribbon.js",
    "utf8",
  );
  expect(editor).toContain('createPptxDrawer($("slideList"), "left"');
  expect(editor).toContain('createPptxDrawer($("inspector"), "right"');
  const drawer =
    editor.match(
      /function createPptxDrawer[\s\S]*?(?=if \(desktopOrigin !== null\))/,
    )?.[0] ?? "";
  expect(drawer).toContain('matchMedia("(prefers-reduced-motion: reduce)")');
  expect(drawer).toContain("panel.animate([{ translate:");
  expect(drawer.match(/setDocked\(open\)/g)).toHaveLength(1);
  expect(drawer).toMatch(/const settle = [^}]*setDocked\(open\)/);
  expect(
    editor.match(/class="inspector-selection-marker" aria-hidden="true"/g),
  ).toHaveLength(3);
  expect(ribbon).toContain("moveSelectionMarker(group, true)");
  expect(editor).toContain("moveSelectionMarker(toolbarTabs, true)");
  expect(ribbon).toContain("marker.animate([{ transform:");
});

it("PPTX 静态及动态表单共享 Desktop 箭头、输入框和主题", () => {
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const ribbon = readFileSync(
    "prototypes/presentation/src/home-ribbon.js",
    "utf8",
  );
  const host = readFileSync(
    "src/plugins/office/ui/PresentationEditor.tsx",
    "utf8",
  );
  const icons = readFileSync("src/shared/ui/icons.tsx", "utf8");
  const css = editor.split("<style>")[1]!.split("</style>")[0]!;
  expect(editor + ribbon).not.toMatch(
    /[▼▾⏷]|border-top: 3px solid currentColor/,
  );
  const path = "m6 9 6 6 6-6";
  expect(icons).toContain(path);
  const icon = readFileSync(
    "prototypes/presentation/src/chevron-down.svg",
    "utf8",
  );
  const server = readFileSync("prototypes/presentation/src/main.rs", "utf8");
  expect(icon).toContain(path);
  expect(server).toContain('path == "/chevron-down.svg"');
  expect(css).toContain('--down-icon: url("/chevron-down.svg")');
  expect(editor).not.toContain('<select id="animationReplacement"');
  for (const id of ["addAnimation", "animationReplacement"]) {
    expect(editor).toContain(
      `id="${id}" type="button" popovertarget="animationGallery"`,
    );
  }
  expect(css).toMatch(
    /#animationPreviewDialog \.preview-heading h3\s*\{[^}]*flex: 1/,
  );
  for (const selector of [
    "#animationReplacement::after",
    "main select::picker-icon",
    "details > summary::before",
    ".home-value-field button::after",
    ".home-paragraph-controls button[popovertarget]::after",
  ]) {
    const rule = css.split(selector)[1]!.split("}")[0];
    expect(rule).toContain("mask: var(--down-icon)");
    expect(rule).toContain("var(--editor-icon-unit)");
  }
  expect(host).toContain('"field-line": "--color-line-strong"');
  expect(host).toContain('"arrow-color": "--color-ink-faint"');
  const inputs = css.split("main :where(input:not([type])")[1]!.split("}")[0];
  expect(inputs).toContain("[type=number]");
  expect(inputs).toContain("var(--editor-field-line)");
  expect(inputs).toContain("var(--editor-radius-control)");
  expect(inputs).toContain("min-height: 32px");
});

it("动画面板在标题下独立滚动，动作路径预览不撑宽窄栏", () => {
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const pane = editor
    .split("#inspector > #animationsDialog[open] {")[1]!
    .split("}")[0];
  const row = editor.split("#animationMotionPoints label {")[1]!.split("}")[0];
  expect(row).toContain("grid-template-columns: minmax(0, 1fr) min(45%, 80px)");
  expect(row).toContain("align-items: center");
  expect(pane).toContain("height: 100%");
  expect(pane).toContain("min-height: 0");
  expect(pane).toContain("overflow: auto");
  expect(editor).toMatch(/#animationMotionPreview\s*\{\s*width: min\(100%,/);
});
