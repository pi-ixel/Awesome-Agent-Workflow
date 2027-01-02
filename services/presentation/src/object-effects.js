/* global $, action, agentEditing, change, CSS, desktopEditing, document, groupScene, handingOff, inspectorOpen, multi, Option, page, readOnly, ribbonIcon, selected, selectedGroup, state, updateRangeProgress, requestAnimationFrame, cancelAnimationFrame */

// 同一个合成器用于编辑画布、缩略图、放映和本地预览。滤镜尺寸按对象的文稿坐标计算，缩放时无需重新栅格化源图。
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 编辑器及功能区嵌入此模块。
const objectEffects = (() => {
  let sequence = 0;
  const paintNodes = new WeakMap();
  const svg = (name, attrs) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attrs))
      node.setAttribute(key, value);
    return node;
  };
  const opacity = (fx) => 1 - (fx.transparency ?? 0) / 100;
  const tint = (paint) =>
    paint.color === "none"
      ? "transparent"
      : "color-mix(in srgb, " +
        paint.color +
        " " +
        opacity(paint) * 100 +
        "%, transparent)";
  function filterFor(target, container, effects, bounds) {
    const { shadow, glow, softEdge, format3d: bevel, reflection } = effects;
    const w = Math.max(bounds.w * 0.75, 1),
      h = Math.max(bounds.h * 0.75, 1);
    const pair = (value) => [value / w, value / h].join(" ");
    const graph = svg("filter", {
      id: "pptx-effects-" + ++sequence,
      x: "-150%",
      y: "-150%",
      width: "400%",
      height: "400%",
      "color-interpolation-filters": "sRGB",
      primitiveUnits: "objectBoundingBox",
    });
    const add = (name, attrs) => {
      const part = svg("fe" + name, attrs);
      graph.append(part);
      return part;
    };
    const layers = [];
    const paint = (input, color, alpha, result) => {
      add("Flood", { "flood-color": color, "flood-opacity": alpha });
      add("Composite", { in2: input, operator: "in", result });
    };
    const blur = (input, radius, result) =>
      add("GaussianBlur", {
        in: input,
        stdDeviation: pair(radius / 3),
        result,
      });
    const offset = (input, angle, distance, result) => {
      const a = (angle * Math.PI) / 180;
      add("Offset", {
        in: input,
        dx: (Math.cos(a) * distance) / w,
        dy: (Math.sin(a) * distance) / h,
        result,
      });
    };
    if (glow?.radius) {
      blur("SourceAlpha", glow.radius * 1.5, "halo");
      paint("halo", glow.color, opacity(glow), "glow");
      layers.push("glow");
    }
    if (shadow && shadow.kind !== "inner") {
      // 按尺寸放大或收缩轮廓，距离与方向相互独立。
      const delta = ((shadow.size - 100) * Math.min(w, h)) / 200;
      if (delta)
        add("Morphology", {
          in: "SourceAlpha",
          operator: delta > 0 ? "dilate" : "erode",
          radius: pair(Math.abs(delta)),
          result: "spread",
        });
      blur(delta ? "spread" : "SourceAlpha", shadow.blur, "shadowBlur");
      const rotation = shadow.rotate === false ? bounds.rotation || 0 : 0;
      offset("shadowBlur", shadow.angle - rotation, shadow.distance, "offset");
      let mask = "offset";
      if (shadow.kind === "perspective" && shadow.skew) {
        const skew = (Math.tan((shadow.skew * Math.PI) / 180) * h) / w;
        const merge = [];
        for (let i = 0; i < 8; i++) {
          add("Flood", {
            x: 0,
            y: i / 8,
            width: 1,
            height: 0.126,
            result: "band",
          });
          add("Composite", {
            in: "offset",
            in2: "band",
            operator: "in",
            result: "slice",
          });
          add("Offset", {
            in: "slice",
            dx: (skew * (i - 7)) / 8,
            result: "slice" + i,
          });
          merge.push("slice" + i);
        }
        const projected = add("Merge", { result: "projected" });
        for (const input of merge)
          projected.append(svg("feMergeNode", { in: input }));
        mask = "projected";
      }
      paint(mask, shadow.color, opacity(shadow), "outer");
      layers.push("outer");
    }
    if (bevel?.depth) {
      const count = Math.min(12, Math.ceil(bevel.depth));
      for (let i = count; i > 0; i--) {
        offset("SourceAlpha", 45, (bevel.depth * i) / count, "depth");
        paint("depth", bevel.depthColor, 1, "depth" + i);
        layers.push("depth" + i);
      }
    }
    if (bevel?.contour) {
      add("Morphology", {
        in: "SourceAlpha",
        operator: "dilate",
        radius: pair(bevel.contour),
        result: "contour",
      });
      paint("contour", bevel.contourColor, 1, "edge");
      layers.push("edge");
    }
    layers.push("SourceGraphic");
    if (bevel && (bevel.top !== "none" || bevel.bottom !== "none")) {
      blur("SourceAlpha", bevel.topWidth || bevel.bottomWidth, "relief");
      const light = add("SpecularLighting", {
        in: "relief",
        surfaceScale: (bevel.topHeight || bevel.bottomHeight) / Math.min(w, h),
        specularConstant: bevel.material === "matte" ? 0.35 : 1,
        specularExponent: bevel.material === "metal" ? 10 : 4,
        result: "lit",
      });
      light.append(
        svg("feDistantLight", {
          azimuth: bevel.lightAngle,
          elevation: bevel.lighting === "flat" ? 70 : 32,
        }),
      );
      add("Composite", {
        in: "lit",
        in2: "SourceAlpha",
        operator: "in",
        result: "bevel",
      });
      layers.push("bevel");
    }
    if (shadow?.kind === "inner") {
      blur("SourceAlpha", shadow.blur, "inside");
      offset("inside", shadow.angle, shadow.distance, "inset");
      add("Composite", {
        in: "SourceAlpha",
        in2: "inset",
        operator: "out",
        result: "rim",
      });
      paint("rim", shadow.color, opacity(shadow), "inner");
      layers.push("inner");
    }
    if (layers.length > 1 || softEdge) {
      const merge = add("Merge", { result: "object" });
      for (const input of layers)
        merge.append(svg("feMergeNode", { in: input }));
      if (softEdge) {
        blur("SourceAlpha", softEdge * 2, "soft");
        add("Composite", { in: "object", in2: "soft", operator: "in" });
      }
      container.append(graph);
      target.style.filter = "url(#" + graph.id + ")";
    }
    if (reflection && reflection.size > 0) {
      target.style.webkitBoxReflect =
        "below " +
        (100 * reflection.distance) / h +
        "% linear-gradient(to top, rgba(0,0,0," +
        opacity(reflection) +
        "), transparent " +
        reflection.size +
        "%)";
    }
  }
  const cache = new WeakMap();
  function paint(target, effects, bounds, deckWidth, isText) {
    const previous = cache.get(target);
    if (previous) {
      previous.defs.remove();
      target.style.filter = previous.filter;
      target.style.webkitBoxReflect = previous.reflect;
      target.style.transform = previous.transform;
      if (isText) {
        target.style.webkitTextFillColor = previous.fill;
        target.style.webkitTextStroke = previous.outline;
      }
      cache.delete(target);
    }
    if (!effects || !Object.keys(effects).length) return;
    const defs = svg("svg", { width: 0, height: 0, "aria-hidden": "true" });
    defs.style.cssText = "position:absolute;pointer-events:none";
    const style = target.style;
    cache.set(target, {
      defs,
      filter: style.filter,
      reflect: style.webkitBoxReflect,
      transform: style.transform,
      fill: style.webkitTextFillColor,
      outline: style.webkitTextStroke,
    });
    const unit = (value) => (value * 400) / (3 * deckWidth) + "cqw";
    if (isText) {
      if (effects.fill?.color && effects.fill.transparency !== null)
        style.webkitTextFillColor = tint(effects.fill);
      else if (effects.fill?.transparency != null)
        style.webkitTextFillColor = tint({ ...effects.fill, color: "currentColor" });
      if (effects.outline?.color && effects.outline.width != null)
        style.webkitTextStroke =
          unit(effects.outline.width) + " " + tint(effects.outline);
    }
    const rotation = effects.rotation3d;
    if (rotation) {
      const camera = rotation.camera || "";
      const horizontal = camera.includes("Left")
        ? -30
        : camera.includes("Right")
          ? 30
          : 0;
      const vertical =
        camera.includes("Above") || camera.includes("Up")
          ? 25
          : camera.includes("Below")
            ? -25
            : 0;
      const distance =
        (Math.max(bounds.w, bounds.h) * 0.375) /
        Math.tan(((rotation.perspective || 45) * Math.PI) / 360);
      const perspective =
        rotation.camera?.startsWith("perspective") || rotation.perspective
          ? "perspective(" + unit(distance) + ") "
          : "";
      style.transform =
        (style.transform === "none" ? "" : style.transform) +
        " " +
        perspective +
        "rotateZ(" +
        rotation.z +
        "deg) rotateY(" +
        (rotation.x + horizontal) +
        "deg) rotateX(" +
        (rotation.y + vertical) +
        "deg)";
    }
    filterFor(target, defs, effects, bounds);
    if (defs.childElementCount) target.after(defs);
  }
  function display(node, effects) {
    const data = paintNodes.get(node);
    if (!data) return;
    const { label, bounds, width } = data;
    paint(node, effects?.shape, bounds, width, false);
    if (label) paint(label, effects?.text, bounds, width, true);
  }
  function mount(node, label, model, bounds, width) {
    paintNodes.set(node, { label, bounds, width });
    if (model.effects) display(node, model.effects);
  }
  const defaults = /* AAW_EFFECT_DEFAULTS */ {};
  const bevels = {
    none: "无",
    circle: "圆形",
    relaxedInset: "宽松嵌入",
    slope: "斜面",
    cross: "十字",
    angle: "角度",
    softRound: "柔圆",
    convex: "凸起",
    coolSlant: "斜切",
    divot: "凹坑",
    riblet: "棱纹",
    hardEdge: "硬边",
    artDeco: "装饰艺术",
  };
  const materials = {
    warmMatte: "暖色哑光",
    matte: "哑光",
    plastic: "塑料",
    metal: "金属",
    softMetal: "柔和金属",
    dkEdge: "深色边缘",
    translucentPowder: "半透明粉末",
    powder: "粉末",
    clear: "透明",
    flat: "平面",
    softEdge: "柔和边缘",
    legacyWireframe: "线框",
  };
  const lighting = {
    threePt: "三点",
    twoPt: "两点",
    balanced: "平衡",
    soft: "柔和",
    harsh: "强烈",
    flood: "泛光",
    contrasting: "对比",
    morning: "清晨",
    sunrise: "日出",
    sunset: "日落",
    chilly: "寒冷",
    freezing: "冰冷",
    flat: "平面",
    glow: "发光",
    brightRoom: "明亮室内",
  };
  const cameras = {
    orthographicFront: "正面",
    isometricTopUp: "等距上方",
    isometricLeftUp: "等距左上",
    isometricRightUp: "等距右上",
    perspectiveFront: "透视正面",
    perspectiveLeft: "透视左侧",
    perspectiveRight: "透视右侧",
    perspectiveAbove: "透视上方",
    perspectiveBelow: "透视下方",
  };
  const color = ["color", "颜色", "color"];
  const percentage = ["transparency", "透明度", 100, "%"];
  const angle = ["angle", "角度", 360, "°", 0];
  const distance = ["distance", "距离", 100, "磅"];
  const blur = ["blur", "模糊", 100, "磅"];
  const shades = ["#4472C4", "#ED7D31", "#70AD47", "#FFC000", "#A64D79"];
  const sections = {
    fill: [
      "文字填充",
      [color, percentage],
      [["无填充", { color: "none" }], ...shades.map((c) => [c, { color: c }])],
    ],
    outline: [
      "文字轮廓",
      [
        color,
        ["width", "宽度", 20, "磅"],
        percentage,
        [
          "dash",
          "线型",
          {
            solid: "实线",
            dot: "点线",
            dash: "短划线",
            lgDash: "长划线",
            dashDot: "点划线",
          },
        ],
      ],
      [["无轮廓", { color: "none" }], ...shades.map((c) => [c, { color: c }])],
    ],
    shadow: [
      "阴影",
      [
        ["kind", "类型", { outer: "外部", inner: "内部", perspective: "透视" }],
        color,
        ["size", "大小", 200, "%"],
        blur,
        distance,
        percentage,
        angle,
        ["skew", "倾斜", 89, "°", -89],
        ["rotate", "随形状旋转", "check"],
      ],
      [
        ["右下偏移", { kind: "outer", angle: 45, distance: 3 }],
        ["居中", { kind: "outer", distance: 0, size: 105, blur: 6 }],
        ["左下偏移", { kind: "outer", angle: 135, distance: 3 }],
        ["内部右下", { kind: "inner", angle: 45 }],
        ["内部左上", { kind: "inner", angle: 225 }],
        ["透视", { kind: "perspective", angle: 90, skew: -30 }],
      ],
    ],
    reflection: [
      "映像",
      [percentage, ["size", "大小", 100, "%"], blur, distance],
      [30, 55, 90].flatMap((size) =>
        [0, 4].map((gap) => [
          "映像 " + size + "% · " + gap + " 磅",
          { size, distance: gap },
        ]),
      ),
    ],
    glow: [
      "发光",
      [color, ["radius", "大小", 100, "磅"], percentage],
      shades.map((c) => [c, { color: c, radius: 8 }]),
    ],
    softEdge: [
      "柔化边缘",
      [["radius", "大小", 100, "磅"]],
      [1, 2.5, 5, 10, 25, 50].map((value) => [value + " 磅", value]),
    ],
    format3d: [
      "三维格式",
      [
        ["top", "顶部棱台", bevels],
        ["topWidth", "顶部宽度", 50, "磅"],
        ["topHeight", "顶部高度", 50, "磅"],
        ["bottom", "底部棱台", bevels],
        ["bottomWidth", "底部宽度", 50, "磅"],
        ["bottomHeight", "底部高度", 50, "磅"],
        ["depth", "深度", 200, "磅"],
        ["depthColor", "深度颜色", "color"],
        ["contour", "轮廓", 20, "磅"],
        ["contourColor", "轮廓颜色", "color"],
        ["material", "材质", materials],
        ["lighting", "光照", lighting],
        ["lightAngle", "光照角度", 360, "°", -360],
      ],
      [
        ["圆形", { top: "circle", depth: 3 }],
        ["棱角", { top: "angle", depth: 6 }],
        ["金属", { top: "convex", material: "metal", depth: 4 }],
        ["斜面", { top: "slope", depth: 8 }],
      ],
    ],
    rotation3d: [
      "三维旋转",
      [
        ["camera", "相机", cameras],
        ...["x", "y", "z"].map((k) => [
          k,
          k.toUpperCase() + " 旋转",
          360,
          "°",
          -360,
        ]),
        ["perspective", "透视", 180, "°"],
      ],
      [
        ["正面", { x: 0, y: 0, z: 0 }],
        ["左上", { x: 25, y: 35, z: 0 }],
        ["右上", { x: 25, y: -35, z: 0 }],
        ["左下", { x: -25, y: 35, z: 0 }],
        ["右下", { x: -25, y: -35, z: 0 }],
        [
          "透视",
          { x: 25, y: -30, z: 5, perspective: 45, camera: "perspectiveFront" },
        ],
      ],
    ],
  };
  const element = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  const expanded = new Set(["shape.shadow", "text.fill"]);
  let frame = 0,
    active,
    generation,
    activeKey;
  function resetPreview() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (active)
      for (const { node, model } of active) display(node, model.effects);
    active = null;
  }
  function selection(slide, scope) {
    if (selectedGroup !== null) {
      const group = slide.groups.find((g) => g.id === selectedGroup);
      if (!group) return [];
      if (scope === "shape")
        return [
          {
            model: group,
            id: slide.id + "#" + group.id,
            version: slide.grouping_version ?? 0,
            selector: "[data-group='" + group.id + "']",
            group: true,
          },
        ];
    }
    const scene = selectedGroup !== null && groupScene(slide);
    const list = slide.shapes.filter((s) =>
      scene
        ? [...scene.ancestors(s)].some((g) => g.id === selectedGroup)
        : multi.size
          ? multi.has(s.id)
          : s.id === selected,
    );
    if (list.some((s) => s.cell || s.media || s.chart || s.endpoints))
      return [];
    return list
      .filter(
        (s) =>
          scope === "shape" ||
          (!s.picture &&
            (s.textbox ||
              s.geometry?.hasText ||
              s.text ||
              s.paragraphs?.length)),
      )
      .map((model) => ({
        model,
        id: model.id,
        version: model.effects_version ?? 0,
        selector: '[data-object-id="' + CSS.escape(model.id) + '"]',
      }));
  }
  // 角度盘与数值框共享输入和提交事件。指针离开圆周后仍继续跟随。
  function angleDial(input) {
    const dial = element("span", "effect-dial");
    const draw = () =>
      dial.style.setProperty(
        "--dial-angle",
        (input.valueAsNumber || 0) + "deg",
      );
    draw();
    input.addEventListener("input", draw);
    dial.onpointerdown = (event) => {
      if (event.button || input.disabled) return;
      event.preventDefault();
      const initial = input.value;
      const box = dial.getBoundingClientRect();
      dial.setPointerCapture(event.pointerId);
      const move = (e) => {
        const deg =
          (Math.atan2(
            e.clientY - box.y - box.height / 2,
            e.clientX - box.x - box.width / 2,
          ) *
            180) /
          Math.PI;
        input.value = String((Math.round(deg) + 360) % 360);
        input.dispatchEvent(new Event("input"));
      };
      move(event);
      dial.onpointermove = move;
      dial.onlostpointercapture = () => {
        dial.onpointermove = null;
        if (input.value !== initial) input.dispatchEvent(new Event("change"));
        else resetPreview();
      };
      dial.onpointercancel = () => {
        input.value = initial;
        draw();
      };
    };
    return dial;
  }
  function build(root, scope, targets) {
    const disabled = agentEditing || handingOff || readOnly;
    const host = element("div", "object-effects");
    host.dataset.objectEffects = scope;
    root.prepend(host);
    const makePreview = (key, value) => {
      if (disabled) return;
      if (!active)
        active = targets
          .map((t) => ({ ...t, node: $("canvas").querySelector(t.selector) }))
          .filter((t) => t.node);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        for (const { node, model } of active) {
          const base = model.effects?.[scope] || {};
          const effect =
            typeof value === "number"
              ? value
              : { ...(key === "fill" && value.color === undefined ? {} : defaults[key]), ...base[key], ...value };
          display(node, {
            ...model.effects,
            [scope]: { ...base, [key]: effect },
          });
        }
      });
    };
    const commit = async (patch) => {
      if (disabled || !host.isConnected || agentEditing || handingOff) return;
      const changes = targets.map(({ id, version }) => ({
        object: id,
        version,
        property: "effects",
        text: JSON.stringify({ [scope]: patch }),
      }));
      try {
        await change({ op: "set", changes });
      } finally {
        resetPreview();
      }
    };
    const resetButton = (name, patch) => {
      const button = element("button", "effect-reset", "重置");
      button.type = "button";
      button.setAttribute("aria-label", "重置" + name);
      button.dataset.hint = "重置" + name;
      button.disabled = disabled;
      button.onclick = action(() => commit(patch));
      return button;
    };
    for (const [key, [title, fields, presets]] of Object.entries(sections)) {
      if (scope === "shape" && (key === "fill" || key === "outline")) continue;
      if (targets[0].group && key === "format3d") continue;
      const entries = targets.map(({ model }) => model.effects?.[scope]?.[key]);
      const values = entries.map((value) =>
        value === undefined ? defaults[key] : value,
      );
      const details = element("details");
      details.dataset.effect = key;
      const name = scope + "." + key;
      details.open = expanded.has(name);
      details.ontoggle = () => {
        if (details.isConnected) {
          if (details.open) expanded.add(name);
          else expanded.delete(name);
        }
      };
      const summary = element("summary", null, title);
      const reset = resetButton(title, { [key]: null });
      reset.disabled ||= entries.every((v) => v === undefined);
      summary.append(reset);
      const body = element("div", "inspector-paint-controls");
      details.append(summary, body);
      host.append(details);
      const send = (value) => commit({ [key]: value });
      const gallery = element("div", "effect-gallery");
      for (const [caption, params] of presets) {
        const button = element("button");
        button.type = "button";
        button.disabled = disabled;
        button.dataset.hint = title + " · " + caption;
        button.setAttribute("aria-label", button.dataset.hint);
        const sample = element("span", null, scope === "text" ? "文" : "");
        button.append(sample);
        const value =
          typeof params === "number" ? params : { ...defaults[key], ...params };
        const img = { [key]: value };
        const text = scope === "text";
        if (!text) sample.className = "effect-sample";
        gallery.append(button);
        const previewSize = key === "softEdge" ? 80 : 24;
        paint(sample, img, { w: previewSize, h: previewSize }, 100, text);
        button.onpointerenter = () => makePreview(key, value);
        button.onpointerleave = button.onblur = resetPreview;
        button.onclick = action(() => send(value));
      }
      body.append(gallery);
      for (const [prop, caption, type, unit, min = 0] of fields) {
        const get = (value) => (key === "softEdge" ? value : value?.[prop]);
        const value = get(values[0]);
        const mixed =
          value == null ||
          values.some((v) => get(v) !== value) ||
          (entries.some((v) => v === undefined) &&
            entries.some((v) => v !== undefined));
        if (
          key === "shadow" &&
          prop === "skew" &&
          values.every((v) => v?.kind !== "perspective")
        )
          continue;
        if (
          key === "shadow" &&
          ["size", "rotate"].includes(prop) &&
          values.every((v) => v?.kind === "inner")
        )
          continue;
        const label = title + caption;
        const row = element("div", "inspector-paint-row");
        row.append(element("span", null, caption));
        const input = element(typeof type === "object" ? "select" : "input");
        input.disabled = disabled;
        input.dataset.param = prop;
        input.setAttribute("aria-label", label);
        if (mixed) input.dataset.hint = "混合值";
        const patch = (v) => (key === "softEdge" ? v : { [prop]: v });
        if (typeof type === "object") {
          for (const [id, text] of Object.entries(type))
            input.add(new Option(text, id));
          if (mixed || !Object.hasOwn(type, value))
            input.add(new Option(mixed ? "混合" : value, mixed ? "" : value));
          input.value = mixed ? "" : value;
          input.onchange = action(
            () => input.value && send(patch(input.value)),
          );
          row.append(input);
        } else if (type === "check") {
          input.type = "checkbox";
          input.indeterminate = mixed;
          input.checked = !!value;
          input.onchange = action(() => send(patch(input.checked)));
          row.append(input);
        } else if (type === "color") {
          input.type = "color";
          input.value = value && value !== "none" ? value : "#000000";
          const swatch = element("span", "inspector-swatch");
          if (mixed || value === "none")
            swatch.dataset.empty = mixed ? "混合" : "无";
          swatch.append(input, ribbonIcon("palette"));
          input.oninput = () => makePreview(key, patch(input.value));
          input.onchange = action(() => send(patch(input.value)));
          row.append(swatch);
        } else {
          row.classList.add("inspector-transparency");
          input.type = "number";
          input.min = min;
          input.max =
            unit === "磅"
              ? key === "softEdge" || key === "outline"
                ? 1584
                : 10000
              : key === "shadow" && prop === "size"
                ? 1000
                : type;
          input.step = "any";
          input.placeholder = mixed ? "混合" : "";
          input.value = mixed ? "" : Number(value.toFixed(3));
          const slider = element("input");
          slider.type = "range";
          slider.setAttribute("aria-label", label + "滑杆");
          slider.disabled = disabled;
          slider.min = min;
          slider.max = type;
          slider.step = "0.1";
          slider.value = value ?? 0;
          updateRangeProgress(slider);
          const number = element("span", "inspector-percent");
          number.append(input, element("span", null, unit));
          const valid = () => input.value !== "" && input.validity.valid;
          const sync = (source) => {
            if (source === slider) input.value = slider.value;
            else if (valid()) slider.value = input.value;
            updateRangeProgress(slider);
            if (valid()) makePreview(key, patch(input.valueAsNumber));
          };
          slider.oninput = () => sync(slider);
          input.oninput = () => sync(input);
          slider.onpointercancel = resetPreview;
          input.onchange = slider.onchange = action(() => {
            if (valid()) return send(patch(input.valueAsNumber));
            resetPreview();
            input.reportValidity();
          });
          row.append(
            prop === "angle" || prop === "lightAngle"
              ? angleDial(input)
              : slider,
            number,
          );
        }
        body.append(row);
      }
    }
    const all = resetButton(
      scope === "text" ? "全部文字效果" : "全部形状效果",
      null,
    );
    all.textContent = all.getAttribute("aria-label");
    host.append(all);
  }
  function refresh() {
    if (!desktopEditing || !state?.deck || !$("inspectorBody")) return;
    const scope = !$("inspectorText").hidden
      ? "text"
      : !$("inspectorEffects").hidden
        ? "shape"
        : null;
    const key = [
      page,
      scope,
      selected,
      selectedGroup,
      ...multi,
      agentEditing,
      handingOff,
      inspectorOpen,
    ].join("|");
    if (generation === state && key === activeKey) return;
    resetPreview();
    generation = state;
    activeKey = key;
    for (const root of [$("inspectorEffects"), $("inspectorText")])
      root.querySelector(".object-effects")?.remove();
    if (!scope || !inspectorOpen) return;
    const targets = selection(state.deck.slides[page], scope);
    if (targets.length)
      build(
        $(scope === "text" ? "inspectorText" : "inspectorEffects"),
        scope,
        targets,
      );
  }
  return { refresh, mount };
})();
