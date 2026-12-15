/* global lineDashNames, formatPicker, dashSample, arrangeSelection, readOnly, closeRibbonMenus, hostTableTypography, installTableColors, $, action, agentEditing, cellPosition, cellTable, CSS, KeyboardEvent, desktopEditing, document,
   editableTextAnchor, emuPerPixel, handingOff, insertTable, installSecondaryRibbon, ribbonIcon, tableBorders, installRibbonPopover, Option, page, paintCanvas,
   regionMode, restoreInlineCaret, select, selected, selectTableRange, drawBackgroundGradient, paintSheetObjects,
   scheduleSelectionTools, splitContext:writable, state, textOrientationOptions, toolCategories, window */
// 画布、工具栏和剪贴板共用选区与带版本校验的表格操作。
let tableFocus = null;
let previousTab;
let ribbonCleanup = [];
function selectWholeTable(context) {
  if (!context) return;
  const { table } = context;
  select(table.rows[0][0], false);
  selectTableRange(table.rows.at(-1).at(-1));
  tableFocus.whole = true;
  tableTabs(tableFocus);
  $("canvas").focus({ preventScroll: true });
  $("selection").textContent = "已选择整张表格";
  tableMoveFrame();
}
function tableRibbon(root, groups) {
  const sections = [];
  for (const [name, controls] of groups) {
    const group = document.createElement("div");
    group.className = "home-group secondary-ribbon-group table-section";
    group.ariaLabel = name;
    group.setAttribute("role", "group");
    for (const [control, icon] of controls) {
      if (!control) continue;
      if (icon) {
        control.classList.add("home-tile");
        control.prepend(ribbonIcon(icon));
      }
      group.append(control);
    }
    if (group.children.length) {
      root.append(group);
      sections.push(group);
    }
  }
  ribbonCleanup.push(installSecondaryRibbon(root.id, [], sections));
}
function tableStack(...controls) {
  const box = document.createElement("div");
  box.className = "table-stack";
  box.append(...controls);
  return box;
}
// 每个入口持有同一组选区命令。属性栏关闭、工具组折叠都不会改变命令的作用范围。
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器的表格属性栏调用。
function tableCommands(context) {
  const { table, cell, area, apply, selection } = context;
  const { row, col, rows, cols } = area;
  const commands = new Map();
  const add = (key, label, execute, enabled = true) => {
    const disabled = !enabled || tableLocked(table);
    commands.set(key, {
      key,
      label,
      disabled,
      run: action(() => {
        if (disabled || tableLocked(table) || tableFocus !== context) return;
        closeRibbonMenus();
        return execute();
      }),
    });
  };
  const whole = { kind: "deleteTable" };
  const [y, x] = cellPosition(table, cell);
  const offset = [row - y - 1, col - x - 1];
  const repeated = (kind, at, count) =>
    count === 1
      ? { kind, at }
      : {
          kind: "batch",
          edits: Array.from({ length: count }, () => ({ kind, at })),
        };
  add("deleteTable", "删除表格", () => apply(whole));
  for (const [axis, label, at, count, max, before, after] of [
    ["Row", "行", row, rows, table.rows.length, "上方", "下方"],
    ["Column", "列", col, cols, table.rows[0].length, "左侧", "右侧"],
  ]) {
    if (count < max)
      add("delete" + axis, "删除" + label, () =>
        apply(repeated("delete" + axis, at, count), offset),
      );
    const extent = selection ? count : 1;
    add("before" + axis, before + "插入" + label, () =>
      apply(
        repeated("insert" + axis, at, extent),
        axis === "Row" ? [extent, 0] : [0, extent],
      ),
    );
    add("after" + axis, after + "插入" + label, () =>
      apply(repeated("insert" + axis, at + count, extent)),
    );
  }
  add(
    "merge",
    "合并所选单元格",
    () => apply({ kind: "merge", ...area }, offset),
    context.items.length > 1,
  );
  const merged = context.items.filter(
    (c) => c.cell.row_span > 1 || c.cell.col_span > 1,
  );
  add(
    "split",
    "拆分单元格",
    () => {
      if (merged.length)
        return tableBatch(
          context,
          merged.map((item) => ({
            kind: "split",
            ...cellAddress(table, item),
          })),
        );
      if (splitContext) return;
      splitContext = context;
      $("tableDialogTitle").textContent = "拆分单元格";
      $("confirmTable").textContent = "拆分";
      $("newTableRows").value = "1";
      $("newTableCols").value = "2";
      $("tableDialog").showModal();
    },
    merged.length > 0 || context.items.length === 1,
  );
  return commands;
}
function tableLocked(table) {
  return readOnly || agentEditing || handingOff || !table.can_edit_structure;
}
function cellAddress(table, item) {
  const [y, x] = tableGrid(table).positions.get(item.id);
  return { row: y + 1, col: x + 1 };
}
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器的表格属性栏调用。
function tableItems({ table, area: { row, col, rows, cols } }) {
  return table.rows
    .slice(row - 1, row - 1 + rows)
    .flatMap((line) => line.slice(col - 1, col - 1 + cols))
    .filter((c) => !c.cell.covered);
}
function tableBatch(context, edits) {
  if (edits.length)
    return context.apply(
      edits.length === 1 ? edits[0] : { kind: "batch", edits },
    );
}
function tableCommon(items, read) {
  const value = read(items[0]);
  const key = JSON.stringify(value);
  return items.every((item) => JSON.stringify(read(item)) === key)
    ? value
    : undefined;
}
function tableFill(context, fill) {
  return context.apply(({table, items}) => {
    const edits = items.filter(c => fill !== null || c.cell.direct_fill).map(c => ({
      kind: "setCellFill", ...cellAddress(table, c),
      fill: typeof fill === "function" ? fill(c) : fill,
    }));
    return edits.length > 1 ? {kind:"batch", edits} : edits[0];
  });
}
function tableBody(context, property, text) {
  const anchor = property === "textAnchor";
  return context.formatCells(items => items
    .filter(
      (c) => (anchor ? editableTextAnchor(c) : c.cell.orientation) !== text,
    )
    .map((c) => ({
      object: c.id,
      property,
      text,
      version:
        (anchor ? c.text_anchor_version : c.text_orientation_version) ?? 0,
    })));
}
function tableButton(context, label, run, icon) {
  const b = document.createElement("button");
  b.type = "button";
  b.disabled = tableLocked(context.table);
  if (run) b.onclick = action(run);
  if (icon) b.append(ribbonIcon(icon));
  b.append(label);
  return b;
}
function tableMenu(context, label, id, parent) {
  const trigger = tableButton(context, label);
  const menu = document.createElement("div");
  menu.className = "toolbar-menu";
  menu.popover = "auto";
  menu.id = id;
  trigger.setAttribute("popovertarget", id);
  parent.append(menu);
  installRibbonPopover(menu, trigger);
  return { trigger, menu };
}
function tableCommandButton(context, key, icon) {
  const { label, run, disabled } = context.commands.get(key);
  const b = tableButton(context, label);
  b.dataset.tableCommand = key;
  b.disabled = disabled;
  b.onclick = run;
  if (icon) {
    b.replaceChildren(ribbonIcon(icon));
    b.ariaLabel = b.dataset.hint = label;
    b.dataset.tableShortcut = key;
  }
  if (key.startsWith("before")) b.dataset.reverse = "";
  return b;
}
// 顶栏与浮条共用当前画笔和边框范围。颜色命令只改颜色，范围命令才应用线宽、线型。
const tablePaint = { fill: "#4472C4", range: "all" };
function tableColorControl(context, label, input, purpose) {
  const box = document.createElement("span");
  box.className = "table-palette";
  const menu = document.createElement("div");
  menu.className = "toolbar-menu home-tone-menu";
  menu.popover = "auto";
  const b = tableButton(context, "", null, "palette");
  b.ariaLabel = b.dataset.hint = purpose === "border" ? "选择边框颜色" : label;
  b.disabled ||= input.disabled;
  b.popoverTargetElement = menu;
  const paint = () => box.style.setProperty("--table-color", input.value);
  input.addEventListener("input", paint);
  input.addEventListener("table-color-sync", paint);
  paint();
  input.hidden = true;
  if (purpose === "border") {
    box.classList.add("table-pen-color");
    const apply = tableButton(context, "", () => input.dispatchEvent(new Event("input")));
    apply.ariaLabel = label;
    apply.dataset.hint = "应用边框颜色";
    box.append(apply);
  }
  box.append(input, b, menu);
  installRibbonPopover(menu,b);
  installTableColors(menu, () => input.value, value => {
    if (tableFocus !== context || tableLocked(context.table)) return;
    input.value = value;
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new Event("change"));
    if (purpose === "fill") tablePaint.fill = value;
  }, null);
  return box;
}
function borderRequest(tool, { row, col, rows, cols }, range) {
  return { kind: "setBorders", area: [row, col, rows, cols], range, erase: !!tool.erase,
    color: tool.color.value, widthPt: Number(tool.width.value), dash: tool.dash.value };
}
function applyTableBorders(context, tool, range) {
  if (context !== tableFocus || tableLocked(context.table)) return;
  tablePaint.range = range;
  borderTool = null;
  syncBorderPen(context);
  closeRibbonMenus();
  return context.apply({ ...borderRequest(tool, context.area, range), mode: "range" });
}
function tablePaintControls(context, parent, tool, floating) {
  const prefix = floating ? "float" : "table";
  const borders = tableMenu(context, "", prefix+"BordersMenu", parent);
  tableBordersControl(context, borders.menu, tool);
  const border = document.createElement("span");
  border.className = "table-split table-edge-split";
  const apply = tableButton(context, floating ? "" : "边框线",
    () => applyTableBorders(context, tool, tablePaint.range), "table");
  apply.ariaLabel = "边框线";
  if (floating) apply.dataset.compact = "true";
  context.borderButtons.push(apply);
  syncBorderPen(context);
  borders.trigger.className = "table-caret";
  borders.trigger.ariaLabel = borders.trigger.dataset.hint = "边框范围";
  border.append(apply, borders.trigger);
  const split = (isFill) => {
    const label = isFill ? "填充颜色" : "边框颜色";
    const {trigger,menu} = tableMenu(context,"",prefix+(isFill?"ColorMenu":"LineMenu"),parent);
    menu.classList.add("home-tone-menu");
    const applyColor = (color) => {
      if (tableFocus !== context || tableLocked(context.table)) return;
      closeRibbonMenus();
      if (isFill) {
        tablePaint.fill = color;
        return tableFill(context,{color:color==="none"?null:color,opacity:1});
      }
      tool.color.value = color;
      tool.color.dispatchEvent(new Event("input"));
      return;
    };
    const paint = tableButton(context, "", () => applyColor(isFill ? tablePaint.fill : tool.color.value),
      isFill ? "cellFill" : "penLine");
    paint.ariaLabel = label;
    paint.dataset.hint = isFill ? label : "应用边框颜色";
    const showColor = () => {
      const color = isFill ? tablePaint.fill : tool.color.value;
      paint.style.setProperty("--table-color", color === "none" ? "linear-gradient(155deg,transparent 45%,red 45% 55%,transparent 55%)" : color);
    };
    showColor();
    if (!isFill) {
      tool.color.addEventListener("input",showColor);
      tool.color.addEventListener("table-color-sync",showColor);
    }
    if (!floating && !isFill) paint.append("边框色");
    trigger.ariaLabel = trigger.dataset.hint = "选择"+label;
    trigger.className = "table-caret";
    const box = document.createElement("span");
    box.className = "table-split";
    box.append(paint,trigger);
    installTableColors(menu, () => isFill ? tableCommon(context.items,c=>c.cell.fill_style?.color) : tool.color.value,
      applyColor,isFill?"无填充":null);
    return box;
  };
  return {fill:split(true), line:split(false), border};
}
function tableShortcuts(context, tool) {
  const tools = $("selectionTools");
  const host = document.createElement("div");
  host.className = "table-float";
  host.dataset.tableShortcut = "toolbar";
  const menus = document.createElement("div");
  tools.after(menus);
  ribbonCleanup.push(()=>menus.remove());
  const {fill,line,border} = tablePaintControls(context,menus,tool,true);
  const key = context.items.some(c=>c.cell.row_span>1 || c.cell.col_span>1) && context.items.length===1 ? "split" : "merge";
  const merge = tableCommandButton(context,key,key==="merge"?"mergeCells":"splitCells");
  const {trigger,menu} = tableMenu(context,"","tableVerticalMenu",menus);
  trigger.className = "table-caret";
  trigger.ariaLabel = trigger.dataset.hint = "垂直对齐";
  trigger.append(ribbonIcon("verticalAnchor"));
  for(const [label,value] of [["顶端对齐","t"],["垂直居中","ctr"],["底端对齐","b"]]) {
    const b = tableButton(context,label,()=>{
      closeRibbonMenus();
      return tableBody(context,"textAnchor",value);
    });
    b.setAttribute("aria-pressed",String(tableCommon(context.items,editableTextAnchor)===value));
    menu.append(b);
  }
  host.append(fill,line,border,merge,trigger);
  tools.append(host);
  scheduleSelectionTools();
}
function placeTableHistory() {
  const target = document.querySelector("[data-current-tool-group] .table-history") ??
    $("startTools").querySelector(".home-history");
  if ($("undo").parentElement !== target) target.prepend($("undo"), $("redo"));
}
function tableHistory() {
  const box = tableStack();
  box.classList.add("table-history");
  return box;
}

