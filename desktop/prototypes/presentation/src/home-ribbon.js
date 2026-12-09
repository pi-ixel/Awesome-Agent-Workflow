    /* global $, action, agentEditing, canvasTextOffset, change, commit, commitNotes, desktopEditing, document, editorRoot,
      getComputedStyle, inputs, NodeFilter, objects, page, pendingEdits, pendingNotes, requestAnimationFrame,
      ResizeObserver, runInputs, runStyleValues, select, selected, selectedTextRuns, sheet, showPage, state,
      textRangeRequest, toggledTextStyle, window */
    const homeIcons = {
      undo: "M9 10H4l4-4M4 10h10a5 5 0 0 1 0 10h-3",
      redo: "M15 10h5l-4-4m4 4H10a5 5 0 0 0 0 10h3",
      paste: "M9 5H6v16h12V5h-3M9 3h6v5H9z",
      brush: "M4 4h13v6H4zM17 7h3v6h-8v8",
      erase: "m4 14 9-10 7 6-9 10H8zM9 9l7 6m-5 5h10",
      insert: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 7v10m-5-5h10",
      text: "M4 4h16v16H4zM2 4h4M2 20h4M18 4h4m-4 16h4M8 16l4-8 4 8m-6-3h4",
      shape: "M10 9h11v11H10zM9 16A7 7 0 1 1 16 9",
      font: "M2 18 7 6l5 12M4 14h6m10-3v7m0-4a3 3 0 1 0 0 .1",
      paragraph: "M3 5h18M3 9h12M3 13h18M3 17h12M3 21h18",
      draw: "M20 13v7H4V4h10m-6 11 2-5 8-8 4 4-8 8z",
      animation: "m14 2 3 6 6 1-4 5 1 7-6-3-6 3 1-7-4-5 6-1zM2 6h5M1 14h6",
      page: "M5 3h14v18H5zM8 7h8m-8 4h5m-5 5h8",
      print: "M7 8V3h10v5M7 17H3V8h18v9h-4m-10-4h10v8H7zm10-2h1",
      more: "M4 12h1m6 0h1m6 0h1",
      search: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-2 4 6 6",
      spacing: "M4 9l3-6 3 6m3-6 3 6 3-6M3 16h18m-15-3-3 3 3 3m12-6 3 3-3 3",
    };
    let homeTextRange;
    let homeBrush;

    function homeTextTarget() {
      const shape = state && objects(state.deck.slides[page]).find((item) => item.id === selected);
      if (!shape?.editable || !(shape.paragraphs || shape.plainFlow) || state.deck.warnings.length) return null;
      const paragraphs = shape.paragraphs ?? [shape.plainFlow];
      const range = homeTextRange?.id === shape.id && homeTextRange.version === shape.version ? homeTextRange : null;
      const text = paragraphs.map(({ runs }) => runs.map((run) => run.text).join("")).join("\n");
      const start = range?.start ?? 0, end = range?.end ?? text.length;
      return { shape, paragraphs, start, end, runs: selectedTextRuns(paragraphs, start, end) };
    }

    function refreshHomeRibbon() {
      if (!desktopEditing) return;
      const target = agentEditing ? null : homeTextTarget();
      const sample = target?.runs[0] ?? target?.paragraphs[0]?.runs[0];
      const style = sample ? runStyleValues(target.shape, sample) : null;
      for (const input of editorRoot.querySelectorAll("[data-home-style]")) {
        input.disabled = !style;
        const value = style?.[input.dataset.homeStyle];
        if (value !== undefined && input !== document.activeElement) input.value = value;
        else if (!style && input.type !== "color") input.value = "";
      }
      for (const button of editorRoot.querySelectorAll("[data-home-toggle],[data-home-size],[data-home-baseline],[data-home-paragraph],[data-home-marker],#homeClearFormat"))
        button.disabled = !style;
      for (const button of editorRoot.querySelectorAll("[data-home-toggle]")) {
        const property = button.dataset.homeToggle;
        const value = style?.[property];
        button.setAttribute("aria-pressed", String(property === "underline_style" ? !!value && value !== "none" :
          property === "strike" ? !!value && value !== "noStrike" : !!value));
      }
      $("homeFormatBrush").disabled = agentEditing || (!style && !homeBrush);
      $("homeFormatBrush").setAttribute("aria-pressed", String(!!homeBrush));
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由嵌入此脚本的编辑器调用。
    function installHomeRibbon() {
      const start = $("startTools");
      const row = start.parentElement;
      const fontFields = $("homeFontFields");
      const fontGroup = fontFields.parentElement;
      const menus = [...editorRoot.querySelectorAll(".toolbar-menu[popover]")].filter((menu) => menu.id.startsWith("home"));
      const showMenuFrom = (menu, trigger) => menu.showPopover({ source: trigger });
      for (const menu of menus) {
        menu.addEventListener("beforetoggle", (event) => {
          if (event.newState !== "open") return;
          const anchor = (event.source ?? start).getBoundingClientRect();
          menu.style.setProperty("--menu-top", Math.max(row.getBoundingClientRect().bottom, anchor.bottom) + 4 + "px");
          menu.style.setProperty("--menu-left", anchor.left + "px");
        });
      }
      $("undo").dataset.homeIcon = "undo";
      $("redo").dataset.homeIcon = "redo";
      $("undo").textContent = $("redo").textContent = "";
      for (const button of start.querySelectorAll("[data-home-icon]")) {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
          "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(key, value);
        const path = document.createElementNS(svg.namespaceURI, "path");
        path.setAttribute("d", homeIcons[button.dataset.homeIcon]);
        svg.append(path);
        button.prepend(svg);
      }
      const groups = [...start.querySelectorAll("[data-home-section]")];
      const widths = new Map(groups.map((group) => {
        const style = getComputedStyle(group);
        return [group.dataset.homeSection, [Number(style.getPropertyValue("--home-wide")), Number(style.getPropertyValue("--home-compact"))]];
      }));
      const overflow = $("homeOverflowItems");
      const overflowButtons = new Map(groups.map((group) => {
        const source = group.querySelector("button");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = source.textContent.trim();
        button.onclick = () => {
          const target = source.getAttribute("popovertarget");
          if (target) showMenuFrom($(target), button);
          else {
            $("homeMoreMenu").hidePopover();
            source.click();
          }
        };
        return [group.dataset.homeSection, button];
      }));
      const fontMenu = $("homeFontMenu");
      const active = new Map(groups.map((group) => [group.dataset.homeSection, "wide"]));
      const widthOf = (key, mode) => mode === "hidden" ? 0 : widths.get(key)[mode === "compact" ? 1 : 0];
      let width = 182 + [...active].reduce((sum, [key, mode]) => sum + widthOf(key, mode), 0);
      const breakpoints = [{ width, active: new Map(active) }];
      for (const [key, mode] of [
        ["font", "compact"], ["insert", "compact"], ["print", "hidden"], ["page", "hidden"],
        ["animation", "hidden"], ["draw", "hidden"], ["paragraph", "hidden"],
        ["font", "hidden"], ["insert", "hidden"],
      ]) {
        width += widthOf(key, mode) - widthOf(key, active.get(key));
        active.set(key, mode);
        breakpoints.push({ width, active: new Map(active) });
      }
      let current;
      function layoutHome(available) {
        if (!available) return;
        const next = breakpoints.find((band) => available >= band.width) ?? breakpoints.at(-1);
        if (current === next) return;
        current = next;
        for (const group of groups) {
          const mode = current.active.get(group.dataset.homeSection);
          group.hidden = mode === "hidden";
          group.toggleAttribute("data-compact", mode === "compact");
        }
        const fontHost = current.active.get("font") === "wide" ? fontGroup : fontMenu;
        if (fontFields.parentElement !== fontHost) {
          if (fontHost === fontGroup && fontMenu.matches(":popover-open")) fontMenu.hidePopover();
          fontHost.append(fontFields);
        }
        overflow.replaceChildren(...[...current.active]
          .filter(([, mode]) => mode === "hidden")
          .map(([section]) => overflowButtons.get(section)));
      }
      new ResizeObserver(([entry]) => layoutHome(entry.target.clientWidth)).observe(row);
      layoutHome(row.clientWidth);

      for (const button of editorRoot.querySelectorAll("[data-home-command]")) {
        button.onclick = () => {
          button.closest(".toolbar-menu")?.hidePopover();
          $(button.dataset.homeCommand).click();
        };
      }
      const shapeField = $("insertShape");
      for (const option of shapeField.options) {
        if (!option.value || option.disabled) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = option.textContent;
        button.onclick = () => {
          $("homeShapeMenu").hidePopover();
          shapeField.value = option.value;
          shapeField.dispatchEvent(new Event("change"));
        };
        $("homeShapeChoices").append(button);
      }

      document.addEventListener("selectionchange", () => {
        const selection = window.getSelection();
        const label = $("canvas").querySelector("[data-canvas-text-range]");
        const target = homeTextTarget();
        if (!label || !target || selection.isCollapsed ||
          !label.contains(selection.anchorNode) || !label.contains(selection.focusNode)) return;
        const range = selection.getRangeAt(0);
        homeTextRange = { id: target.shape.id, version: target.shape.version,
          start: canvasTextOffset(label, range.startContainer, range.startOffset),
          end: canvasTextOffset(label, range.endContainer, range.endOffset) };
        refreshHomeRibbon();
      });
      $("canvas").addEventListener("pointerdown", () => { homeTextRange = undefined; }, true);
      start.addEventListener("mousedown", (event) => {
        if (event.button === 0 && event.target.closest("button")) event.preventDefault();
      });
      const currentRun = ({ runs, paragraphs }) => runs[0] ?? paragraphs[0]?.runs[0];
      function restoreTextRange(id, start, end) {
        const shape = objects(state.deck.slides[page]).find((object) => object.id === id);
        const label = $("canvas").querySelector("[data-canvas-text-range]");
        if (!shape || !label || selected !== id) return;
        homeTextRange = { id, version: shape.version, start, end };
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let offset = 0, priorParagraph, hasStart = false;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.parentElement.closest(".paragraph-marker")) continue;
          const paragraph = node.parentElement.closest("[data-text-paragraph]");
          if (priorParagraph && paragraph !== priorParagraph) offset++;
          priorParagraph = paragraph;
          const next = offset + node.length;
          if (!hasStart && start <= next) {
            range.setStart(node, Math.max(0, start - offset));
            hasStart = true;
          }
          if (hasStart && end <= next) {
            range.setEnd(node, Math.max(0, end - offset));
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            break;
          }
          offset = next;
        }
        refreshHomeRibbon();
      }
      async function format(target, style) {
        if (!target) return;
        const { shape, start, end } = target;
        if (inputs.has(shape.id) || [...runInputs.values()].some((edit) => edit.object === shape.id))
          throw Error("请先应用尚未提交的文字");
        if (start < end) {
          const preserve = homeTextRange?.id === shape.id;
          await change({ op: "formatRange", ...textRangeRequest(shape, undefined, start, end), style });
          if (preserve) restoreTextRange(shape.id, start, end);
        } else {
          const run = currentRun(target);
          if (run?.editable) await change({ op: "setRun", object: shape.id, target: [0, 0], version: run.version, style });
        }
      }
      for (const input of editorRoot.querySelectorAll("[data-home-style]")) {
        input.onchange = action(async () => {
          if (!input.reportValidity() || !input.value) return;
          const key = input.dataset.homeStyle;
          const style = { [key === "highlight_color" ? "highlight" : key]:
            key === "kern" ? Math.round(input.valueAsNumber * 100) :
              input.type === "number" ? input.valueAsNumber : input.value };
          await format(homeTextTarget(), style);
        });
      }
      for (const button of editorRoot.querySelectorAll("[data-home-toggle],[data-home-size],[data-home-baseline]")) {
        button.onclick = action(async () => {
          const target = homeTextTarget();
          if (!target || !currentRun(target)) return;
          const style = runStyleValues(target.shape, currentRun(target));
          const toggle = button.dataset.homeToggle;
          await format(target, toggle === "strike" ? { strike: style.strike === "noStrike" ? "sngStrike" : "noStrike" } :
            toggle ? toggledTextStyle(target.shape, target.runs.length ? target.runs : [currentRun(target)], toggle) :
            button.dataset.homeSize ? { size: Math.min(4000, Math.max(1, style.size + Number(button.dataset.homeSize))) } :
            { baseline: style.baseline === Number(button.dataset.homeBaseline) ? 0 : Number(button.dataset.homeBaseline) });
        });
      }
      $("homeClearFormat").onclick = action(() => format(homeTextTarget(),
        { bold: false, italic: false, underline_style: "none", strike: "noStrike", baseline: 0,
          spacing: 0, highlight: "none", outline_color: "none" }));
      $("homeFormatBrush").onclick = () => {
        const target = homeTextTarget();
        const run = target && currentRun(target);
        if (homeBrush || !run) homeBrush = null;
        else {
          const { font, size, color, bold, italic, underline_style, strike, spacing, baseline, kern, highlight_on, highlight_color } = runStyleValues(target.shape, run);
          homeBrush = { font, size, color, bold, italic, underline_style, strike, spacing, baseline,
            kern: Math.round(kern * 100), highlight: highlight_on ? highlight_color : "none" };
        }
        refreshHomeRibbon();
      };
      $("canvas").addEventListener("click", (event) => {
        const id = event.target.closest("[data-object-id]")?.dataset.objectId;
        if (!homeBrush || !id) return;
        queueMicrotask(() => {
          const target = homeTextTarget();
          if (!homeBrush || target?.shape.id !== id) return;
          const style = homeBrush;
          homeBrush = null;
          refreshHomeRibbon();
          void action(() => format(target, style))();
        });
      }, true);
      const paragraph = () => {
        const target = homeTextTarget();
        if (!target) throw Error("请先选择文字对象");
        let offset = 0;
        const index = target.paragraphs.findIndex(({ runs }) => {
          offset += runs.reduce((length, run) => length + run.text.length, 1);
          return target.start < offset;
        });
        const at = Math.max(0, index);
        const data = target.paragraphs[at];
        return { data, request: { object: target.shape.id, paragraph: at,
          version: target.shape.paragraphs ? Math.max(0, ...data.runs.map((run) => run.version)) : target.shape.version } };
      };
      for (const button of editorRoot.querySelectorAll("[data-home-paragraph],[data-home-marker]")) {
        button.onclick = action(async () => {
          const menu = button.closest(".toolbar-menu");
          const { request } = paragraph();
          await change(button.dataset.homeParagraph
            ? { op: "setParagraphAlign", ...request, align: button.dataset.homeParagraph }
            : { op: "setMarkerChoice", ...request, choice: button.dataset.homeMarker });
          menu.hidePopover();
        });
      }
      $("homeParagraphSpacingMenu").addEventListener("toggle", (event) => {
        if (event.newState !== "open" || !homeTextTarget()) return;
        const layout = paragraph().data.layout;
        const fields = $("homeParagraphSpacing").elements;
        fields.line.value = (layout?.relative_spacing?.[0] ?? 1.2) / 1.2;
        fields.before.value = (layout?.space_before ?? 0) * 0.75;
        fields.after.value = (layout?.space_after ?? 0) * 0.75;
      });
      $("homeParagraphSpacing").onsubmit = (event) => {
        event.preventDefault();
        void action(async () => {
          const fields = event.target.elements;
          await change({ op: "setParagraphSpacing", ...paragraph().request,
            spacing: `${fields.line.valueAsNumber * 100}%,${fields.before.valueAsNumber}pt,${fields.after.valueAsNumber}pt` });
          $("homeParagraphSpacingMenu").hidePopover();
        })();
      };
      for (const button of editorRoot.querySelectorAll("[data-home-close]"))
        button.onclick = () => button.closest("dialog").close();
      installHomeDocumentCommands();
    }

    function installHomeDocumentCommands() {
      const find = $("homeFindDialog");
      const query = $("homeQuery");
      const results = $("homeFindResults");
      function search() {
        const term = query.value.trim().toLocaleLowerCase();
        const matches = term ? state.deck.slides.flatMap((slide, index) =>
          objects(slide).filter((shape) => shape.text?.toLocaleLowerCase().includes(term))
            .map((shape) => ({ index, id: shape.id, text: shape.text }))) : [];
        $("homeFindCount").textContent = term ? `找到 ${matches.length} 个对象` : "";
        results.replaceChildren(...matches.slice(0, 200).map(({ index, id, text }) => {
          const button = document.createElement("button");
          button.textContent = `第 ${index + 1} 页 · ${text.slice(0, 120)}`;
          button.onclick = () => {
            find.close();
            showPage(index);
            const shape = objects(state.deck.slides[page]).find((object) => object.id === id);
            if (shape) select(shape);
          };
          return button;
        }));
      }
      query.oninput = () => search();
      query.onkeydown = (event) => { if (event.key === "Enter") results.firstElementChild?.click(); };
      $("homeFind").onclick = () => { if (state) { search(); find.showModal(); } };
      document.addEventListener("keydown", (event) => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "f" ||
            !state || editorRoot.querySelector("dialog[open]")) return;
        event.preventDefault();
        $("homeFind").click();
      });
      const print = $("homePrintDialog");
      $("homePrint").onclick = () => {
        if (!state) return;
        $("homePrintScope").value = "all";
        print.showModal();
      };
      $("homePrintForm").onsubmit = (event) => {
        event.preventDefault();
        void action(async () => {
          const slides = $("homePrintScope").value === "current" ? [state.deck.slides[page]] :
            state.deck.slides.filter((slide) => !slide.hidden_in_show);
          if (!slides.length) throw Error("没有可打印的幻灯片");
          print.close();
          const output = document.createElement("div");
          output.className = "home-print-pages";
          output.style.setProperty("--home-print-ratio", state.deck.width / state.deck.height);
          output.append(...slides.map((slide) => sheet(slide, false, true)));
          document.body.append(output);
          window.addEventListener("afterprint", () => output.remove(), { once: true });
          await document.fonts.ready;
          await Promise.allSettled([...output.querySelectorAll("img")].map((image) => image.decode()));
          await new Promise(requestAnimationFrame);
          window.print();
        })();
      };
      const cm = 96 / 2.54;
      const pageDialog = $("homePageDialog");
      const width = $("homePageWidth"), height = $("homePageHeight"), preset = $("homePagePreset");
      function matchPreset() {
        const ratio = width.valueAsNumber / height.valueAsNumber;
        preset.value = Math.abs(ratio - 16 / 9) < 0.005 ? "wide" : Math.abs(ratio - 4 / 3) < 0.005 ? "standard" : "custom";
      }
      $("homePageSetup").onclick = () => {
        if (!state) return;
        width.value = Number((state.deck.width / cm).toFixed(4));
        height.value = Number((state.deck.height / cm).toFixed(4));
        $("homePageFit").value = "fit";
        matchPreset();
        pageDialog.showModal();
      };
      width.oninput = height.oninput = matchPreset;
      preset.onchange = () => {
        if (preset.value === "custom") return;
        [width.value, height.value] = preset.value === "wide" ? [33.8667, 19.05] : [25.4, 19.05];
      };
      $("homePageForm").onsubmit = (event) => {
        event.preventDefault();
        void action(async () => {
          await commitNotes(pendingNotes());
          await commit(pendingEdits());
          await change({ op: "resizeDeck", version: state.rev, width: width.valueAsNumber * cm,
            height: height.valueAsNumber * cm, scale: $("homePageFit").value === "fit" });
          pageDialog.close();
        })();
      };
    }
