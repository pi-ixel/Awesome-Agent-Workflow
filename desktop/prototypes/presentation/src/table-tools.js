/* global $, action, agentEditing, cellPosition, cellTable, CSS, KeyboardEvent, desktopEditing, document,
   editableTextAnchor, emuPerPixel, handingOff, insertTable, installSecondaryRibbon, ribbonIcon, tableBorders, installRibbonPopover, Option, page, paintCanvas,
   regionMode, restoreInlineCaret, select, selected, selectTableRange, showFormatInspector,
   scheduleSelectionTools, splitContext:writable, state, textOrientationOptions, toolCategories, window */
// Canvas, ribbon and clipboard share one selection and one versioned tableLayout transaction.
let tableFocus = null;
let previousTab;
let ribbonCleanup = [];
function selectWholeTable(context) {
  if (!context) return;
  const { table } = context;
  select(table.rows[0][0], false);
  selectTableRange(table.rows.at(-1).at(-1));
  tableFocus.whole = true;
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
function tableMetrics(table, apply) {
  const fields = ["表宽", "表高"].map((label, i) => {
    const field = document.createElement("label");
    const input = document.createElement("input");
    Object.assign(input, {
      type: "number",
      min: "0.01",
      step: "any",
      value: +((table.bounds[2 + i] * 2.54) / 96).toFixed(2),
      disabled: agentEditing || handingOff || !table.can_edit_structure,
    });
    input.ariaLabel = label + "（厘米）";
    input.onchange = action(() => {
      if (!input.reportValidity()) return;
      const scale = (input.valueAsNumber * 96) / 2.54 / table.bounds[2 + i];
      return apply(
        {
          kind: "batch",
          edits: tableSizes(table, !i).map((n, j) =>
            dimensionEdit(!i, j, n * scale),
          ),
        },
        [0, 0],
      );
    });
    field.append(label, input, "厘米");
    return field;
  });
  return tableStack(...fields);
}
function tableTabs(context) {
  if (borderTool?.id !== context?.table.id) borderTool = null;
  if (context && !tableFocus)
    previousTab = toolCategories.find(
      (t) =>
        t.getAttribute("aria-pressed") === "true" &&
        !t.hasAttribute("data-table-tab"),
    );
  for (const dispose of ribbonCleanup) dispose();
  ribbonCleanup = [];
  tableFocus = context;
  tableMoveFrame();
  if (!desktopEditing) return;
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
  const { table, cell, area, apply } = context;
  const layout = $("tableLayoutTools"),
    design = $("tableDesignTools");
  layout.replaceChildren();
  design.replaceChildren();
  const button = (parent, label, run) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = action(run);
    b.disabled = agentEditing || handingOff || !table.can_edit_structure;
    parent.append(b);
    return b;
  };
  const commands = new Map(
    Array.from(
      $("tableEditor").querySelectorAll("[data-table-command]"),
      (b) => [b.dataset.tableCommand, b],
    ),
  );
  context.remove = () => commands.get("删除表格").click();
  const tile = (name, label = name) => {
    const control = commands.get(name);
    if (!control) return;
    const b = button(layout, label, () => control.click());
    b.disabled ||= control.disabled;
    return b;
  };
  const selectButton = button(layout, "选择表格", () =>
    selectWholeTable(context),
  );
  const remove = button(layout, "删除", () => {});
  const menu = document.createElement("div");
  menu.popover = "auto";
  menu.className = "toolbar-menu";
  remove.popoverTargetElement = menu;
  layout.append(menu);
  installRibbonPopover(menu, remove);
  for (const label of ["删除列", "删除行", "删除表格"]) {
    const command =
      commands.get(label) ?? commands.get(label.replace("删除", "删除所选"));
    button(menu, label, () => {
      menu.hidePopover();
      command.click();
    });
  }
  const inserts = ["上方插入行", "下方插入行", "左侧插入列", "右侧插入列"].map(
    (name, i) => {
      const b = tile(name);
      if (b && i % 2 === 0) b.dataset.reverse = "";
      return [b, i < 2 ? "insertRow" : "insertColumn"];
    },
  );
  const merge = tile("合并所选单元格");
  const split = tile("拆分单元格");
  for (const name of context.selection
    ? ["合并所选单元格"]
    : ["下方插入行", "右侧插入列", "拆分单元格"]) {
    const control = $("tableEditor").querySelector(
      '[data-table-command="' + name + '"]',
    );
    if (!control) continue;
    const b = button($("selectionTools"), name, () => control.click());
    b.dataset.tableShortcut = name;
    b.disabled ||= control.disabled;
  }
  const { row, col, rows, cols } = area;
  for (const axis of ["row", "col"]) {
    const horizontal = axis === "col";
    const sizes = tableSizes(table, horizontal);
    const start = (horizontal ? col : row) - 1;
    const count = horizontal ? cols : rows;
    const extent = sizes.slice(start, start + count).reduce((a, b) => a + b, 0);
    const label = document.createElement("label");
    label.textContent = horizontal ? "列宽" : "行高";
    const input = document.createElement("input");
    Object.assign(input, {
      type: "number",
      min: "0.01",
      step: "any",
      value: String(+(sizes[start] * 0.75).toFixed(2)),
      disabled: agentEditing || handingOff,
    });
    input.style.width = "5em";
    const resize = (pt) =>
      apply(
        {
          kind: "batch",
          edits: Array.from({ length: count }, (_, i) =>
            dimensionEdit(horizontal, start + i, pt / 0.75),
          ),
        },
        [0, 0],
      );
    input.onchange = action(
      () => input.reportValidity() && resize(input.valueAsNumber),
    );
    label.append(input);
    layout.append(label);
    button(layout, horizontal ? "平均分布列" : "平均分布行", () =>
      resize((extent / count) * 0.75),
    ).disabled ||= count < 2;
  }
  if (
    !context.selection &&
    cell.cell.row_span === 1 &&
    cell.cell.col_span === 1
  )
    button(layout, "拆分单元格", () => {
      if (splitContext) return;
      splitContext = context;
      $("tableDialogTitle").textContent = "拆分单元格";
      $("confirmTable").textContent = "拆分";
      $("newTableRows").value = "1";
      $("newTableCols").value = "2";
      $("tableDialog").showModal();
    });
  const splitButton =
    split ??
    Array.from(layout.children).find((n) => n.textContent === "拆分单元格");
  const dimensions = [...layout.querySelectorAll(":scope > label")];
  const distribute = [...layout.children].filter((n) =>
    n.textContent.startsWith("平均分布"),
  );
  tableLayoutMenu(layout, button, context);
  const command = (label) =>
    Array.from(layout.children).find((n) => n.textContent === label);
  tableRibbon(layout, [
    ["表格", [[selectButton, "table"]]],
    ["行和列", [[remove, "deleteTable"], ...inserts]],
    [
      "合并",
      [
        [merge, "mergeCells"],
        [splitButton, "splitCells"],
      ],
    ],
    [
      "单元格大小",
      [
        [tableStack(...dimensions)],
        [tableStack(...distribute)],
        [command("适应内容"), "tableSize"],
      ],
    ],
    ["对齐方式", [[command("单元格设置"), "paragraph"]]],
    ["表格尺寸", [[tableMetrics(table, apply)]]],
  ]);
  tablePresets(design, button, context);
  const flags = [
    "firstRow",
    "lastRow",
    "firstCol",
    "lastCol",
    "bandRow",
    "bandCol",
  ];
  ["标题行", "汇总行", "第一列", "最后一列", "镶边行", "镶边列"].forEach(
    (name, i) => {
      const b = button(design, name, () =>
        apply(
          {
            kind: "styleFlags",
            ...Object.fromEntries(
              flags.map((key, j) => [
                key,
                i === j ? !table.style_flags[j] : table.style_flags[j],
              ]),
            ),
          },
          [0, 0],
        ),
      );
      b.setAttribute("aria-pressed", String(table.style_flags[i]));
    },
  );
  button(design, "填充与边框", () => {
    showFormatInspector();
    $("tableEditor").scrollIntoView({ block: "nearest" });
  });
  const buttons = [...design.querySelectorAll(":scope > button")];
  const toggles = tableStack(...buttons.slice(3, 9));
  toggles.classList.add("table-flags");
  tableRibbon(design, [
    ["表格样式选项", [[toggles]]],
    [
      "表格样式",
      [
        [buttons[0], "table"],
        [buttons.at(-1), "shape"],
      ],
    ],
    [
      "绘制边框",
      [
        [
          tableStack(
            ...design.querySelectorAll(":scope > input,:scope > select"),
          ),
        ],
        [buttons[1], "draw"],
        [buttons[2], "clear"],
      ],
    ],
  ]);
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
    grid = { positions, merged };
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
function selectionLayer(sheet) {
  let layer = sheet.querySelector("[data-table-selection]");
  if (!layer) {
    layer = document.createElement("div");
    layer.dataset.tableSelection = "";
    layer.setAttribute("aria-hidden", "true");
    sheet.append(layer);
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
    if (!e.buttons) node.style.cursor = borderTool ? "crosshair" : hit(e);
  });
  node.addEventListener("pointerdown", (e) => {
    const table = cellTable(cell);
    if (!table || table.rotation || table.flips.some(Boolean)) return;
    const [r, c] = cellPosition(table, cell);
    if (
      e.button ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      regionMode ||
      agentEditing ||
      handingOff ||
      !table.can_edit_structure
    )
      return;
    if (
      borderTool &&
      borderTool.id === table.id &&
      !borderTool.erase &&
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
          for (const next of [false, true]) {
            const edge = {
              row: r + 1 + Number(next && !vertical),
              col: c + 1 + Number(next && vertical),
              side: vertical
                ? next
                  ? "left"
                  : "right"
                : next
                  ? "top"
                  : "bottom",
            };
            edits.push(...borderEdits(tool, edge));
          }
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
        overlay = selectionLayer($("canvas").firstElementChild);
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
function borderEdits(tool, edge) {
  const edits = [];
  if (!tool.erase)
    edits.push({
      kind: "setBorderStroke",
      ...edge,
      stroke: {
        width: (tool.width.valueAsNumber || 1) / 0.75,
        dash: tool.dash.value,
      },
    });
  edits.push({
    kind: "setBorderPaint",
    ...edge,
    paint: { color: tool.erase ? null : tool.color.value, opacity: 1 },
  });
  return edits;
}
function borderPointer(event, table) {
  if (!borderTool || borderTool.id !== table.id) return false;
  event.preventDefault();
  const edits = new Map();
  const tool = borderTool;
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
    const sides = ["top", "right", "bottom", "left"];
    const paint = { color: tool.erase ? null : tool.color.value, opacity: 1 };
    const add = (i, j, k) => {
      if (!table.rows[i]?.[j] || table.rows[i][j].cell.covered) return;
      const side = sides[k];
      for (const edit of borderEdits(tool, { row: i + 1, col: j + 1, side }))
        edits.set(edit.kind + [i, j, k].join(), edit);
    };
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
    add(y, x, edge);
    add(
      y + [-1, 0, target.cell.row_span, 0][edge],
      x + [0, target.cell.col_span, 0, -1][edge],
      (edge + 2) % 4,
    );
    current.style.setProperty(
      "border-" + sides[edge],
      (tool.width.valueAsNumber || 1) +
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
          merge && edits.size === 2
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
function tablePresets(design, button, context) {
  const { table, apply } = context;
  const colors = state.deck.themes[state.deck.slides[page].theme]?.colors;
  const gallery = /* AAW_TABLE_STYLES */ [];
  const trigger = button(design, "表格样式", () => {});
  const menu = document.createElement("div");
  menu.className = "toolbar-menu table-style-gallery";
  menu.popover = "auto";
  trigger.popoverTargetElement = menu;
  design.append(menu);
  installRibbonPopover(menu, trigger);
  const clearPreview = () => {
    for (const n of $("canvas").querySelectorAll("[data-table-preview]")) {
      n.removeAttribute("data-table-preview");
      n.style.removeProperty("--table-preview");
    }
  };
  menu.addEventListener("beforetoggle", (e) => {
    clearPreview();
    if (e.newState !== "open" || menu.childElementCount) return;
    for (const [i, [id, name, fills]] of gallery.entries()) {
      if (i % 7 === 0) {
        const label = document.createElement("div");
        label.textContent =
          i === 0 ? "主题样式 1" : i === 7 ? "主题样式 2" : name;
        menu.append(label);
      }
      const b = button(menu, "", () => {
        menu.hidePopover();
        const style = { kind: "style", id };
        return apply(
          !table.style_id && !table.style_flags.some(Boolean)
            ? {
                kind: "batch",
                edits: [
                  style,
                  {
                    kind: "styleFlags",
                    firstRow: true,
                    lastRow: false,
                    firstCol: false,
                    lastCol: false,
                    bandRow: true,
                    bandCol: false,
                  },
                ],
              }
            : style,
          [0, 0],
        );
      });
      b.dataset.hint = b.ariaLabel = name;
      b.setAttribute("aria-pressed", String(id === table.style_id));
      const palette = Object.fromEntries(
        Object.entries(fills).map(([region, [key, tone, value]]) => {
          const base = colors?.[key] ?? (key === "lt1" ? "#ffffff" : "#333333");
          const mix = { tint: "white", shade: "black", alpha: "transparent" }[
            tone
          ];
          return [
            region,
            mix
              ? "color-mix(in srgb, " +
                base +
                " " +
                Number(value) / 1000 +
                "%, " +
                mix +
                ")"
              : base,
          ];
        }),
      );
      const flags =
        !table.style_id && !table.style_flags.some(Boolean)
          ? [true, false, false, false, true, false]
          : table.style_flags;
      const [header, total, first, last, rows, cols] = flags;
      const fill = (r, c, height, width) =>
        (total && r === height && palette.lastRow) ||
        (header && r === 1 && palette.firstRow) ||
        (last && c === width && palette.lastCol) ||
        (first && c === 1 && palette.firstCol) ||
        (cols && palette[(c - Number(first)) % 2 ? "band1V" : "band2V"]) ||
        (rows && palette[(r - Number(header)) % 2 ? "band1H" : "band2H"]) ||
        palette.wholeTbl ||
        "transparent";
      for (let r = 1; r <= 4; r++)
        for (let c = 1; c <= 4; c++) {
          const swatch = document.createElement("span");
          swatch.style.backgroundColor = fill(r, c, 4, 4);
          b.append(swatch);
        }
      b.onpointerenter = () => {
        for (const n of $("canvas").querySelectorAll(".table-cell")) {
          if (!n.dataset.objectId.startsWith(table.id + "/cell[")) continue;
          const [r, c] = n.dataset.objectId
            .split("/cell[")[1]
            .split(",")
            .map((v) => parseInt(v, 10));
          n.style.setProperty(
            "--table-preview",
            fill(r, c, table.rows.length, table.rows[0].length),
          );
          n.setAttribute("data-table-preview", "");
        }
      };
      b.onpointerleave = clearPreview;
    }
  });
  const color = document.createElement("input");
  color.type = "color";
  color.ariaLabel = "画笔颜色";
  color.value = borderTool?.color.value ?? "#4472c4";
  design.append(color);
  const width = document.createElement("input");
  Object.assign(width, {
    type: "number",
    min: "0.1",
    max: "100",
    step: "0.1",
    value: borderTool?.width.value ?? "1",
    ariaLabel: "画笔粗细（pt）",
  });
  width.style.width = "4em";
  const dash = document.createElement("select");
  dash.ariaLabel = "画笔线型";
  for (const [key, label] of Object.entries({
    solid: "实线",
    dot: "点线",
    dash: "虚线",
    dashDot: "点划线",
  }))
    dash.add(new Option(label, key, false, key === borderTool?.dash.value));
  design.append(width, dash);
  if (borderTool) Object.assign(borderTool, { color, width, dash });
  for (const erase of [false, true]) {
    const b = button(design, erase ? "橡皮擦" : "绘制边框", () => {
      borderTool =
        borderTool?.erase === erase
          ? null
          : { id: table.id, erase, color, width, dash };
      tableTabs(context);
    });
    b.setAttribute("aria-pressed", String(borderTool?.erase === erase));
  }
}

function tablePreview(table) {
  const sheet = $("canvas").firstElementChild;
  const deck = state.deck;
  const byId = new Map(table.rows.flat().map((c) => [c.id, c]));
  const parts = [...sheet.querySelectorAll(".table-cell")].filter((n) =>
    byId.has(n.dataset.objectId),
  );
  const frame = sheet.querySelector("[data-table-frame]");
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
    if (bounds) position(overlay, bounds, X, Y);
    if (!lines.length) return;
    const borders = table.borders.map((b) => ({
      ...b,
      points: b.points.map((v, i) => (i % 2 ? Y(v) : X(v))),
    }));
    const { layer } = tableBorders({ ...table, borders }, deck, true, 0);
    const next = [...layer.children];
    for (const part of next) part.dataset.tableLines = table.id;
    lines[0].before(layer);
    lines.forEach((n) => n.remove());
    lines = next;
  };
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
      selectionLayer(sheet),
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
        ...sheet.querySelectorAll(".table-cell,[data-table-lines]"),
      ].filter(
        (n) =>
          n.dataset.tableLines === table.id ||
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

function tableLayoutMenu(layout, button, context) {
  const { table, area, apply, cell } = context;
  const { row, col, rows, cols } = area;
  const trigger = button(layout, "单元格设置", () => {});
  const menu = document.createElement("div");
  menu.className = "toolbar-menu";
  menu.popover = "auto";
  trigger.popoverTargetElement = menu;
  layout.append(menu);
  installRibbonPopover(menu, trigger);
  const items = table.rows
    .slice(row - 1, row - 1 + rows)
    .flatMap((line) => line.slice(col - 1, col - 1 + cols))
    .filter((c) => !c.cell.covered);
  const field = (title, input) => {
    const label = document.createElement("label");
    label.textContent = title;
    label.append(input);
    Object.assign(label.style, {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      gap: "12px",
      padding: "4px 8px",
    });
    menu.append(label);
    return input;
  };
  function choice(title, options, value, property, version) {
    const select = field(title, document.createElement("select"));
    for (const [key, name] of options)
      select.add(new Option(name, key, false, value === key));
    select.onchange = action(async () => {
      const text = select.value;
      await context.formatCells(
        items.map((s) => ({
          object: s.id,
          property,
          version: s[version] ?? 0,
          text,
        })),
      );
    });
  }
  choice(
    "纵向对齐",
    [
      ["t", "顶端"],
      ["ctr", "居中"],
      ["b", "底端"],
    ],
    editableTextAnchor(cell),
    "textAnchor",
    "text_anchor_version",
  );
  choice(
    "文字方向",
    textOrientationOptions,
    cell.cell.orientation,
    "textOrientation",
    "text_orientation_version",
  );
  const fields = ["上", "右", "下", "左"].map((name, i) => {
    const input = field(name + "边距 (pt)", document.createElement("input"));
    Object.assign(input, {
      type: "number",
      min: "0",
      step: "any",
      required: true,
      value: String(+(cell.cell.padding[i] * 0.75).toFixed(2)),
    });
    input.style.width = "6em";
    return input;
  });
  button(menu, "应用边距", () => {
    if (fields.every((i) => i.reportValidity()))
      return apply(
        {
          kind: "margins",
          row,
          col,
          rows,
          cols,
          padding: fields.map((i) => Math.round(i.valueAsNumber * 12700)),
        },
        [0, 0],
      );
  });
  button(layout, "适应内容", () => {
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
}