function tableCentimeters(context, label, pixels, applySize, min = 0.0001) {
  const field = document.createElement("label");
  field.className = "table-measure";
  const input = document.createElement("input");
  let cm = pixels === undefined ? null : Number(((pixels * 2.54) / 96).toFixed(4));
  let display = cm === null ? "" : cm.toFixed(2);
  Object.assign(input, {
    type: "number", min: String(min), step: "any", required: true,
    value: display, placeholder: "混合", disabled: tableLocked(context.table),
    ariaLabel: label + "（厘米）",
  });
  let dirty = false;
  const submit = action(async () => {
    if (!dirty || Number(input.value) === cm && input.value !== "") {
      input.value = display;
      dirty = false;
      return;
    }
    if (!input.reportValidity()) return;
    dirty = false;
    // 快速连按增减时，下一次从刚提交的值继续。
    cm = input.valueAsNumber;
    display = cm.toFixed(2);
    await applySize((cm * 96) / 2.54);
  });
  input.onfocus = () => {
    if (!dirty && cm !== null && input.value === display) {
      input.value = String(cm);
      input.select();
    }
  };
  input.oninput = () => { dirty = true; };
  input.onblur = submit;
  const step = (delta) => {
    const value = !dirty && cm !== null ? cm : input.valueAsNumber || 0;
    input.value = String(Number(Math.max(min, value + delta).toFixed(4)));
    dirty = true;
  };
  input.onkeydown = (event) => {
    if (event.key === "Escape" || event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") dirty = false;
      input.blur();
    } else if (["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      step(event.key === "ArrowUp" ? 0.1 : -0.1);
    }
  };
  const box = document.createElement("span");
  box.className = "table-measure-box";
  const unit = document.createElement("span");
  unit.textContent = "厘米";
  box.append(input, unit);
  for (const sign of [1,-1]) {
    const b = tableButton(context, "", () => {
      step(sign * 0.1);
      return submit();
    });
    b.ariaLabel = b.dataset.hint = (sign > 0 ? "增加" : "减少") + label;
    b.onmousedown = e => e.preventDefault();
    box.append(b);
  }
  field.append(label, box);
  return field;
}
function tableLayout(context, layout) {
  const { table, area: { row, col, rows, cols } } = context;
  const { trigger: remove, menu } = tableMenu(context, "删除", "tableDeleteMenu", layout);
  for (const key of ["deleteColumn", "deleteRow", "deleteTable"])
    if (context.commands.has(key)) menu.append(tableCommandButton(context, key));
  const inserts = ["beforeRow", "afterRow", "beforeColumn", "afterColumn"].map(
    (key, i) => {
      const b = tableCommandButton(context, key);
      b.replaceChildren(ribbonIcon(i < 2 ? "insertRow" : "insertColumn"),
        ["在上方插入行","在下方插入行","在左侧插入列","在右侧插入列"][i]);
      return b;
    },
  );
  const sizes = [], distribute = [];
  for (const horizontal of [false, true]) {
    const tracks = tableSizes(table, horizontal);
    const start = (horizontal ? col : row) - 1;
    const count = horizontal ? cols : rows;
    const current = tracks.slice(start, start + count);
    const resize = (px) => tableBatch(context,
      current.map((_, i) => dimensionEdit(horizontal, start + i, px)));
    sizes.push(tableCentimeters(context, horizontal ? "列宽" : "行高",
      tableCommon(current, (n) => Math.round(n * emuPerPixel) / emuPerPixel), resize));
    const average = tableButton(context, horizontal ? "均分列宽" : "均分行高",
      () => resize(current.reduce((s, n) => s + n, 0) / count), horizontal ? "evenCols" : "evenRows");
    average.disabled ||= count < 2;
    distribute.push(average);
  }
  const margins = tableMenu(context,"单元格边距","tableMarginsMenu",layout);
  tableMargins(context,margins.menu);
  const direction = tableMenu(context,"文字方向","tableDirectionMenu",layout);
  for (const [key,label] of textOrientationOptions) {
    const b = tableButton(context,label,() => {
      closeRibbonMenus();
      return tableBody(context,"textOrientation",key);
    });
    b.dataset.orientation = key;
    b.setAttribute("aria-pressed", String(tableCommon(context.items,c=>c.cell.orientation) === key));
    direction.menu.append(b);
  }
  const align = tableMenu(context, "对齐","tableAlignMenu",layout);
  align.menu.addEventListener("beforetoggle", e => {
    if(e.newState!=="open") return;
    align.menu.replaceChildren();
    for (const group of $("arrangeObjects").querySelectorAll("optgroup:not([id])")) {
      const header = document.createElement("div");
      header.className = "home-color-label";
      header.textContent = group.label;
      align.menu.append(header);
      for(const option of group.children) {
        const b = tableButton(context,option.textContent,() => {
          closeRibbonMenus();
          return arrangeSelection(option);
        });
        b.disabled ||= option.disabled;
        b.dataset.align = option.value;
        align.menu.append(b);
      }
    }
  });
  const order = Array.from($("stackCommands").children, (option,i) =>
    tableButton(context, option.textContent, () => {
      closeRibbonMenus();
      return context.reorder(option.value);
    },i < 2 ? "layerUp" : "layerDown"));
  const extra = tableMenu(context,"更多表格操作","tableExtraMenu",layout);
  extra.trigger.replaceChildren(ribbonIcon("more"));
  extra.trigger.ariaLabel = extra.trigger.dataset.hint = "更多表格操作";
  extra.menu.append(
    tableButton(context,"选择表格",()=>{ closeRibbonMenus(); selectWholeTable(context); },"table"),
    tableFitButton(context),order[0],order[3]);
  const merge = tableCommandButton(context,"merge");
  merge.replaceChildren(ribbonIcon("mergeCells"), "合并单元格");
  const split = tableCommandButton(context,"split");
  split.prepend(ribbonIcon("splitCells"));
  tableRibbon(layout, [
    ["历史",[[tableHistory()]]],
    ["行和列", [[remove, "deleteTable"], [tableStack(...inserts)]]],
    ["合并", [[tableStack(merge,split)]]],
    ["单元格大小", [[tableStack(...sizes)], [tableStack(...distribute)]]],
    ["单元格", [[margins.trigger,"cellMargins"], [direction.trigger,"cellDirection"]]],
    ["排列", [[align.trigger,"objectAlign"],[tableStack(order[1],order[2])],[extra.trigger]]],
  ]);
}
const tableBorderKinds = {
  none:"无框线", all:"所有框线", outside:"外侧框线", inside:"内部框线",
  top:"上框线", bottom:"下框线", left:"左框线", right:"右框线",
  horizontal:"内部横框线", vertical:"内部竖框线", diagonalDown:"斜下框线", diagonalUp:"斜上框线",
};
const tableSides = ["top", "right", "bottom", "left"];
function tableBorderIcon(kind) {
  const icon = ribbonIcon("table");
  icon.firstElementChild.setAttribute("d", "M2 2H22V22H2ZM12 2V22M2 12H22");
  icon.firstElementChild.setAttribute("opacity", ".24");
  icon.firstElementChild.setAttribute("stroke-width", "1.5");
  const stroke = icon.firstElementChild.cloneNode();
  stroke.setAttribute(
    "d",
    {
      top: "M2 2H22",
      bottom: "M2 22H22",
      left: "M2 2V22",
      right: "M22 2V22",
      horizontal: "M2 12H22",
      vertical: "M12 2V22",
      inside: "M2 12H22M12 2V22",
      outside: "M2 2H22V22H2Z",
      all: "M2 2H22V22H2ZM2 12H22M12 2V22",
      diagonalDown: "M2 2L22 22",
      diagonalUp: "M2 22L22 2",
      none: "M4 12H6M11 12H13M18 12H20",
    }[kind],
  );
  if (kind === "none") icon.firstElementChild.setAttribute("stroke-dasharray","2 3");
  stroke.removeAttribute("opacity");
  stroke.setAttribute("stroke-width", "2");
  icon.append(stroke);
  return icon;
}
function syncBorderPen(context) {
  const {range} = tablePaint;
  const name = tableBorderKinds[range];
  for (const button of context.borderButtons) {
    if (button.dataset.borderKind) {
      button.setAttribute("aria-pressed", String(button.dataset.borderKind === range));
    } else {
      button.replaceChildren(tableBorderIcon(range), button.dataset.compact ? "" : "边框线");
      button.dataset.hint = "应用" + name;
    }
  }
  for (const tool of context.pens) {
    for (const status of tool.previews ?? []) {
      const sample = dashSample(tool.dash.value);
      sample.style.color = tool.color.value;
      sample.firstElementChild.setAttribute("stroke-width", String(Number(tool.width.value) / 0.75));
      status.replaceChildren(sample, name + " · " + tool.width.value + " 磅");
    }
  }
  for (const [i, b] of (context.modeButtons ?? []).entries())
    b.setAttribute("aria-pressed", String(borderTool?.erase === Boolean(i)));
  updatePenCursor();
}
function tableBordersControl(context, parent, tool) {
  const grid = document.createElement("div");
  grid.className = "table-border-choices";
  const menu = parent.classList.contains("toolbar-menu");
  const {row, col} = context.area;
  const hasRow = context.items.some(c => cellAddress(context.table, c).row > row);
  const hasColumn = context.items.some(c => cellAddress(context.table, c).col > col);
  const unavailable = {horizontal:!hasRow,vertical:!hasColumn,inside:!hasRow && !hasColumn};
  if (unavailable[tablePaint.range]) tablePaint.range = "all";
  context.borderButtons ??= [];
  const status = document.createElement("div");
  status.className = "table-pen-preview";
  parent.append(status);
  (tool.previews ??= []).push(status);
  for (const [kind, label] of Object.entries(tableBorderKinds)) {
    const b = tableButton(context, menu ? label : "", () => applyTableBorders(context, tool, kind));
    b.dataset.borderKind = kind;
    b.ariaLabel = b.dataset.hint = label;
    b.disabled ||= !!unavailable[kind];
    context.borderButtons.push(b);
    b.prepend(tableBorderIcon(kind));
    grid.append(b);
  }
  parent.append(grid);
  syncBorderPen(context);
  return grid;
}
function tableMargins(context, parent) {
  const labels = ["上", "右", "下", "左"];
  const group = document.createElement("div");
  group.className = "table-margins";
  const fields = labels.map((name, i) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    const n = tableCommon(context.items, (c) => c.cell.padding[i]);
    const initial = n === undefined ? "" : String(+(n * 0.75).toFixed(4));
    Object.assign(input, {
      type: "number",
      min: "0",
      max: "4032",
      step: "any",
      value: initial,
      placeholder: "混合",
      ariaLabel: name + "边距 (pt)",
      disabled: tableLocked(context.table),
    });
    label.append(name + "边距", input, "pt");
    group.append(label);
    return { input, initial };
  });
  const apply = tableButton(context, "应用边距", () => {
    if (!fields.every(({ input }) => input.reportValidity())) return;
    const edits = fields.map(({ input, initial }) =>
      input.value && input.value !== initial
        ? Math.round(input.valueAsNumber * 12700)
        : null,
    );
    if (edits.every((n) => n === null)) return;
    return context.apply({ kind: "margins", ...context.area, padding: edits });
  });
  parent.append(group, apply);
}
function tableDesign(context, design) {
  const { table, apply } = context;
  const flags = [
    "firstRow",
    "lastRow",
    "firstCol",
    "lastCol",
    "bandRow",
    "bandCol",
  ];
  const toggles = tableStack(
    ...["标题行", "汇总行", "第一列", "最后一列", "镶边行", "镶边列"].map(
      (name, i) => {
        const b = tableButton(context, name, () =>
          apply(({ table }) => ({
            kind: "styleFlags",
            ...Object.fromEntries(
              flags.map((key, j) => [
                key,
                i === j ? !table.style_flags[j] : table.style_flags[j],
              ]),
            ),
          })),
        );
        b.ariaLabel = name;
        b.dataset.tableFlag = flags[i];
        b.setAttribute("aria-pressed", String(table.style_flags[i]));
        return b;
      },
    ),
  );
  toggles.classList.add("table-flags");
  const brush = document.createElement("div");
  const font = document.createElement("div");
  const paragraph = document.createElement("div");
  brush.className = "table-brush-slot";
  font.className = "table-font-slot";
  paragraph.className = "table-paragraph-slot";
  const button = (parent, label, run) => {
    const b = tableButton(context, label, run);
    parent.append(b);
    return b;
  };
  const { trigger, gallery, tool, draw, erase } = tablePresets(
    design,
    button,
    context,
  );
  const {fill,line,border} = tablePaintControls(context,design,tool,false);
  tableShortcuts(context,tool);
  const mode = tableMenu(context,"","tablePenMenu",design);
  mode.trigger.ariaLabel = mode.trigger.dataset.hint = "绘制边框";
  mode.trigger.className = "table-caret";
  mode.trigger.append(ribbonIcon("draw"));
  mode.menu.append(draw,erase);
  const pen = tableStack(strokePicker(context, tool.dash), strokePicker(context, tool.width));
  pen.classList.add("table-strokes");
  tableRibbon(design, [
    ["历史和格式刷",[[tableHistory()],[brush]]],
    ["表格样式选项", [[toggles]]],
    ["表格样式", [[gallery], [trigger]]],
    ["单元格", [[tableStack(fill,mode.trigger)]]],
    ["边框", [[tableStack(border,line)],[pen]]],
    ["字体", [[font]]],
    ["段落", [[paragraph]]],
  ]);
  hostTableTypography({ brush, font, paragraph });
  ribbonCleanup.push(() => hostTableTypography(null));
}
function tableTabs(context) {
  if (borderTool?.id !== context?.table.id) borderTool = null;
  updatePenCursor();
  if (context) context.borderButtons = context.borderButtons?.filter(b => b.closest("#tableEditor"));
  if (context && !tableFocus)
    previousTab = toolCategories.find(
      (t) =>
        t.getAttribute("aria-pressed") === "true" &&
        !t.hasAttribute("data-table-tab"),
    );
  if (desktopEditing && $("undo").closest(".table-history"))
    $("startTools").querySelector(".home-history").prepend($("undo"), $("redo"));
  for (const dispose of ribbonCleanup) dispose();
  ribbonCleanup = [];
  tableFocus = context;
  if (desktopEditing) $("selectionProperties").hidden = !!context;
  tableMoveFrame();
  if (!desktopEditing) return;
  $("tableRangeTextTools")?.remove();
  if (context?.selection) {
    const fields = document.createElement("div");
    fields.id = "tableRangeTextTools";
    tableTextChoices(context, fields);
    $("inspectorText").prepend(fields);
  }
  for (const tab of toolCategories.filter((t) =>
    t.hasAttribute("data-table-tab"),
  )) {
    if (!context && tab.getAttribute("aria-pressed") === "true")
      (previousTab ?? toolCategories[0]).click();
    tab.hidden = !context;
  }
  $("selectionTools")
    .querySelectorAll("[data-table-shortcut]")
    .forEach((n) => n.remove());
  if (!context) return;
  const layout = $("tableLayoutTools"),
    design = $("tableDesignTools");
  layout.replaceChildren();
  design.replaceChildren();
  tableLayout(context, layout);
  tableDesign(context, design);
  placeTableHistory();
}
// 文稿响应会替换表格对象；同一版只建立一次坐标和合并格索引。
const tableGrids = new WeakMap();
function tableGrid(table) {
  let grid = tableGrids.get(table);
  if (!grid) {
    const positions = new Map(),
      merged = [];
    table.rows.forEach((row, y) =>
      row.forEach((item, x) => {
        positions.set(item.id, [y, x, item]);
        const { covered, row_span, col_span } = item.cell;
        if (!covered && (row_span > 1 || col_span > 1))
          merged.push([y, x, y + row_span, x + col_span]);
      }),
    );
    const owners = table.rows.map((row) => row.slice());
    for (const [top, left, bottom, right] of merged)
      for (let i = top; i < bottom; i++)
        owners[i].fill(table.rows[top][left], left, right);
    grid = { positions, merged, owners };
    tableGrids.set(table, grid);
  }
  return grid;
}
function tableRange(table, anchor, end) {
  const { positions, merged } = tableGrid(table);
  const [r, c] = positions.get(anchor.id),
    [y, x] = positions.get(end.id);
  let minRow = Math.min(r, y),
    minCol = Math.min(c, x);
  let maxRow = Math.max(r + anchor.cell.row_span, y + end.cell.row_span);
  let maxCol = Math.max(c + anchor.cell.col_span, x + end.cell.col_span);
  let expanded;
  do {
    expanded = false;
    for (const [top, left, bottom, right] of merged) {
      if (
        top >= maxRow ||
        left >= maxCol ||
        bottom <= minRow ||
        right <= minCol
      )
        continue;
      if (top < minRow || left < minCol || bottom > maxRow || right > maxCol) {
        minRow = Math.min(minRow, top);
        minCol = Math.min(minCol, left);
        maxRow = Math.max(maxRow, bottom);
        maxCol = Math.max(maxCol, right);
        expanded = true;
      }
    }
  } while (expanded);
  return { minRow, minCol, maxRow, maxCol };
}
function selectionBounds(table, { minRow, minCol, maxRow, maxCol }) {
  const [x, y, w, h] = table.bounds;
  const left = table.rows[0][minCol].x,
    top = table.rows[minRow][0].y;
  return [
    left,
    top,
    (table.rows[0][maxCol]?.x ?? x + w) - left,
    (table.rows[maxRow]?.[0].y ?? y + h) - top,
  ];
}
function selectionLayer(sheet, table) {
  let layer = sheet.querySelector("[data-table-selection]");
  if (!layer) {
    layer = document.createElement("div");
    layer.dataset.tableSelection = "";
    layer.setAttribute("aria-hidden", "true");
    const lines = sheet.querySelector('[data-table-lines="' + CSS.escape(table.id) + '"]');
    if (lines) lines.before(layer);
    else sheet.append(layer);
  }
  return layer;
}
function positionSelection(layer, [x, y, w, h]) {
  const { width, height } = state.deck;
  layer.style.left = (x * 100) / width + "%";
  layer.style.top = (y * 100) / height + "%";
  layer.style.width = (w * 100) / width + "%";
  layer.style.height = (h * 100) / height + "%";
}
function tableSizes(table, horizontal) {
  const starts = horizontal
    ? table.rows[0].map((c) => c.x)
    : table.rows.map((r) => r[0].y);
  const i = horizontal ? 0 : 1;
  return starts.map(
    (v, k) => (starts[k + 1] ?? table.bounds[i] + table.bounds[i + 2]) - v,
  );
}
function dimensionEdit(horizontal, index, size) {
  const native = Math.max(1, Math.round(size * emuPerPixel));
  return horizontal
    ? { kind: "resizeColumn", col: index + 1, width: native }
    : { kind: "resizeRow", row: index + 1, height: native };
}
function navigateCell(event, cell) {
  const table = cellTable(cell);
  if (
    !table ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.isComposing
  )
    return false;
  const inline = event.target.closest("[data-inline-text]");
  const origin =
    event.shiftKey && tableFocus?.selection ? (tableFocus.end ?? cell) : cell;
  const delta = {
    ArrowRight: [0, origin.cell.col_span],
    ArrowLeft: [0, -1],
    ArrowDown: [origin.cell.row_span, 0],
    ArrowUp: [-1, 0],
  }[event.key];
  if (event.key !== "Tab" && (!delta || inline)) return false;
  event.preventDefault();
  event.stopPropagation();
  const [r, c] = cellPosition(table, origin);
  const cells = table.rows.flat().filter((x) => !x.cell.covered);
  let target = delta
    ? table.rows[r + delta[0]]?.[c + delta[1]]
    : cells[cells.indexOf(cell) + (event.shiftKey ? -1 : 1)];
  if (target?.cell.covered) {
    const y = r + delta[0],
      x = c + delta[1];
    target = cells.find((item) => {
      const [top, left] = cellPosition(table, item);
      return (
        top <= y &&
        left <= x &&
        top + item.cell.row_span > y &&
        left + item.cell.col_span > x
      );
    });
  }
  if (target && !target.cell.covered) {
    inline?.blur();
    if (event.shiftKey && delta && target !== cell) {
      selectTableRange(target);
      $("canvas").focus({ preventScroll: true });
    } else if (inline && target.editable) {
      // 编辑入口已同步选择，避免每次 Tab 重建画布和工具栏。
      restoreInlineCaret(target.id, 0, 0);
    } else {
      select(target, false);
      const canvas = $("canvas");
      for (const n of canvas.querySelectorAll(".table-cell.selected"))
        n.classList.remove("selected");
      const node = canvas.querySelector(
        '[data-object-id="' + CSS.escape(target.id) + '"]',
      );
      node?.classList.add("selected");
      node?.focus({ preventScroll: true });
      scheduleSelectionTools();
    }
  } else if (
    !target &&
    event.key === "Tab" &&
    !event.shiftKey &&
    table.can_edit_structure &&
    !agentEditing &&
    !handingOff
  ) {
    inline?.blur();
    action(async () => {
      await tableFocus.apply({ kind: "insertRow", at: table.rows.length + 1 }, [
        table.rows.length - r,
        -c,
      ]);
      if (inline && selected) restoreInlineCaret(selected, 0, 0);
    })();
  }
  return true;
}
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由嵌入此脚本的编辑器调用。
function tablePointer(node, cell) {
  if (!desktopEditing) return;
  const hit = (e) => {
    const box = node.getBoundingClientRect();
    if (Math.abs(box.right - e.clientX) < 4) return "col-resize";
    if (Math.abs(box.bottom - e.clientY) < 4) return "row-resize";
    if (e.clientX - box.left < 5) return "e-resize";
    if (e.clientY - box.top < 5) return "s-resize";
    return "text";
  };
  node.addEventListener("pointermove", (e) => {
    if (!e.buttons) node.style.cursor = borderTool ? "" : hit(e);
  });
  node.addEventListener("pointerdown", (e) => {
    const table = cellTable(cell);
    if (!table || table.rotation || table.flips.some(Boolean)) return;
    const [r, c] = cellPosition(table, cell);
    if (
      e.button ||
      e.ctrlKey ||
      e.metaKey ||
      (e.shiftKey && borderTool?.id !== table.id) ||
      regionMode ||
      agentEditing ||
      handingOff ||
      !table.can_edit_structure
    )
      return;
    if (
      borderTool &&
      borderTool.id === table.id &&
      !borderTool.erase && !e.shiftKey &&
      cell.cell.row_span === 1 &&
      cell.cell.col_span === 1
    ) {
      const box = node.getBoundingClientRect();
      const px = e.clientX - box.left,
        py = e.clientY - box.top;
      if (Math.min(px, py, box.width - px, box.height - py) > 5) {
        e.preventDefault();
        const tool = borderTool;
        const line = document.createElement("div");
        Object.assign(line.style, {
          position: "fixed",
          pointerEvents: "none",
          background: tool.color.value,
          zIndex: "9999",
        });
        document.body.append(line);
        let vertical, ratio;
        const move = (ev) => {
          const dx = ev.clientX - e.clientX,
            dy = ev.clientY - e.clientY;
          if (Math.hypot(dx, dy) < 4) return;
          vertical = Math.abs(dy) > Math.abs(dx);
          ratio = vertical ? px / box.width : py / box.height;
          Object.assign(line.style, {
            left: (vertical ? e.clientX : box.left) + "px",
            top: (vertical ? box.top : e.clientY) + "px",
            width: vertical ? "2px" : box.width + "px",
            height: vertical ? box.height + "px" : "2px",
          });
        };
        const end = (ev) => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", end);
          window.removeEventListener("pointercancel", end);
          line.remove();
          if (
            ev.type !== "pointerup" ||
            !ratio ||
            tool !== borderTool ||
            tableFocus?.table !== table
          )
            return;
          const index = vertical ? c : r,
            size = vertical ? cell.w : cell.h;
          const edits = [
            {
              kind: "divide",
              row: r + 1,
              col: c + 1,
              rows: vertical ? 1 : 2,
              cols: vertical ? 2 : 1,
            },
            dimensionEdit(vertical, index, size * ratio),
            dimensionEdit(vertical, index + 1, size * (1 - ratio)),
          ];
          edits.push(borderRequest(tool, {
            row: r + 1, col: c + 1, rows: vertical ? 1 : 2, cols: vertical ? 2 : 1,
          }, vertical ? "vertical" : "horizontal"));
          action(() => tableFocus.apply({ kind: "batch", edits }, [0, 0]))();
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
        return;
      }
    }
    if (borderPointer(e, table)) return;
    const cursor = hit(e);
    const resize = cursor === "col-resize" || cursor === "row-resize";
    if (
      cursor === "col-resize" &&
      c + cell.cell.col_span === table.rows[0].length
    )
      return;
    if (!resize && e.target.closest("[data-inline-text]")) return;
    const horizontal = cursor === "col-resize";
    const index = horizontal
      ? c + cell.cell.col_span - 1
      : r + cell.cell.row_span - 1;
    const rect = node.getBoundingClientRect();
    const original = tableSizes(table, horizontal)[index];
    const scale = horizontal ? cell.w / rect.width : cell.h / rect.height;
    let end = null,
      size = original,
      dragging = false;
    const rowEdge = c === 0 && cursor === "e-resize",
      colEdge = r === 0 && cursor === "s-resize";
    const { positions } = tableGrid(table);
    let overlay;
    const endpoint = (next) => {
      const [y, x] = positions.get(next.id);
      return rowEdge
        ? table.rows[y].at(-1)
        : colEdge
          ? table.rows.at(-1)[x]
          : next;
    };
    const adjacent = horizontal ? tableSizes(table, true)[index + 1] : null;
    const preview = resize ? tablePreview(table) : null;
    if (resize || rowEdge || colEdge) e.preventDefault();
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = ev.clientX - e.clientX,
        dy = ev.clientY - e.clientY;
      if (!dragging && Math.hypot(dx, dy) < 4) return;
      dragging = true;
      if (resize) {
        const min = horizontal ? Math.min(12, original, adjacent) : 4;
        size = Math.max(
          min,
          Math.min(
            horizontal ? original + adjacent - min : Infinity,
            original + (horizontal ? dx : dy) * scale,
          ),
        );
        const shift = size - original;
        const boundary = horizontal ? cell.x + cell.w : cell.y + cell.h;
        const remap = (value) =>
          value < boundary - 0.01 || (horizontal && value > boundary + 0.01)
            ? value
            : value + shift;
        preview(horizontal ? remap : (t) => t, horizontal ? (t) => t : remap);
        return;
      }
      const id = document
        .elementFromPoint(ev.clientX, ev.clientY)
        ?.closest(".table-cell")?.dataset.objectId;
      const next = positions.get(id)?.[2];
      if (!next || next === end) return;
      end = next;
      if (!overlay) {
        overlay = selectionLayer($("canvas").firstElementChild, table);
        overlay.dataset.dragging = "";
      }
      positionSelection(
        overlay,
        selectionBounds(table, tableRange(table, cell, endpoint(next))),
      );
    };
    const finish = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      if (ev.type === "pointercancel") return paintCanvas();
      if (!dragging && !rowEdge && !colEdge) return;
      const suppress = (click) => {
        click.preventDefault();
        click.stopImmediatePropagation();
      };
      window.addEventListener("click", suppress, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", suppress, true), 0);
      if (agentEditing || handingOff || !node.isConnected) return paintCanvas();
      select(cell, false);
      if (resize) {
        const apply = tableFocus.apply;
        return action(() =>
          apply(
            horizontal
              ? {
                  kind: "batch",
                  edits: [
                    dimensionEdit(true, index, size),
                    dimensionEdit(true, index + 1, original + adjacent - size),
                  ],
                }
              : dimensionEdit(false, index, size),
            [0, 0],
          ).catch((error) => {
            paintCanvas();
            throw error;
          }),
        )();
      }
      const last = endpoint(end ?? cell);
      if (!selectTableRange(last)) {
        for (const n of $("canvas").querySelectorAll(".shape.selected"))
          n.classList.remove("selected");
        node.classList.add("selected");
      }
      $("canvas").focus({ preventScroll: true });
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
  });
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由嵌入此脚本的编辑器调用。
function tableClipboard(event) {
  if (
    (!tableFocus &&
      (event.type !== "paste" ||
        event.target !== $("canvas") ||
        $("insertTable").disabled)) ||
    !event.clipboardData ||
    !desktopEditing ||
    event.defaultPrevented
  )
    return;
  const { table, area, apply } = tableFocus ?? {};
  const { row, col } = area ?? { row: 1, col: 1 };
  const inline = event.target.closest("[data-inline-text]");
  if (event.type === "paste") {
    if (agentEditing || handingOff || (table && !table.can_edit_structure))
      return;
    const text = event.clipboardData
      .getData("text/plain")
      .replace(/\r\n?/g, "\n")
      .replace(/\n$/, "");
    const html = event.clipboardData.getData("text/html");
    const template = document.createElement("template");
    if (/<table[\s>]/i.test(html)) template.innerHTML = html;
    const source = template.content.querySelector("table");
    if (!source && (!text || ((inline || !table) && !text.includes("\t"))))
      return;
    event.preventDefault();
    event.stopPropagation();
    let grid;
    try {
      grid = source
        ? clipboardGrid(source, row, col)
        : {
            values: text.split("\n").map((line) => line.split("\t")),
            styles: [],
            merges: [],
          };
    } catch (error) {
      $("notice").textContent = error.message;
      return;
    }
    const { values, styles, merges, fills } = grid;
    if (!values.length) return;
    const columns = values.reduce((n, line) => Math.max(n, line.length), 0);
    if (
      Math.max(row + values.length - 1, table?.rows.length ?? 0) *
        Math.max(col + columns - 1, table?.rows[0].length ?? 0) >
      65536
    ) {
      $("notice").textContent = "粘贴区域超过表格容量";
      return;
    }
    if (!table) {
      action(() =>
        insertTable(values.length, columns, null, null, {
          data: values,
          styles,
          fills,
          merges: merges.map((m) => [m.row, m.col, m.rows, m.cols]),
        }),
      )();
      return;
    }
    inline?.blur();
    const edits = [];
    const width = columns;
    for (let at = table.rows[0].length + 1; at < col + width; at++)
      edits.push({ kind: "insertColumn", at });
    for (let at = table.rows.length + 1; at < row + values.length; at++)
      edits.push({ kind: "insertRow", at });
    edits.push({ kind: "paste", row, col, values, styles, fills }, ...merges);
    action(() => apply({ kind: "batch", edits }, [0, 0]))();
  } else if (!inline && (event.type === "copy" || event.type === "cut")) {
    event.preventDefault();
    event.clipboardData.setData("text/plain", tableRangeText(tableFocus));
    event.clipboardData.setData("text/html", copyTableHTML(tableFocus));
    if (event.type === "cut" && !agentEditing && !handingOff)
      action(() => clearTableContents(tableFocus))();
  }
}

function tableRangeText({ table, area: { row, col, rows, cols } }) {
  return table.rows
    .slice(row - 1, row - 1 + rows)
    .map((line) =>
      line
        .slice(col - 1, col - 1 + cols)
        .map((c) => (c.cell.covered ? "" : c.text))
        .join("\t"),
    )
    .join("\r\n");
}
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由嵌入此脚本的编辑器调用。
function tableSelectionName({ table, area: { rows, cols } }) {
  const allRows = rows === table.rows.length,
    allCols = cols === table.rows[0].length;
  return allRows && allCols
    ? "整表"
    : allCols
      ? "整行"
      : allRows
        ? "整列"
        : rows * cols > 1
          ? "区域"
          : "单元格";
}
function clearTableContents({ area: { row, col, rows, cols }, apply }) {
  return apply(
    {
      kind: "paste",
      row,
      col,
      values: Array.from({ length: rows }, () => Array(cols).fill("")),
    },
    [0, 0],
  );
}
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由嵌入此脚本的编辑器调用。
function tableKeys(event) {
  if (
    !desktopEditing ||
    !tableFocus ||
    event.isComposing ||
    !event.target.closest("#canvas") ||
    event.target.closest("input,textarea,[contenteditable]")
  )
    return false;
  const { table, cell } = tableFocus;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
    event.preventDefault();
    select(table.rows[0][0], false);
    selectTableRange(table.rows.at(-1).at(-1));
    $("canvas").focus({ preventScroll: true });
    return true;
  }
  if (["Delete", "Backspace"].includes(event.key)) {
    event.preventDefault();
    if (!agentEditing && !handingOff)
      if (tableFocus.whole) tableFocus.remove();
      else action(() => clearTableContents(tableFocus))();
    return true;
  }
  if (
    event.target === $("canvas") &&
    (event.key === "Enter" || event.key === "F2")
  ) {
    event.preventDefault();
    $("canvas")
      .querySelector('[data-object-id="' + CSS.escape(cell.id) + '"]')
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "F2" }));
    return true;
  }
  return navigateCell(event, cell);
}
let borderTool = null;
function updatePenCursor(shift = false) {
  const canvas = $("canvas");
  canvas.toggleAttribute("data-border-pen", !!borderTool);
  canvas.toggleAttribute("data-erase", !!borderTool && (borderTool.erase || shift));
}
for (const type of ["keydown", "keyup"]) {
  window.addEventListener(type, event => {
    if (borderTool && event.key === "Shift") updatePenCursor(event.shiftKey);
  });
}
window.addEventListener("blur", () => { if (borderTool) updatePenCursor(); });
function borderPointer(event, table) {
  if (!borderTool || borderTool.id !== table.id) return false;
  event.preventDefault();
  const edits = new Map();
  const tool = event.shiftKey ? { ...borderTool, erase: true } : borderTool;
  let merge;
  const move = (e) => {
    const current = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest(".table-cell");
    if (!current || !current.dataset.objectId.startsWith(table.id + "/cell["))
      return;
    const target = table.rows
      .flat()
      .find((v) => v.id === current.dataset.objectId);
    if (!target) return;
    const [y, x] = cellPosition(table, target);
    const rect = current.getBoundingClientRect();
    const distances = [
      e.clientY - rect.top,
      rect.right - e.clientX,
      rect.bottom - e.clientY,
      e.clientX - rect.left,
    ];
    const edge = distances.indexOf(Math.min(...distances));
    const sides = tableSides;
    const paint = { color: tool.erase ? null : tool.color.value, opacity: 1 };
    const yy = y + [-1, 0, 1, 0][edge],
      xx = x + [0, 1, 0, -1][edge];
    const neighbor = table.rows[yy]?.[xx]?.cell;
    if (
      tool.erase &&
      target.cell.row_span === 1 &&
      target.cell.col_span === 1 &&
      neighbor &&
      !neighbor.covered &&
      neighbor.row_span === 1 &&
      neighbor.col_span === 1
    ) {
      merge = {
        kind: "merge",
        row: Math.min(y, yy) + 1,
        col: Math.min(x, xx) + 1,
        rows: 1 + Math.abs(yy - y),
        cols: 1 + Math.abs(xx - x),
      };
    }
    const area = {
      row: y + 1,
      col: x + 1,
      rows: target.cell.row_span,
      cols: target.cell.col_span,
    };
    edits.set([y, x, edge].join(), borderRequest(tool, area, sides[edge]));
    current.style.setProperty(
      "border-" + sides[edge],
      Number(tool.width.value) +
        "pt " +
        (tool.dash.value === "solid"
          ? "solid"
          : tool.dash.value === "dot"
            ? "dotted"
            : "dashed") +
        " " +
        (paint.color || "white"),
      "important",
    );
  };
  const finish = (e) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    paintCanvas();
    if (
      e.type === "pointerup" &&
      edits.size &&
      !agentEditing &&
      !handingOff &&
      tableFocus?.table === table
    )
      action(() =>
        tableFocus.apply(
          merge && edits.size === 1
            ? merge
            : { kind: "batch", edits: [...edits.values()] },
          [0, 0],
        ),
      )();
  };
  move(event);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
  return true;
}
const tablePen = { color: null, width: "0.75", dash: "solid" };
// 保留 select 的键盘和预览行为，只有右端箭头打开选项。
function strokePicker(context, input) {
  const box = document.createElement("span");
  box.className = "table-stroke-split";
  const apply = tableButton(context, "", () => input.dispatchEvent(new Event("input")));
  apply.ariaLabel = apply.dataset.hint = input.classList.contains("table-dash-picker")
    ? "应用边框线型" : "应用边框粗细";
  box.append(input, apply);
  return box;
}
function tablePenControls(context) {
  const color = document.createElement("input");
  Object.assign(color, { type: "color", ariaLabel: "画笔颜色" });
  const width = document.createElement("select");
  width.className = "table-stroke-weight";
  width.ariaLabel = "画笔粗细（磅）";
  for (const pt of [0.75, 1, 1.5, 2.25, 3, 4.5, 6])
    width.add(new Option(pt + "磅", String(pt)));
  const dash = document.createElement("select");
  dash.className = "table-dash-picker";
  dash.ariaLabel = "画笔线型";
  for (const key of ["solid", "sysDot", "dot", "sysDash", "dash", "lgDash", "lgDashDot", "lgDashDotDot"])
    dash.add(new Option(lineDashNames[key], key));
  if (desktopEditing) {
    formatPicker(dash, option => {
      const sample = dashSample(option.value);
      const line = sample.firstElementChild;
      if (option.value === "sysDot") {
        line.setAttribute("stroke-linecap", "round");
        line.setAttribute("stroke-dasharray", "0.1 4");
      }
      return sample;
    });
    formatPicker(width, option => {
      const sample = dashSample("solid");
      sample.firstElementChild.setAttribute("stroke-width", String(Number(option.value) / 0.75));
      return sample;
    });
  }
  const tool = { color, width, dash };
  context.pens ??= [];
  context.pens = context.pens.filter((p) => p.width.isConnected);
  context.pens.push(tool);
  for (const [key, input] of Object.entries(tool)) {
    input.value = tablePen[key] ?? state.deck.themes[state.deck.slides[page].theme]?.colors?.dk1 ?? "#000000";
    input.disabled = tableLocked(context.table);
    input.oninput = action(() => {
      if (!input.validity.valid || tableFocus !== context || tableLocked(context.table)) return;
      tablePen[key] = input.value;
      if (tablePaint.range === "none") tablePaint.range = "all";
      borderTool = null;
      for (const other of context.pens)
        if (other !== tool) {
          other[key].value = input.value;
          if (key === "color") other[key].dispatchEvent(new Event("table-color-sync"));
        }
      syncBorderPen(context);
      const { row, col, rows, cols } = context.area;
      const change = key === "width" ? { widthPt: Number(input.value) } : { [key]: input.value };
      return context.apply({
        kind: "setBorders", mode: key, range: "all", area: [row, col, rows, cols], ...change,
      });
    });
  }
  return tool;
}
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器的表格属性栏调用。
function tableFrameControls(context) {
  const { table } = context;
  const [x, y, width, height] = table.bounds;
  const fields = document.createElement("div");
  fields.id = "tableFrameControls";
  const section = (title) => {
    const group = document.createElement("details");
    group.open = true;
    const heading = document.createElement("summary");
    heading.textContent = title;
    group.append(heading);
    fields.append(group);
    return group;
  };
  const size = section("大小");
  const lock = document.createElement("input");
  lock.type = "checkbox";
  lock.disabled = tableLocked(table);
  const frame = $("inspectorFrame");
  lock.checked = frame.dataset.lockedTable === table.id;
  lock.onchange = () => {
    frame.dataset.lockedTable = lock.checked ? table.id : "";
  };
  const resize = (horizontal, value) => {
    const factor = value / (horizontal ? width : height);
    const axes = lock.checked ? [true, false] : [horizontal];
    return tableBatch(context, axes.flatMap((axis) =>
      tableSizes(table, axis).map((track, i) => dimensionEdit(axis, i, track * factor)),
    ));
  };
  const ratio = document.createElement("label");
  ratio.append(lock, "锁定纵横比");
  size.append(
    tableCentimeters(context, "高度", height, (v) => resize(false, v)),
    tableCentimeters(context, "宽度", width, (v) => resize(true, v)),
    ratio,
  );
  const move = (axis, value) => context.apply(({table}) => {
    const delta = Math.round((value - table.bounds[axis]) * emuPerPixel);
    return {kind:"move", dx:axis === 0 ? delta : 0, dy:axis === 1 ? delta : 0};
  });
  section("位置").append(
    tableCentimeters(context, "水平位置", x, (v) => move(0, v), -5965.23),
    tableCentimeters(context, "垂直位置", y, (v) => move(1, v), -5965.23),
  );
  frame.prepend(fields);
}
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器的表格属性栏调用。
function tableBorderPen(context, quick) {
  const tool = tablePenControls(context);
  tableBordersControl(context, quick, tool);
  const color = document.createElement("div");
  color.className = "inspector-paint-row";
  color.append("颜色", desktopEditing ? tableColorControl(context, "边框颜色", tool.color, "border") : tool.color);
  const row = document.createElement("div");
  row.className = "table-pen";
  row.append("粗细", strokePicker(context, tool.width), strokePicker(context, tool.dash));
  quick.append(color, row);
  const note = document.createElement("p");
  note.textContent = "所选边框样式混合";
  quick.append(note);
  context.refreshBorderNote = () => {
    const values = context.items.flatMap((c) =>
      tableSides.map((side) => [
        c.cell.border_colors?.[side],
        c.cell.border_gradients?.[side],
        c.cell.border_strokes?.[side],
      ]),
    );
    note.hidden = tableCommon(values, (v) => v) !== undefined;
  };
  context.refreshBorderNote();
}
// 同页复用主题样表。只要新款仍在可见组内，就保留原有缩略图顺序。
let tableStyleSamples, tableGalleryWindow;
function drawTableSample(canvas, sample, background) {
  const ctx = canvas.getContext("2d");
  const [left, top, width, height] = sample.bounds;
  ctx.scale(2, 2);
  ctx.fillStyle = background || "#fff";
  ctx.fillRect(0, 0, 66, 36);
  const paint = (fill, x, y, w, h) => {
    if (!fill) return;
    if (fill.gradient) {
      ctx.drawImage(
        drawBackgroundGradient(fill.gradient, { width: w, height: h }, true),
        x,
        y,
        w,
        h,
      );
    } else if (fill.color) {
      ctx.fillStyle = fill.color;
      ctx.globalAlpha = fill.opacity;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 1;
    }
  };
  paint(sample.background, 1, 1, 64, 34);
  sample.cells.forEach(([fill, ink, bold], i) => {
    const x = 1 + (i % 4) * 16,
      y = 1 + Math.floor(i / 4) * 8.5;
    paint(fill, x, y, 16, 8.5);
    ctx.fillStyle = ink;
    ctx.globalAlpha = bold ? 0.95 : 0.7;
    ctx.fillRect(x + 3, y + 3.5, 7 + ((i * 7) % 5), bold ? 2 : 1);
    ctx.globalAlpha = 1;
  });
  for (const {
    points: [x1, y1, x2, y2],
    color,
    opacity,
    width: weight,
  } of sample.borders) {
    if (!color || !opacity || !weight) continue;
    ctx.lineWidth = Math.min(2, Math.max(0.5, weight * 0.5));
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(1 + ((x1 - left) * 64) / width, 1 + ((y1 - top) * 34) / height);
    ctx.lineTo(1 + ((x2 - left) * 64) / width, 1 + ((y2 - top) * 34) / height);
    ctx.stroke();
  }
}

