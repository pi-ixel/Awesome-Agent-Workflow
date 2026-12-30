/* global $, action, agentEditing, handingOff, readOnly, state, page, selected, selectedGroup, multi, rect, groupScene, objects,
   editableTextAnchor, ribbonChoice, tableFocus, tableCommon, unitsPerDegree, runStyleValues, homePaint, homeTextRange, homeTextTarget, projectMember, tablePreview, ribbonIcon, installRibbonPopover, installTableColors,
   closeRibbonMenus, scheduleSelectionTools, queueHistory, change, document, window, CSS, shapeBox, emuPerPixel,
   tableLocked, tableSizes, dimensionEdit, tableBatch, Option, shapeFrameEdits, showFormatInspector, setInspectorSection */
// 在同一个选择模型上取交集，避免混选时只改到部分对象。
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由嵌入编辑器调用。
const selectionTools = (() => {
  const paint = { fill: "#4472C4", stroke: "#333333" };
  let chooseText,
    controls,
    dragging = false;
  function members(slide) {
    if (rect) return [];
    if (selectedGroup === null && !multi.size)
      return (
        selected?.includes("/cell[") ? objects(slide) : slide.shapes
      ).filter((s) => s.id === selected);
    const scene = groupScene(slide);
    const all = objects(slide);
    const groups = new Set(selectedGroup === null ? [] : [selectedGroup]);
    if (multi.size && !tableFocus) {
      for (const item of all)
        if (multi.has(item.id)) {
          const group = [...scene.ancestors(item)].at(-1);
          if (group) groups.add(group.id);
        }
    }
    return all.filter(
      (item) =>
        selected === item.id ||
        multi.has(item.id) ||
        [...scene.ancestors(item)].some((group) => groups.has(group.id)),
    );
  }

  function textRange() {
    if (
      selected &&
      homeTextRange?.id === selected &&
      homeTextRange.end > homeTextRange.start
    ) {
      const target = homeTextTarget();
      if (target?.shape.version === homeTextRange.version)
        return {
          ...homeTextRange,
          quote: target.paragraphs
            .map((p) => p.runs.map((r) => r.text).join(""))
            .join("\n")
            .slice(target.start, target.end),
        };
    }
    return null;
  }

  function anchor() {
    const area = tableFocus?.area;
    return JSON.stringify([
      state.deck.slides[page].id,
      selected,
      selectedGroup,
      rect,
      area,
      [...multi],
      textRange(),
    ]);
  }

  function splitControls(host, key, title, icon, empty) {
    const box = document.createElement("span");
    box.className = "table-split";
    const main = document.createElement("button");
    main.type = "button";
    main.dataset.hint = main.ariaLabel = title;
    main.append(ribbonIcon(icon));
    const arrow = document.createElement("button");
    arrow.type = "button";
    arrow.className = "table-caret";
    arrow.dataset.hint = arrow.ariaLabel = "选择" + title;
    const menu = document.createElement("div");
    menu.className = "toolbar-menu home-tone-menu";
    menu.popover = "auto";
    menu.id = "selection-" + key;
    arrow.setAttribute("popovertarget", menu.id);
    $("selectionTools").after(menu);
    installRibbonPopover(menu, arrow);
    const colors = key in paint ? paint : homePaint;
    let target, snapshot;
    const apply = async (color) => {
      closeRibbonMenus();
      if (
        agentEditing ||
        handingOff ||
        readOnly ||
        !target ||
        snapshot !== anchor()
      )
        return;
      if (colors === homePaint) return chooseText(key, color);
      paint[key] = color;
      swatch();
      const changes = target
        .filter((s) => key !== "stroke" || visibleStroke(s.geometry))
        .map((s) => ({
          object: s.id,
          property: key,
          version: s[key + "_version"],
          text: JSON.stringify({ color: color === "none" ? null : color }),
        }));
      if (changes.length)
        await queueHistory(() => change({ op: "set", changes }));
    };
    const swatch = () => {
      const color = colors[key];
      main.style.setProperty(
        "--table-color",
        color === "none"
          ? "linear-gradient(150deg, transparent 42%, red 45% 55%, transparent 58%)"
          : color,
      );
    };
    main.onclick = action(() => apply(colors[key]));
    box.append(main, arrow);
    host.append(box);
    let current;
    installTableColors(menu, () => current, apply, empty);
    return (items, read) => {
      if (menu.matches(":popover-open") && (!items || snapshot !== anchor()))
        menu.hidePopover();
      target = items;
      box.hidden = !items;
      if (!items) return;
      snapshot = anchor();
      current = tableCommon(items, read);
      box.toggleAttribute("data-mixed", current === undefined);
      main.dataset.hint = title + (current === undefined ? "（混合）" : "");
      swatch();
    };
  }
  function visibleStroke(g) {
    return g.lineWidth > 0 && !!(g.line || g.lineGradient || g.linePattern);
  }

  function createAnchorMenu(host) {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.dataset.hint = trigger.ariaLabel = "文字垂直对齐";
    trigger.className = "selection-dropdown";
    trigger.append(ribbonIcon("verticalAnchor"));
    const menu = document.createElement("div");
    menu.className = "toolbar-menu";
    menu.popover = "auto";
    menu.id = "selection-anchor";
    trigger.setAttribute("popovertarget", menu.id);
    host.append(trigger);
    $("selectionTools").after(menu);
    installRibbonPopover(menu, trigger);
    let targets, snapshot;
    menu.addEventListener("beforetoggle", (event) => {
      if (event.newState !== "open" || !targets) return;
      const current = tableCommon(targets, editableTextAnchor);
      const choices = [
        ["t", "顶端对齐"],
        ["ctr", "垂直居中"],
        ["b", "底端对齐"],
      ];
      if (targets.every((s) => s.placeholder?.can_edit_text_anchor))
        choices.push(["inherit", "跟随版式"]);
      menu.replaceChildren(
        ...choices.map(([value, label]) => {
          const button = ribbonChoice(
            label,
            action(() => {
              if (
                agentEditing ||
                handingOff ||
                readOnly ||
                !targets ||
                snapshot !== anchor()
              )
                return;
              const changes = targets.map((s) => ({
                object: s.id,
                property: "textAnchor",
                version: s.text_anchor_version ?? 0,
                text: value,
              }));
              return queueHistory(() => change({ op: "set", changes }));
            }),
          );
          button.setAttribute("aria-pressed", String(current === value));
          return button;
        }),
      );
    });
    return (items) => {
      if (menu.matches(":popover-open") && (!items || snapshot !== anchor()))
        menu.hidePopover();
      trigger.hidden = !items;
      targets = items;
      if (items) snapshot = anchor();
    };
  }
  function install(choose) {
    chooseText = choose;
    const host = document.createElement("div");
    host.className = "table-float";
    host.id = "objectPaintTools";
    $("selectionProperties").before(host);
    const fill = splitControls(host, "fill", "填充颜色", "cellFill", "无填充");
    const line = splitControls(host, "stroke", "边框颜色", "penLine", null);
    const highlight = splitControls(
      host,
      "highlight",
      "文本高亮颜色",
      "highlight",
      "无颜色",
    );
    const ink = splitControls(host, "color", "字体颜色", "ink", null);
    const size = document.createElement("button");
    size.type = "button";
    size.ariaLabel = size.dataset.hint = "大小与位置";
    size.append(ribbonIcon("frameSize"));
    size.onclick = () => {
      showFormatInspector();
      setInspectorSection("frame");
    };
    host.append(size);
    controls = {
      host,
      fill,
      line,
      highlight,
      ink,
      size,
      align: createAnchorMenu(host),
    };
    $("selectionTools").addEventListener("mousedown", (e) => {
      if (e.button === 0) e.preventDefault();
    });
    // 形状、组合、连接线和整表在拖动时都使用指针捕获。
    const canvas = $("canvas");
    canvas.addEventListener("gotpointercapture", () => {
      dragging = true;
      $("selectionTools").hidden = true;
    });
    document.addEventListener(
      "lostpointercapture",
      () => {
        if (!dragging) return;
        dragging = false;
        scheduleSelectionTools();
      },
      true,
    );
  }
  function refresh() {
    if (!controls || !state) return;
    const { host, fill, line, highlight, ink, size } = controls;
    const slide = state.deck.slides[page];
    const part = textRange();
    const nodes = tableFocus || rect ? [] : members(slide);
    const locked = agentEditing || handingOff || readOnly;
    const editable =
      !locked &&
      !part &&
      nodes.length &&
      nodes.every((s) => s.editable && s.geometry);
    const target = part && !locked ? homeTextTarget() : null;
    const text = target?.runs.length
      ? target.runs.map((run) => runStyleValues(target.shape, run))
      : null;
    const canFill =
      editable &&
      nodes.every(
        (s) =>
          !s.endpoints &&
          s.geometry.kind !== "line" &&
          !s.geometry.inheritsFill &&
          !s.geometry.pictureFill,
      );
    controls.align(
      !locked &&
        !part &&
        nodes.length &&
        nodes.every(
          (s) => s.editable && !s.endpoints && editableTextAnchor(s) != null,
        )
        ? nodes
        : null,
    );
    fill(canFill ? nodes : null, (s) => s.geometry.fill);
    line(
      editable && nodes.some((s) => visibleStroke(s.geometry)) ? nodes : null,
      (s) => s.geometry.line,
    );
    highlight(text, (r) => (r.highlight_on ? r.highlight_color : "none"));
    ink(text, (r) => r.color);
    const other = $("selectionTools").querySelector(
      "[data-table-shortcut=toolbar]",
    );
    if (other) other.hidden = !!text;
    $("selectionProperties").hidden = !!tableFocus || !!rect || !!text;
    if (!tableFocus) {
      $("tableFrameControls")?.remove();
      updateFrames(slide, nodes, locked);
    } else $("inspectorFrameForm")?.remove();
    size.hidden = !!part || !!tableFocus || !$("inspectorFrameForm");
    host.hidden = [...host.children].every((n) => n.hidden);
  }

  const cm = 96 / 2.54;
  const locks = new Set();
  const origins = [0, 0];
  let baseline, activePanel;
  const base = (shape) => [
    shape.x,
    shape.y,
    shape.w,
    shape.h,
    shape.rotation ?? 0,
  ];
  // 旋转后仍固定对象本地左上角，和画布右下手柄的坐标系保持一致。
  function resized(initial, axis, next, lock) {
    const result = initial.slice();
    result[axis] = next;
    if (axis < 2 || axis === 4) return result;
    if (lock && initial[axis]) result[5 - axis] *= next / initial[axis];
    const dx = (result[2] - initial[2]) / 2,
      dy = (result[3] - initial[3]) / 2;
    const angle = (initial[4] * Math.PI) / 180;
    result[0] += dx * (Math.cos(angle) - 1) - dy * Math.sin(angle);
    result[1] += dy * (Math.cos(angle) - 1) + dx * Math.sin(angle);
    return result;
  }
  function updateFrames(slide, items, locked) {
    const group =
      !rect &&
      selectedGroup !== null &&
      $("canvas").querySelector("[data-selection-group]")?.frameAdapter;
    const id = group ? group.id : JSON.stringify(items.map((s) => s.id));
    const prior = $("inspectorFrameForm");
    if (
      prior &&
      activePanel?.id === id &&
      activePanel.slide === slide &&
      activePanel.locked === locked &&
      activePanel.group === group
    )
      return;
    prior?.remove();
    activePanel = null;
    if (!group && (!items.length || items.some((s) => s.cell || !s.editable))) {
      baseline = null;
      return;
    }
    const version = state.rev;
    const scene = groupScene(slide);
    const placement = scene.projector();
    // 混选时组合只占一个位置，按组变换，避免把每个子图形拉成一样大。
    const roots = new Map();
    for (const shape of items) {
      const owner = multi.size && [...scene.ancestors(shape)].at(-1);
      if (owner && !owner.transform) return;
      roots.set(owner ? slide.id + "#" + owner.id : shape.id, owner || shape);
    }
    const frames = group
      ? [group]
      : [...roots].map(([id, shape]) => {
          if (shape.transform && typeof shape.id === "number") {
            const values = [
              ...shape.transform.bounds.map((n) => n / emuPerPixel),
              shape.transform.rotation / unitsPerDegree,
            ];
            const preview = (next) => {
              const project = scene.projector(shape.id, {
                ...shape.transform,
                bounds: next
                  .slice(0, 4)
                  .map((n) => Math.round(n * emuPerPixel)),
                rotation: Math.round(next[4] * unitsPerDegree),
              });
              const outline = $("canvas").querySelector(
                '[data-selection-object="' + CSS.escape(id) + '"]',
              );
              if (outline)
                Object.assign(
                  outline.style,
                  shapeBox(next, next[4], state.deck),
                );
              for (const item of items) {
                if (![...scene.ancestors(item)].includes(shape)) continue;
                const projected = projectMember(
                  project(scene.parent(item)),
                  base(item).slice(0, 4),
                  item.rotation ?? 0,
                  [false, false],
                );
                const node = $("canvas").querySelector(
                  '[data-object-id="' + CSS.escape(item.id) + '"]',
                );
                if (node)
                  Object.assign(
                    node.style,
                    shapeBox(projected.bounds, projected.rotation, state.deck),
                  );
              }
            };
            return {
              id,
              values,
              preview,
              edits: (next) =>
                shapeFrameEdits(
                  {
                    id,
                    rotation_version: version,
                    geometry_versions: Array(4).fill(version),
                  },
                  next,
                  values,
                ),
            };
          }
          const parent = placement(scene.parent(shape));
          const original = base(shape);
          const frame = parent
            ? projectMember(parent, original.slice(0, 4), original[4], [
                false,
                false,
              ])
            : null;
          const values = frame ? [...frame.bounds, frame.rotation] : original;
          const edits = (next) => {
            const initial = original;
            const values = parent
              ? localFrame(
                  next,
                  [...frame.bounds, frame.rotation],
                  initial,
                  parent,
                )
              : next;
            return shapeFrameEdits(shape, values, initial);
          };
          return { id: shape.id, values, edits, line: !!shape.endpoints };
        });
    activePanel = { id, slide, locked, group };
    framePanel(id, frames, locked, async (next) => {
      if (group) return queueHistory(() => group.save(next[0], version));
      const changes = frames.flatMap((f, i) => f.edits(next[i]));
      if (changes.length)
        return queueHistory(() => change({ op: "set", changes }));
    });
  }

  function localFrame(next, world, original, parent) {
    const [a, b, c, d] = parent?.matrix ?? [1, 0, 0, 1];
    const determinant = a * d - b * c;
    const dx = next[0] - world[0] + (next[2] - world[2]) / 2;
    const dy = next[1] - world[1] + (next[3] - world[3]) / 2;
    const dw = (next[2] - world[2]) / Math.hypot(a, b);
    const dh = (next[3] - world[3]) / Math.hypot(c, d);
    const reverse = parent?.transform.flip_h !== parent?.transform.flip_v;
    return [
      original[0] + (d * dx - c * dy) / determinant - dw / 2,
      original[1] + (a * dy - b * dx) / determinant - dh / 2,
      original[2] + dw,
      original[3] + dh,
      original[4] + (reverse ? -1 : 1) * (next[4] - world[4]),
    ];
  }

  function tablePanel(context) {
    const { table } = context;
    let project;
    const preview = ([x, y, w, h]) => {
      const [left, top, width, height] = table.bounds;
      project ??= tablePreview(table);
      project(
        (p) => x + ((p - left) * w) / width,
        (p) => y + ((p - top) * h) / height,
      );
    };
    framePanel(
      table.id,
      [{ id: table.id, values: [...table.bounds, 0], preview }],
      tableLocked(table),
      ([next]) => {
        const edits = [];
        const [dx, dy] = next
          .slice(0, 2)
          .map((value, i) =>
            Math.round((value - table.bounds[i]) * emuPerPixel),
          );
        if (dx || dy) edits.push({ kind: "move", dx, dy });
        for (const horizontal of [true, false]) {
          const axis = horizontal ? 2 : 3;
          if (next[axis] === table.bounds[axis]) continue;
          const factor = next[axis] / table.bounds[axis];
          edits.push(
            ...tableSizes(table, horizontal).map((size, i) =>
              dimensionEdit(horizontal, i, size * factor),
            ),
          );
        }
        return tableBatch(context, edits);
      },
      true,
    );
  }

  function framePanel(id, frames, locked, save, table = false) {
    const panel = document.createElement("div");
    panel.id = table ? "tableFrameControls" : "inspectorFrameForm";
    panel.className = "frame-options";
    $(panel.id)?.remove();
    if (baseline?.id !== id)
      baseline = { id, sizes: frames.map((f) => f.values.slice()) };
    const origin = baseline.sizes;
    const length = (axis) => (axis ? state.deck.height : state.deck.width);
    const lock = document.createElement("input");
    lock.type = "checkbox";
    lock.checked = locks.has(id);
    lock.disabled = locked || frames.some((f) => !f.values[2] || !f.values[3]);
    lock.onchange = () => (lock.checked ? locks.add(id) : locks.delete(id));
    const section = (title) => {
      const details = document.createElement("details");
      details.open = true;
      const summary = document.createElement("summary");
      summary.textContent = title;
      details.append(summary);
      panel.append(details);
      return details;
    };
    const fields = [];
    const update = (values, skip = null) => {
      for (const { input, axis, percent } of fields) {
        if (input === skip && axis !== 4) continue;
        const numbers = values.map((v, i) =>
          percent
            ? (v[axis] * 100) / origin[i][axis]
            : axis === 4
              ? ((v[axis] % 360) + 360) % 360
              : (v[axis] - (axis < 2 ? origins[axis] * length(axis) : 0)) / cm,
        );
        const rounded = numbers.map((n) => Number(n.toFixed(3)));
        const same = rounded.every((v) => v === rounded[0]);
        if (input !== skip)
          input.value =
            same && Number.isFinite(rounded[0]) ? String(rounded[0]) : "";
        input.placeholder = same ? "—" : "混合";
        if (axis === 4)
          panel.style.setProperty("--rotation", (rounded[0] || 0) + "deg");
      }
    };
    const initial = frames.map((f) => f.values);
    let pending,
      previewing = false;
    function resetPreview() {
      if (previewing && panel.isConnected) preview(initial);
      previewing = false;
      pending = null;
      update(initial);
    }
    function preview(values) {
      // 只投影当前选择，松开时再提交一次。
      previewing = true;
      values.forEach((v, i) => {
        const frame = frames[i];
        if (frame.preview) return frame.preview(v);
        const node = $("canvas").querySelector(
          '[data-object-id="' + CSS.escape(frame.id) + '"]',
        );
        if (node?.previewFrame) node.previewFrame(v);
        else if (node) Object.assign(node.style, shapeBox(v, v[4], state.deck));
      });
    }
    const commit = action(async () => {
      const values = pending;
      if (!values || !panel.isConnected) return;
      if (
        values.every((v, i) =>
          v.every((n, j) => Math.abs(n - initial[i][j]) < 1e-8),
        )
      )
        return resetPreview();
      pending = null;
      if (agentEditing || handingOff || locked) return resetPreview();
      try {
        await save(values);
      } finally {
        if (panel.isConnected) resetPreview();
      }
    });
    const field = (name, axis, percent = false) => {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "number";
      input.step = percent || axis === 4 ? "1" : "0.01";
      input.ariaLabel =
        name +
        (percent
          ? "（%）"
          : axis === 4
            ? "（°）"
            : table
              ? "（厘米）"
              : "（cm）");
      const sizeField = axis === 2 || axis === 3;
      if (sizeField) input.min = "0";
      input.disabled = locked || (percent && origin.some((v) => !v[axis]));
      const unit = document.createElement("span");
      unit.className = "frame-number";
      unit.dataset.unit = percent ? "%" : axis === 4 ? "°" : "厘米";
      unit.append(input);
      const caption = document.createElement("span");
      caption.textContent = name;
      caption.dataset.unit = unit.dataset.unit;
      label.append(unit, caption);
      fields.push({ input, axis, percent });
      input.oninput = () => {
        const value = input.valueAsNumber;
        if (
          !Number.isFinite(value) ||
          input.validity.rangeUnderflow ||
          (sizeField && !value && (percent || !frames.every((f) => f.line))) ||
          Math.abs(value) > 1000000
        ) {
          pending = null;
          return;
        }
        pending = initial.map((v, i) =>
          resized(
            v,
            axis,
            percent
              ? (value * origin[i][axis]) / 100
              : axis === 4
                ? value
                : value * cm + (axis < 2 ? origins[axis] * length(axis) : 0),
            lock.checked,
          ),
        );
        preview(pending);
        update(pending, input);
      };
      input.onblur = () => (pending ? commit() : resetPreview());
      input.onkeydown = (event) => {
        if (event.isComposing) return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") resetPreview();
          input.blur();
        }
      };
      input.onpointerup = () => {
        if (pending) void commit();
      };
      return label;
    };
    const size = section(table ? "整表大小" : "大小");
    const grid = document.createElement("div");
    grid.className = "frame-size";
    grid.append(
      field("高度", 3),
      field("宽度", 2),
      field("缩放高度", 3, true),
      field("缩放宽度", 2, true),
    );
    const ratio = document.createElement("label");
    ratio.append(lock, "锁定纵横比");
    size.append(grid, ratio);
    const position = section("位置");
    for (const [i, name] of ["水平位置", "垂直位置"].entries()) {
      const line = document.createElement("div");
      line.className = "frame-position";
      const ref = document.createElement("select");
      ref.ariaLabel = name + "参照点";
      ref.append(new Option("左上角", "0"), new Option("中心", "0.5"));
      ref.value = String(origins[i]);
      ref.onchange = () => {
        origins[i] = Number(ref.value);
        update(initial);
      };
      const entry = field(name, i);
      line.append(entry, ref);
      position.append(line);
    }
    if (!table && !frames.some((f) => f.line)) {
      const rotation = section("旋转");
      const entry = field("角度", 4);
      const input = entry.querySelector("input");
      const dial = document.createElement("button");
      dial.type = "button";
      dial.className = "frame-angle";
      dial.ariaLabel = dial.dataset.hint = "拖动旋转角度";
      dial.disabled = locked;
      dial.onclick = () => input.focus();
      dial.onpointerdown = (e) => {
        if (e.button || !e.isPrimary) return;
        e.preventDefault();
        const box = dial.getBoundingClientRect();
        const move = (event) => {
          const x = event.clientX - box.left - box.width / 2,
            y = event.clientY - box.top - box.height / 2;
          if (Math.hypot(x, y) < 2) return;
          const step = event.shiftKey ? 15 : 0.1;
          const angle =
            Math.round((Math.atan2(y, x) * 180) / Math.PI / step) * step;
          input.value = String(Number(((angle + 360) % 360).toFixed(1)));
          input.oninput();
        };
        const end = (ok) => {
          dial.onpointermove =
            dial.onpointerup =
            dial.onlostpointercapture =
            dial.onpointercancel =
              null;
          window.removeEventListener("keydown", cancel, true);
          if (ok) void commit();
          else resetPreview();
        };
        const cancel = (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            end(false);
          }
        };
        window.addEventListener("keydown", cancel, true);
        dial.setPointerCapture(e.pointerId);
        dial.onpointermove = move;
        dial.onpointerup = (event) => {
          move(event);
          end(true);
        };
        dial.onlostpointercapture = dial.onpointercancel = () => end(false);
        move(e);
      };
      entry.className = "frame-rotation";
      entry.prepend(entry.lastChild, dial);
      rotation.append(entry);
    }
    panel.showFrame = (values) => {
      if (!pending && frames.length === 1) update([values]);
    };
    update(initial);
    $("inspectorFrame").prepend(panel);
  }
  return {
    install,
    refresh,
    anchor,
    textRange,
    tablePanel,
    localFrame,
    members,
    locked: (id) => locks.has(JSON.stringify([id])) || locks.has(id),
    get dragging() {
      return dragging;
    },
  };
})();