function tablePresets(design, button, context) {
  const { table, apply } = context;
  const slide = state.deck.slides[page];
  const gallery = /* AAW_TABLE_STYLES */ [];
  const { trigger, menu } = tableMenu(
    context,
    "表格样式",
    "tableStylesMenu",
    design,
  );
  trigger.classList.add("table-gallery-more");
  trigger.ariaLabel = trigger.dataset.hint = "表格样式";
  trigger.replaceChildren();
  menu.classList.add("table-style-gallery");
  const inline = document.createElement("div");
  inline.className = "table-gallery-strip";
  const key = JSON.stringify([
    slide.id,
    state.deck.themes[slide.theme],
    table.style_flags,
  ]);
  if (tableStyleSamples?.key !== key) {
    const samples = context.styleSamples();
    tableStyleSamples = { key, samples };
  }
  const { samples } = tableStyleSamples;
  let request, restore;
  function clearPreview() {
    request?.controller.abort();
    request = null;
    restore?.();
    restore = null;
  }
  context.clearStylePreview = clearPreview;
  ribbonCleanup.push(clearPreview);
  function chooseStyle(edit) {
    clearPreview();
    closeRibbonMenus();
    borderTool = null;
    syncBorderPen(context);
    return apply(edit);
  }
  const preview = async (id) => {
    if (tableFocus !== context || request?.style === id) return;
    clearPreview();
    if (id === table.style_id && !table.rows.some(row =>
      row.some(({cell}) => cell.direct_fill || cell.direct_borders?.length))) return;
    const controller = new AbortController();
    request = { controller, style: id };
    const canvas = $("canvas");
    const cells = [...canvas.querySelectorAll(".table-cell")].filter((n) =>
      n.dataset.objectId?.startsWith(table.id + "/cell["),
    );
    if (!cells.length) return;
    try {
      const sample = await context.previewStyle(id, controller.signal);
      if (
        controller.signal.aborted ||
        tableFocus !== context ||
        !cells[0].isConnected
      )
        return;
      // 单独绘制此表，移出后原位复用原节点，保留选区和其他对象的交互状态。
      const group = cells[0].closest(".grouped-table");
      const parts = group
        ? [group]
        : [
            ...cells,
            ...Array.from(
              canvas.querySelectorAll(
                "[data-table-lines],[data-table-background]",
              ),
            ).filter(
              (n) =>
                n.dataset.tableLines === table.id ||
                n.dataset.tableBackground === table.id,
            ),
          ];
      const layer = document.createElement("div");
      layer.style.display = "contents";
      paintSheetObjects(
        layer,
        {
          ...slide,
          tables: [sample],
          shapes: [],
          unavailable: [],
          groups: [],
          roots: [],
        },
        false,
        true,
      );
      for (const cell of layer.querySelectorAll(".table-cell"))
        cell.dataset.tablePreview = id;
      const markers = parts.map((n) => {
        const marker = document.createComment("");
        n.replaceWith(marker);
        return marker;
      });
      markers[0].before(layer);
      restore = () => {
        layer.remove();
        parts.forEach((n, i) => markers[i].replaceWith(n));
      };
    } catch (error) {
      if (!controller.signal.aborted) {
        clearPreview();
        $("notice").textContent = error.message;
      }
    }
  };
  function populate(parent, choices) {
    for (const [i, [id, name, group]] of choices.entries()) {
      if (parent === menu && i % 7 === 0) {
        const label = document.createElement("div");
        label.textContent = i < 14 ? gallery[i + 1][2] : group;
        menu.append(label);
      }
      const b = button(parent, "", () => chooseStyle({ kind: "style", id }));
      b.dataset.hint = b.ariaLabel = name;
      b.dataset.styleId = id;
      b.setAttribute("aria-pressed", String(id === table.style_id));
      const canvas = document.createElement("canvas");
      canvas.width = 132;
      canvas.height = 72;
      canvas.setAttribute("aria-hidden", "true");
      b.append(canvas);
      samples
        .then((result) => drawTableSample(canvas, result[id], slide.background))
        .catch((error) => {
          if (tableFocus === context) $("notice").textContent = error.message;
        });
      // 样式切换会重排图库。静止指针下新出现的按钮不能抢走刚提交的预览。
      b.onpointermove = (event) => {
        if (!event.buttons && event.pointerType !== "touch") void preview(id);
      };
      b.onpointerleave = clearPreview;
      b.onfocus = () => {
        if (b.matches(":focus-visible")) void preview(id);
      };
      b.onblur = clearPreview;
    }
  }
  const current = gallery.findIndex(([id]) => id === table.style_id);
  const previous = tableGalleryWindow?.tableId === table.id ? tableGalleryWindow.first : null;
  const first = previous != null && current >= 0 && (current - previous + gallery.length) % gallery.length < 5
    ? previous : Math.max(0, current - 1);
  tableGalleryWindow = { tableId: table.id, first };
  populate(inline, [...gallery.slice(first), ...gallery.slice(0, first)].slice(0, 5));
  menu.addEventListener("beforetoggle", (e) => {
    clearPreview();
    if (e.newState !== "open" || menu.childElementCount) return;
    populate(menu, gallery);
    const reset = button(menu, "清除自定义格式", () =>
      chooseStyle({ kind: "clearStyleOverrides" }),
    );
    reset.className = "table-gallery-reset";
    reset.dataset.hint = "清除整表的手动填充和边框，保留文字和单元格边距";
  });
  const tool = tablePenControls(context);
  const { color, width, dash } = tool;
  if (borderTool) Object.assign(borderTool, { color, width, dash });
  const [draw, eraseButton] = [false, true].map((erase) => {
    const b = button(design, erase ? "橡皮擦" : "绘制边框", () => {
      borderTool =
        borderTool?.erase === erase
          ? null
          : { id: table.id, erase, color, width, dash };
      tableTabs(context);
    });
    b.setAttribute("aria-pressed", String(borderTool?.erase === erase));
    return b;
  });
  context.modeButtons = [draw, eraseButton];
  return {
    trigger,
    gallery: inline,
    tool,
    draw,
    erase: eraseButton,
  };
}

function tablePreview(table) {
  const sheet = $("canvas").firstElementChild;
  const deck = state.deck;
  const byId = new Map(table.rows.flat().map((c) => [c.id, c]));
  const parts = [...sheet.querySelectorAll(".table-cell")].filter((n) =>
    byId.has(n.dataset.objectId),
  );
  const frame = sheet.querySelector("[data-table-frame]");
  const background = sheet.querySelector('[data-table-background="' + CSS.escape(table.id) + '"]');
  const overlay = sheet.querySelector("[data-table-selection]");
  const bounds =
    overlay && tableFocus?.table === table
      ? selectionBounds(
          table,
          tableRange(table, tableFocus.cell, tableFocus.end ?? tableFocus.cell),
        )
      : null;
  let lines = [...sheet.querySelectorAll("[data-table-lines]")].filter(
    (n) => n.dataset.tableLines === table.id,
  );
  const position = (node, [x, y, w, h], X, Y) => {
    node.style.left = (X(x) * 100) / deck.width + "%";
    node.style.top = (Y(y) * 100) / deck.height + "%";
    node.style.width = ((X(x + w) - X(x)) * 100) / deck.width + "%";
    node.style.height = ((Y(y + h) - Y(y)) * 100) / deck.height + "%";
  };
  return (X, Y) => {
    for (const n of parts) {
      const c = byId.get(n.dataset.objectId);
      position(n, [c.x, c.y, c.w, c.h], X, Y);
    }
    if (frame) position(frame, table.bounds, X, Y);
    if (background) position(background, table.bounds, X, Y);
    if (bounds) position(overlay, bounds, X, Y);
    if (!lines.length) return;
    const borders = table.borders.map((b) => ({
      ...b,
      points: b.points.map((v, i) => (i % 2 ? Y(v) : X(v))),
    }));
    const { layer } = tableBorders({ ...table, borders }, deck, true, 0);
    lines = replaceTableLines(table, lines, layer);
  };
}
function replaceTableLines(table, lines, layer) {
  const next = [...layer.children];
  for (const part of next) part.dataset.tableLines = table.id;
  lines[0].before(layer);
  lines.forEach((n) => n.remove());
  return next;
}
// 只替换框线层，保留文字、选区、输入焦点与拖动监听。组合/旋转场景交回完整绘制流程。
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器的表格事务调用。
function refreshTableLines(context, updated) {
  const table = context.table;
  const sheets = [$("canvas").firstElementChild, $("pages").children[page]?.querySelector(".sheet")];
  const layers = [];
  for (const sheet of sheets) {
    if (!sheet) continue;
    const lines = [...sheet.querySelectorAll('[data-table-lines="' + CSS.escape(table.id) + '"]')];
    if (!lines.length || lines[0].closest(".grouped-table")) return false;
    layers.push({ lines, full: sheet === sheets[0] });
  }
  if (!layers.length || !sheets[0]) return false;
  // 已安装的事件引用原表格及单元格。仅在结构和文本未变的单次边框事务中复用。
  const rows = table.rows;
  if (rows.length !== updated.rows.length || rows.some((row, r) =>
    row.length !== updated.rows[r].length || row.some((cell, c) => cell.id !== updated.rows[r][c].id))) return false;
  for (const [r, row] of rows.entries())
    for (const [c, cell] of row.entries()) Object.assign(cell, updated.rows[r][c]);
  Object.assign(table, updated, { rows });
  const tables = state.deck.slides[page].tables;
  tables[tables.indexOf(updated)] = table;
  for (const { lines, full } of layers)
    replaceTableLines(table, lines, tableBorders(table, state.deck, full, 0).layer);
  context.refreshBorderNote();
  context.refreshBorderFields?.();
  scheduleSelectionTools();
  return true;
}
function tableMoveFrame() {
  const sheet = $("canvas").firstElementChild;
  if (!sheet) return;
  sheet.querySelector("[data-table-frame]")?.remove();
  sheet.querySelector("[data-table-selection]")?.remove();
  if (!tableFocus || !desktopEditing || agentEditing || handingOff) return;
  const { table, apply } = tableFocus;
  if (!table.can_edit_structure || table.rotation || table.flips.some(Boolean))
    return;
  const [x, y, w, h] = table.bounds;
  const frame = document.createElement("div");
  frame.dataset.tableFrame = table.id;
  if (!tableFocus.whole) {
    const { row, col, rows, cols } = tableFocus.area;
    positionSelection(
      selectionLayer(sheet, table),
      selectionBounds(table, {
        minRow: row - 1,
        minCol: col - 1,
        maxRow: row - 1 + rows,
        maxCol: col - 1 + cols,
      }),
    );
  }
  frame.toggleAttribute("data-whole", !!tableFocus.whole);
  Object.assign(frame.style, {
    position: "absolute",
    left: (100 * x) / state.deck.width + "%",
    top: (100 * y) / state.deck.height + "%",
    width: (100 * w) / state.deck.width + "%",
    height: (100 * h) / state.deck.height + "%",
    pointerEvents: "none",
    zIndex: 1000,
  });
  for (const side of ["left", "right", "top", "bottom"]) {
    const edge = document.createElement("div");
    edge.dataset.hint = "移动表格";
    const vertical = side === "left" || side === "right";
    Object.assign(edge.style, {
      position: "absolute",
      [side]: "-7px",
      cursor: "move",
      pointerEvents: "auto",
      [vertical ? "height" : "width"]: "100%",
      [vertical ? "width" : "height"]: "7px",
      ["border" + side[0].toUpperCase() + side.slice(1)]:
        "1px solid currentColor",
    });
    edge.onpointerdown = (e) => {
      if (e.button || regionMode) return;
      e.preventDefault();
      e.stopPropagation();
      edge.setPointerCapture(e.pointerId);
      const rect = sheet.getBoundingClientRect();
      const parts = [
        ...sheet.querySelectorAll(".table-cell,[data-table-lines],[data-table-background]"),
      ].filter(
        (n) =>
          n.dataset.tableLines === table.id ||
          n.dataset.tableBackground === table.id ||
          n.dataset.objectId?.startsWith(table.id + "/cell["),
      );
      const overlay = sheet.querySelector("[data-table-selection]");
      if (overlay) parts.push(overlay);
      parts.push(frame);
      const finish = () => {
        edge.onpointermove = edge.onpointerup = edge.onpointercancel = null;
      };
      const preview = (ev) => {
        const offset =
          ev.clientX - e.clientX + "px " + (ev.clientY - e.clientY) + "px";
        for (const n of parts) n.style.translate = offset;
      };
      const cancel = () => {
        finish();
        for (const n of parts) n.style.removeProperty("translate");
      };
      edge.onpointermove = preview;
      edge.onpointercancel = cancel;
      edge.onpointerup = (ev) => {
        const dx = Math.round(
          (((ev.clientX - e.clientX) * state.deck.width) / rect.width) *
            emuPerPixel,
        );
        const dy = Math.round(
          (((ev.clientY - e.clientY) * state.deck.height) / rect.height) *
            emuPerPixel,
        );
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) {
          cancel();
          return selectWholeTable(tableFocus);
        }
        // 保持落点直到新画布替换旧节点，避免异步提交期间闪回。
        finish();
        preview(ev);
        action(async () => {
          try {
            await apply({ kind: "move", dx, dy }, [0, 0]);
            selectWholeTable(tableFocus);
          } catch (error) {
            cancel();
            throw error;
          }
        })();
      };
    };
    frame.append(edge);
  }
  for (const direction of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
    const left = direction.includes("w"),
      right = direction.includes("e"),
      top = direction.includes("n"),
      bottom = direction.includes("s");
    const grip = document.createElement("div");
    grip.dataset.grip = direction;
    grip.dataset.hint = "调整表格大小";
    Object.assign(grip.style, {
      left: left ? "0" : right ? "100%" : "50%",
      top: top ? "0" : bottom ? "100%" : "50%",
      cursor: direction + "-resize",
    });
    grip.onpointerdown = (e) => {
      if (e.button || regionMode) return;
      e.preventDefault();
      e.stopPropagation();
      grip.setPointerCapture(e.pointerId);
      const initial = frame.getBoundingClientRect(),
        preview = tablePreview(table);
      let sx = 1,
        sy = 1;
      const ax = left ? x + w : x,
        ay = top ? y + h : y;
      const reset = () => {
        grip.onpointermove = grip.onpointerup = grip.onpointercancel = null;
      };
      grip.onpointermove = (ev) => {
        sx = Math.max(
          0.05,
          1 +
            ((ev.clientX - e.clientX) / initial.width) *
              (left ? -1 : right ? 1 : 0),
        );
        sy = Math.max(
          0.05,
          1 +
            ((ev.clientY - e.clientY) / initial.height) *
              (top ? -1 : bottom ? 1 : 0),
        );
        if (ev.shiftKey && direction.length === 2)
          sx = sy = Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy;
        preview(
          (p) => ax + (p - ax) * sx,
          (p) => ay + (p - ay) * sy,
        );
      };
      grip.onpointercancel = () => {
        reset();
        paintCanvas();
      };
      grip.onpointerup = () => {
        reset();
        const edits = [];
        if (left || top)
          edits.push({
            kind: "move",
            dx: left ? Math.round(w * (1 - sx) * emuPerPixel) : 0,
            dy: top ? Math.round(h * (1 - sy) * emuPerPixel) : 0,
          });
        for (const horizontal of [true, false]) {
          const factor = horizontal ? sx : sy;
          if (factor !== 1)
            edits.push(
              ...tableSizes(table, horizontal).map((size, i) =>
                dimensionEdit(horizontal, i, size * factor),
              ),
            );
        }
        if (sx === 1 && sy === 1) return selectWholeTable(tableFocus);
        action(async () => {
          try {
            await apply({ kind: "batch", edits }, [0, 0]);
            selectWholeTable(tableFocus);
          } catch (error) {
            paintCanvas();
            throw error;
          }
        })();
      };
    };
    frame.append(grip);
  }
  for (const horizontal of [true, false]) {
    const sizes = tableSizes(table, horizontal);
    let offset = 0;
    for (let i = 0; i <= sizes.length; i++) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "table-insert-handle";
      add.ariaLabel = horizontal ? "插入列" : "插入行";
      add.dataset.at = i + 1;
      add.textContent = "+";
      add.onpointerenter = () => {
        const box = frame.getBoundingClientRect();
        add.style.setProperty(
          "--table-insert-span",
          (horizontal ? box.height : box.width) + "px",
        );
      };
      add.style[horizontal ? "left" : "top"] =
        (offset * 100) / (horizontal ? w : h) + "%";
      add.style[horizontal ? "top" : "left"] = "-17px";
      add.onpointerdown = (e) => {
        e.stopPropagation();
        e.preventDefault();
      };
      add.onclick = (e) => {
        e.stopPropagation();
        action(() =>
          apply(
            { kind: horizontal ? "insertColumn" : "insertRow", at: i + 1 },
            [0, 0],
          ),
        )();
      };
      frame.append(add);
      offset += sizes[i] ?? 0;
    }
  }
  sheet.append(frame);
  if (
    x < 0 ||
    y < 0 ||
    x + w > state.deck.width + 0.01 ||
    y + h > state.deck.height + 0.01
  )
    $("notice").textContent =
      "表格超出幻灯片范围，可拖动外框或调整行高和列宽。";
}
// Parse in an inert template. Never mount clipboard markup or load its external resources.
function clipboardGrid(source, row, col) {
  const values = [],
    styles = [],
    merges = [];
  const fills = [];
  // Excel puts defaults on td and overrides on .xlNN. Keep CSS in the inert document.
  const rules = new Map();
  for (const block of source.getRootNode().querySelectorAll("style")) {
    for (const [, selector, body] of block.textContent.matchAll(
      /(td|\.[\w-]+)\s*\{([^{}]*)\}/gi,
    )) {
      rules.set(selector, (rules.get(selector) ?? "") + body + ";");
    }
  }
  const probe = source.ownerDocument.createElement("td");
  const color = document.createElement("canvas").getContext("2d");
  for (const tr of source.rows) {
    const y = tr.rowIndex;
    values[y] ??= [];
    styles[y] ??= [];
    let x = 0;
    for (const td of tr.cells) {
      while (values[y][x] !== undefined) x++;
      const rows = td.rowSpan || 1,
        cols = td.colSpan;
      if ((x + cols) * (y + rows) > 65536)
        throw new Error("粘贴区域超过表格容量");
      if (rows * cols > 1)
        merges.push({ kind: "merge", row: row + y, col: col + x, rows, cols });
      for (let i = y; i < y + rows; i++) {
        values[i] ??= [];
        styles[i] ??= [];
        for (let j = x; j < x + cols; j++) {
          values[i][j] = "";
          styles[i][j] = {};
        }
      }
      for (const br of td.querySelectorAll("br")) {
        // Excel wraps its HTML after a hard break and indents the next line.
        if (br.nextSibling?.nodeType === 3)
          br.nextSibling.data = br.nextSibling.data.replace(/^\r?\n[ \t]*/, "");
        br.replaceWith("\n");
      }
      values[y][x] = td.textContent;
      probe.style.cssText = [
        rules.get("td"),
        ...Array.from(td.classList, (c) => rules.get("." + c)),
        td.style.cssText,
      ].join(";");
      const css = probe.style,
        style = styles[y][x];
      if (css.backgroundColor && css.backgroundColor !== "transparent") {
        color.fillStyle = "transparent";
        color.fillStyle = css.backgroundColor;
        if (/^#[\da-f]{6}$/i.test(color.fillStyle))
          (fills[y] ??= [])[x] = color.fillStyle;
      }
      if (css.fontWeight || td.querySelector("strong,b") || td.tagName === "TH")
        style.bold = css.fontWeight
          ? css.fontWeight === "bold" || +css.fontWeight >= 600
          : true;
      if (css.fontStyle || td.querySelector("i,em"))
        style.italic = css.fontStyle !== "normal";
      if (css.textDecoration.includes("underline") || td.querySelector("u"))
        style.underline = true;
      if (css.color) {
        color.fillStyle = css.color;
        if (/^#[\da-f]{6}$/i.test(color.fillStyle))
          style.color = color.fillStyle;
      }
      if (css.fontFamily)
        style.font = css.fontFamily.split(",")[0].replace(/['"]/g, "").trim();
      if (/^[\d.]+(pt|px)$/.test(css.fontSize))
        style.size =
          parseFloat(css.fontSize) * (css.fontSize.endsWith("pt") ? 1 : 0.75);
      x += cols;
    }
  }
  return {
    values,
    styles,
    merges,
    fills: Array.from(values, (_, i) => fills[i] ?? []),
  };
}
function copyTableHTML({ table, area: { row, col, rows, cols } }) {
  const grid = document.createElement("table");
  for (const cells of table.rows.slice(row - 1, row - 1 + rows)) {
    const tr = grid.insertRow();
    for (const cell of cells.slice(col - 1, col - 1 + cols)) {
      if (cell.cell.covered) continue;
      const td = tr.insertCell();
      td.rowSpan = cell.cell.row_span;
      td.colSpan = cell.cell.col_span;
      for (const [i, line] of cell.text.split(/\r\n?|\n/).entries()) {
        if (i) {
          const br = document.createElement("br");
          br.setAttribute("style", "mso-data-placement:same-cell");
          td.append(br);
        }
        td.append(line);
      }
      td.style.backgroundColor = cell.cell.fill_style?.color ?? "";
      const run = cell.paragraphs?.[0]?.runs[0] ?? cell.plainFlow?.runs[0];
      if (run)
        Object.assign(td.style, {
          fontWeight: run.bold ? "bold" : "normal",
          textDecoration: run.underline ? "underline" : "none",
          fontStyle: run.italic ? "italic" : "normal",
          fontSize: run.size ? run.size + "px" : "",
          color: run.color ?? "",
          fontFamily: run.font ?? "",
        });
    }
  }
  return grid.outerHTML;
}

function tableTextChoices(context, menu) {
  const { items } = context;
  const choice = (title, options, read, property, run) => {
    const field = document.createElement("label");
    const select = document.createElement("select");
    const value = tableCommon(items, read);
    select.disabled = tableLocked(context.table);
    if (value === undefined) select.add(new Option("混合", "", true, true));
    for (const [key, name] of options)
      select.add(new Option(name, key, false, value === key));
    select.onchange = action(
      () =>
        select.value &&
        (run ? run(select.value) : tableBody(context, property, select.value)),
    );
    field.append(title, select);
    menu.append(field);
  };
  choice(
    "横向对齐",
    [
      ["l", "靠左"],
      ["ctr", "居中"],
      ["r", "靠右"],
      ["just", "两端对齐"],
      ["dist", "分散对齐"],
    ],
    (c) => c.cell.align,
    "align",
    (value) => context.formatText({ field: "align", value }),
  );
  choice(
    "纵向对齐",
    [
      ["t", "顶端"],
      ["ctr", "居中"],
      ["b", "底端"],
    ],
    editableTextAnchor,
    "textAnchor",
  );
  choice(
    "文字方向",
    textOrientationOptions,
    (c) => c.cell.orientation,
    "textOrientation",
  );
}

function tableFitButton(context) {
  const { table, area: { col, cols }, apply } = context;
  const fit = tableButton(context, "适应内容", () => {
    closeRibbonMenus();
    const ctx = document.createElement("canvas").getContext("2d");
    const edits = [];
    for (let x = col - 1; x < col - 1 + cols; x++) {
      const widths = table.rows
        .map((line) => line[x])
        .filter((c) => !c.cell.covered && c.cell.col_span === 1)
        .map((c) => {
          const run = c.paragraphs?.[0]?.runs[0] ?? c.plainFlow?.runs[0];
          ctx.font =
            (run?.bold ? "bold " : "") +
            (run?.size ?? c.size ?? 16) +
            'px "' +
            (run?.font ?? c.font ?? "Microsoft YaHei") +
            '"';
          return (
            Math.max(
              ...c.text.split("\n").map((s) => ctx.measureText(s).width),
            ) +
            c.cell.padding[1] +
            c.cell.padding[3] +
            4
          );
        });
      if (widths.length)
        edits.push(dimensionEdit(true, x, Math.max(12, ...widths)));
    }
    if (edits.length) return apply({ kind: "batch", edits }, [0, 0]);
  });
  return fit;
}
