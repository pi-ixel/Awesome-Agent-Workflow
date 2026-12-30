    /* global canvasTextField, selectionAnnotationTarget, selectionTools, objectEffects, tableFocus, cellTable, tableSelectionName, tableRangeText, clearTableContents, beginFreeform, inlineRange, replaceInlineText, selectInlineText, showFormatInspector, $, action, agentEditing, canvasTextOffset, change, commit, commitNotes, desktopEditing, document, editorRoot,
      getComputedStyle, inputs, NodeFilter, objects, page, pendingEdits, pendingNotes, requestAnimationFrame,
      MutationObserver, ResizeObserver, runInputs, selectedGroup, runStyleValues, select, selected, selectedTextRuns, sheet, showPage, state,
      textRangeRequest, toggledTextStyle, window, openInsertFile, placeTable, insertTextBox, setInspectorOpen, shapeLayout, shapeOutline, shapeGalleryPresets, connectorCorners, routePath, cmd,
      desktopOrigin, readOnly, multi, selectedGroup, clearSelection, paintCanvas, showPage, requestDesktop, parent, innerWidth, CSS, KeyboardEvent,
      eastAsianScript, complexScript, renderRunText, formatListNumber, paragraphMarkerOptions, shapeTextBody, editableTextAnchor, Option */
    /* global tableBody, tableCommon, handingOff, Highlight, renderSpeakerNotes */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由同一编辑器脚本中的表格工具调用。
    let hostTableTypography, installTableColors;
    const homeIcons = {
      tableFold: "m5 9 7 7 7-7",
      frameSize: "M4 3h16v13H4zM4 21h16M4 19v3m16-3v3",
      cellFill: "m4 12 8-8 8 8-8 8zM6 2l6 7m8 6c2 2 3 5 0 5s-2-3 0-5",
      penLine: "M3 19l1-5L16 2l5 5L9 19H3zm10-14 5 5",
      cellMargins: "M3 4h18v16H3zM7 4v16m10 0V4M7 8h10M7 16h10",
      cellDirection: "M3 16 8 3l5 13M5 12h6m7-9v18m-3-4 3 4 3-4",
      objectAlign: "M3 3v18M6 5h15v5H6zM6 14h10v5H6z",
      layerUp: "M4 15h16v5H4zM7 12h10M12 2v7M9 5l3-3 3 3",
      layerDown: "M4 4h16v5H4zM7 12h10M12 15v7m-3-3 3 3 3-3",
      evenRows: "M7 3h14v18H7zM7 9h14M7 15h14M3 3v18m-2-3 2 3 2-3M1 6l2-3 2 3",
      evenCols: "M3 7h18v14H3zM9 7v14m6 0V7M3 3h18M6 1 3 3l3 2M18 1l3 2-3 2",
      deleteRow:"M3 4h18v16H3zM3 9h18M3 15h18M10 10l4 4m0-4-4 4",
      deleteColumn:"M3 4h18v16H3zM8 4v16M16 4v16M10 10l4 4m0-4-4 4",
      clear:"M3 14 14 3l7 7L10 21H8zM8 9l7 7M10 21h12",
      deleteTable:"M3 4h18v16H3zM3 9h18M9 4v16M13 12l5 5m0-5-5 5",
      insertRow:"M3 3h18v9H3zM9 3v9m6-9v9M12 15v7m-4-3h8",
      insertColumn:"M3 3h10v18H3zM3 9h10M3 15h10m3-3h6m-3-3v6",
      mergeCells:"M3 3h18v18H3zM3 9h18M3 15h18M12 3v6m0 6v6",
      splitCells:"M3 3h18v18H3zM3 9h18M3 15h18M9 9v6m6-6v6",
      tableSize:"M3 3h18v18H3zM6 18 18 6M10 6h8v8M6 11v7h7",
      undo: "M9 10H4l4-4M4 10h10a5 5 0 0 1 0 10h-3",
      redo: "M15 10h5l-4-4m4 4H10a5 5 0 0 0 0 10h3",
      paste: "M9 5H6v16h12V5h-3M9 3h6v5H9z",
      brush: "M4 4h13v6H4zM17 7h3v6h-8v8",
      erase: "m4 14 9-10 7 6-9 10H8zM9 9l7 6m-5 5h10",
      insert: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 7v10m-5-5h10",
      text: "M4 4h16v16H4zM2 4h4M2 20h4M18 4h4m-4 16h4M8 16l4-8 4 8m-6-3h4",
      shape: "M10 9h11v11H10zM9 16A7 7 0 1 1 16 9",
      font: "M2 18 7 6l5 12M4 14h6m10-3v7m0-4a3 3 0 1 0 0 .1",
      fontGrow: "M2 20 8 5l6 15M4 15h8M16 7h6m-3-3v6",
      fontShrink: "M2 20 8 5l6 15M4 15h8M16 7h6",
      bold: "M7 4h6a4 4 0 0 1 0 8H7Zm0 8h7a4 4 0 0 1 0 8H7Z",
      italic: "M10 4h9M5 20h9m2-16-8 16",
      underline: "M6 4v8a6 6 0 0 0 12 0V4M5 22h14",
      strike: "M17 6a7 7 0 0 0-6-2c-5 0-6 5-2 7m6 2c5 2 3 7-2 7a8 8 0 0 1-7-3M3 12h18",
      paragraph: "M3 5h18M3 9h12M3 13h18M3 17h12M3 21h18",
      draw: "M20 13v7H4V4h10m-6 11 2-5 8-8 4 4-8 8z",
      animation: "m14 2 3 6 6 1-4 5 1 7-6-3-6 3 1-7-4-5 6-1zM2 6h5M1 14h6",
      page: "M5 3h14v18H5zM8 7h8m-8 4h5m-5 5h8",
      thumbnails: "M4 4h16v16H4zM9 4v16m3-12h5m-5 4h5m-5 4h5",
      panes: "M3 4h18v16H3zM3 8h18m-6 0v12",
      notes: "M5 10h14M3 14h18M6 18h12m-9-12 3-3 3 3",
      play: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM10 8l6 4-6 4z",
      fitView: "M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5m4-9h10v10H7z",
      gradientLinear: "M3 3h18v18H3zM7 8h10m-8 4h6m-4 4h2",
      gradientCircle: "M3 3h18v18H3zM17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Zm-5 0h.01",
      gradientRectangle: "M3 3h18v18H3zM7 7h10v10H7zm4 4h2v2h-2z",
      gradientShape: "M3 3h18v18H3zM12 6l6 6-6 6-6-6z",
      print: "M7 8V3h10v5M7 17H3V8h18v9h-4m-10-4h10v8H7zm10-2h1",
      more: "M4 12h1m6 0h1m6 0h1",
      search: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-2 4 6 6",
      findPrevious: "m5 15 7-7 7 7",
      findNext: "m5 9 7 7 7-7",
      findClose: "m6 6 12 12M18 6 6 18",
      picture: "M3 4h18v16H3zM3 17l6-6 4 5 3-3 5 5M16 8h.1",
      audio: "M10 18V5l10-2v13M10 18a3 2 0 1 1-6 0 3 2 0 0 1 6 0m10-2a3 2 0 1 1-6 0 3 2 0 0 1 6 0",
      video: "M3 4h18v16H3zM10 8l6 4-6 4z",
      table: "M3 4h18v16H3zM3 9h18M3 14h18M10 4v16",
      chart: "M3 3v17h18M7 16v-5m5 5V7m5 9v-7",
      link: "M10 13l4-4m-7 7-1 1a3 3 0 0 1-4-4l5-5a3 3 0 0 1 4 0m2 8a3 3 0 0 0 4 0l5-5a3 3 0 0 0-4-4l-1 1",
      properties: "M4 4h16v16H4zM4 9h16m-7 0v11",
      spacing: "M4 9l3-6 3 6m3-6 3 6 3-6M3 16h18m-15-3-3 3 3 3m12-6 3 3-3 3",
      highlight: "m5 13 7-10 7 5-7 10H8l-4-3 1-2Zm2 2 4 3-3 3H4l3-6Z",
      ink: "M5 18 12 3l7 15M8 12h8",
      palette: "M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.4-3.4 1.5 1.5 0 0 1 1.1-2.6H18a3 3 0 0 0 3-3 9 9 0 0 0-9-9ZM7.4 12h.2M9 7.6h.2m4.8-1h.2m3 3.4h.2",
      superscript: "M4 9l8 10m0-10L4 19m11-14c0-3 5-3 5 0 0 2-5 4-5 6h5",
      subscript: "M4 6l8 10m0-10L4 16m11 0c0-3 5-3 5 0 0 2-5 4-5 6h5",
      columns: "M3 5h7m4 0h7M3 10h7m4 0h7M3 15h7m4 0h7M3 20h7m4 0h7",
      alignLeft: "M3 5h18M3 10h11M3 15h18M3 20h11",
      alignCenter: "M3 5h18M6.5 10h11M3 15h18M6.5 20h11",
      alignRight: "M3 5h18M10 10h11M3 15h18M10 20h11",
      alignJustify: "M3 5h18M3 10h18M3 15h18M3 20h18",
      alignDistribute: "M3 4v17m18-17v17M6 7h12M6 12h12M6 17h12",
      verticalAnchor: "M5 5h14m-7 4v12m-4-8 4-4 4 4",
    };
    let homeTextRange;
    let homeParagraphCaret;
    let homeBrush;
    const homePaint = { highlight: "#FFFF00", color: "#FF0000" };
    const ribbonSelectCommands = {
      insertShape: ["homeShapeMenu", "形状"],
      insertChart: ["homeChartMenu", "图表"],
      insertPlaceholder: ["insertPlaceholderMenu", "占位符"],
    };
    const ribbonInsertMenus = {
      ...ribbonSelectCommands,
      insertTable: ["insertTableMenu", "表格"],
      insertTextBox: ["insertTextBoxMenu", "文本框"],
      insertFooter: ["insertFooterMenu", "页脚"],
    };
    const ribbonSelectTriggers = new Map();

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器调用。
    function installPresentationOverlays() {
      const hint = $("standaloneHint");
      let hintTarget, hintTimer, menuId, commands, returnFocus;
      const send = (kind, data = {}) => parent.postMessage({ kind: "aaw:presentation:" + kind, ...data }, desktopOrigin);
      function hideHint(menu = false) {
        clearTimeout(hintTimer);
        if (desktopOrigin !== null && (hintTarget || menu)) send("overlay-close", { menu });
        hintTarget = null;
        hint.hidden = true;
      }
      function closeOverlays() {
        hideHint(!!commands);
        commands = null;
      }
      function showHint(target, delay) {
        if (target === hintTarget) return;
        hideHint();
        const text = target?.dataset.hint?.trim();
        if (!text) return;
        hintTarget = target;
        hintTimer = setTimeout(() => {
          if (!target.isConnected || target.dataset.hint?.trim() !== text) return;
          const bounds = target.getBoundingClientRect();
          const x = bounds.left + bounds.width / 2;
          if (desktopOrigin !== null) send("hint", { text, x, y: bounds.top, bottom: bounds.bottom });
          else {
            hint.textContent = text;
            hint.hidden = false;
            hint.style.left = Math.max(8, Math.min(x - hint.offsetWidth / 2, innerWidth - hint.offsetWidth - 8)) + "px";
            hint.style.top = (bounds.top > hint.offsetHeight + 14 ? bounds.top - hint.offsetHeight - 6 : bounds.bottom + 6) + "px";
          }
        }, delay);
      }
      const hintOf = (target) => target?.closest?.("[data-hint]");
      editorRoot.addEventListener("pointerover", (event) => {
        if (event.pointerType !== "touch") showHint(hintOf(event.target), 250);
      });
      editorRoot.addEventListener("pointerout", (event) => {
        if (hintOf(event.target) !== hintOf(event.relatedTarget)) hideHint();
      });
      editorRoot.addEventListener("focusin", (event) => showHint(hintOf(event.target), 0));
      editorRoot.addEventListener("focusout", () => hideHint());
      editorRoot.addEventListener("pointerdown", closeOverlays, true);
      window.addEventListener("scroll", closeOverlays, true);
      window.addEventListener("resize", closeOverlays);
      window.addEventListener("message", (event) => {
        const data = event.data;
        if (event.source !== parent || event.origin !== desktopOrigin || !data || data.id !== menuId) return;
        if (data.kind === "aaw:presentation:clipboard-error")
          $("notice").textContent = "无法复制文字到剪贴板";
        if (data.kind === "aaw:presentation:context-action") {
          const activate = commands?.get(data.command);
          commands = null;
          returnFocus?.();
          activate?.();
        }
      });
      if (desktopOrigin === null) return;

      editorRoot.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        if (!state || !state.deck.slides[page] || event.target.closest("dialog[open]")) return;
        hideHint(true);
        const canvas = $("canvas");
        const thumbnail = event.target.closest("#pages .thumb");
        const target = event.target.closest("[data-object-id]");
        const field = event.target.closest("input:not([type=password]), textarea, [data-inline-text]");
        const inline = field?.hasAttribute("data-inline-text");
        const editingText = inline || (field && Number.isInteger(field.selectionStart));
        const onCanvas = canvas.contains(event.target);
        if (!thumbnail && !onCanvas && !editingText) return;
        const editorLocked = readOnly || agentEditing;
        const registered = new Map();
        const id = crypto.randomUUID();
        const separator = { type: "separator" };
        const item = (name, label, activate, options) => {
          registered.set(name, activate);
          return { id: name, label, ...options };
        };
        const button = (name, label, options) => item(name, label, () => $(name)?.click(),
          { disabled: editorLocked || !$(name) || $(name).disabled, ...options });
        let label, entries, restore;
        if (editingText) {
          label = "文字编辑菜单";
          const value = inline ? field.textContent : field.value;
          const { start, end } = inline ? inlineRange(field) : { start: field.selectionStart, end: field.selectionEnd };
          const text = value.slice(start, end);
          const disabled = editorLocked || field.readOnly || field.disabled;
          const currentField = () => {
            if (field.isConnected && (!inline || field.isContentEditable)) return field;
            const object = target && canvas.querySelector(`[data-object-id="${CSS.escape(target.dataset.objectId)}"]`);
            object?.dispatchEvent(new KeyboardEvent("keydown", { key: "F2" }));
            return object?.querySelector("[data-inline-text]");
          };
          const replace = (next) => {
            const input = currentField();
            if (!input || (inline ? input.textContent : input.value) !== value || input.readOnly || input.disabled || agentEditing) return;
            input.focus({ preventScroll: true });
            if (inline) return replaceInlineText(input, start, end, next);
            input.setRangeText(next, start, end, "end");
            input.dispatchEvent(new Event("input", { bubbles: true }));
          };
          restore = () => field.isConnected && field.focus({ preventScroll: true });
          entries = [
            item("cutText", "剪切", () => replace(""), { disabled: disabled || !text, clipboardText: text, shortcut: "Ctrl+X" }),
            { id: "copyText", label: "复制", disabled: !text, clipboardText: text, shortcut: "Ctrl+C" },
            item("pasteText", "粘贴", action(async () => {
              const data = await requestDesktop("clipboard", {}, "无法读取剪贴板");
              if (typeof data.text === "string" && data.text) replace(data.text);
            }), { disabled, shortcut: "Ctrl+V" }),
            separator,
            item("selectAllText", "全选", () => {
              const input = currentField();
              input?.focus({ preventScroll: true });
              if (inline && input) selectInlineText(input, 0, input.textContent.length);
              else input?.select();
            }, { shortcut: "Ctrl+A" }),
          ];
        } else if (event.target.closest("[data-table-frame]") && tableFocus) {
          label="表格菜单";
          entries=Array.from(tableFocus.commands.values(), ({key,label,run,disabled}) =>
            item(key,label,run,{disabled,danger:key.startsWith("delete")}));
        } else if (thumbnail) {
          showPage(Number(thumbnail.dataset.page));
          label = "幻灯片菜单";
          entries = [button("addSlide", "新增幻灯片"), button("copySlide", "复制幻灯片"),
            button("renameSlide", "重命名"), button("toggleSlideVisibility",
              state.deck.slides[page].hidden_in_show ? "取消放映隐藏" : "放映时隐藏"), separator,
            button("startSlideshow", "从此页放映", { disabled: !$("startSlideshow") || $("startSlideshow").disabled }),
            button("removeSlide", "删除幻灯片", { danger: true })];
        } else if (target || (selectedGroup !== null && event.target.closest(".group-selection"))) {
          const shape = objects(state.deck.slides[page]).find(({ id: object }) => object === target?.dataset.objectId);
          const group = selectedGroup !== null && (!target || target.closest(`[data-group="${CSS.escape(String(selectedGroup))}"]`));
          const many = shape && multi.has(shape.id) && multi.size > 1;
          if (shape && !group && !many && selected !== shape.id) select(shape);
          const object = !group && !many ? shape : null;
          label = group ? "组合菜单" : many ? "多选对象菜单" : object?.cell ? "表格菜单" :
            object?.chart ? "图表菜单" : object?.media ? "媒体菜单" : object?.picture ? "图片菜单" :
            object?.endpoints ? "连线菜单" : object?.textboxBody ? "文本框菜单" : "形状菜单";
          const arrange = $("arrangeObjects");
          const arrangeItem = (option, text = option.textContent) => item(option.value, text, () => {
            if (arrange.disabled || option.disabled) return;
            setRibbonChoice(arrange, option.value);
          }, { disabled: editorLocked || option.disabled });
          const align = [...arrange.options].filter((option) =>
            option.value && !option.disabled && option.parentElement.id !== "stackCommands" &&
            option.parentElement.id !== "groupTransformCommands");
          const stack = [...$("stackCommands").children];
          entries = [];
          if (shape?.cell && tableFocus?.table.id === cellTable(shape)?.id && many) {
            const context=tableFocus;
            label=tableSelectionName(context)+"菜单";
            entries.push({id:"copyTable",label:"复制"+tableSelectionName(context),clipboardText:tableRangeText(context),shortcut:"Ctrl+C"});
            if (!editorLocked) {
              entries.push(item("clearCells","清除内容",()=>clearTableContents(context),{shortcut:"Delete"}));
              for (const {key,label,run,disabled} of context.commands.values())
                entries.push(item(key,label,run,{disabled,danger:key.startsWith("delete")}));
            }
          }
          if (object?.cell && !many && !editorLocked && tableFocus)
            entries.push(item("deleteTable","删除表格",tableFocus.commands.get("deleteTable").run,{danger:true}));
          if (object?.text) entries.push({ id: "copyText", label: "复制文字", clipboardText: object.text });
          if (!editorLocked && !object?.cell && stack.some((option) => !option.disabled)) {
            if (entries.length) entries.push(separator);
            for (const value of ["forward", "front", "backward", "back"])
              entries.push(arrangeItem(stack.find((option) => option.value === value)));
          }
          if (!editorLocked && align.length) entries.push({
            id: "align", label: "对齐", children: align.map((option) => arrangeItem(option)),
          });
          if (many && !$("groupObjects").disabled) entries.push(button("groupObjects", "组合"));
          if (group && !$("ungroupObjects").disabled) entries.push(button("ungroupObjects", "取消组合"));
          if (entries.length) entries.push(separator);
          if (object?.editable && !editorLocked) {
            if (!object.picture && !object.media && !object.chart && (!object.geometry || object.geometry.hasText)) {
              entries.push(item("editText", object.cell ? "编辑单元格" : "编辑文字", () =>
                canvas.querySelector(`[data-object-id="${CSS.escape(object.id)}"]`)
                  ?.dispatchEvent(new KeyboardEvent("keydown", { key: "F2" })), { shortcut: "F2" }));
            }
            if (!object.cell) entries.push(button("editAnimations", "编辑动画"));
            if (object.cell && tableFocus) entries.push({
              id:"tableStructure",label:"行与列",
              children:[...tableFocus.commands.values()].filter(c=>c.key!=="deleteTable")
                .map(({key,label,run,disabled})=>item(key,label,run,{disabled,danger:key.startsWith("delete")})),
            });
            if ($("insertSlideLink") && !$("insertSlideLink").disabled && !object.cell)
              entries.push(button("insertSlideLink", "插入链接"));
          }
          entries.push(item("properties", object?.cell ? "表格设置" : object?.picture ? "图片设置" :
            object?.chart ? "图表设置" : object?.media ? "媒体设置" : "设置格式", () => showFormatInspector()));
        } else {
          clearSelection();
          paintCanvas();
          label = "画布菜单";
          entries = [button("pasteText", "粘贴文字", { shortcut: "Ctrl+V" }), separator,
            button("addSlide", "新增幻灯片"), button("editPageBackground", "设置背景"),
            button("startSlideshow", "从当前页放映", { disabled: !$("startSlideshow") || $("startSlideshow").disabled })];
        }
        // 选择后重绘可能替换节点，菜单关闭时按对象标识恢复焦点。
        returnFocus = restore ?? (() => {
          const object = target?.dataset.objectId;
          const focus = thumbnail ? $("pages").children[page] :
            object ? canvas.querySelector(`[data-object-id="${CSS.escape(object)}"]`) : canvas;
          focus?.focus({ preventScroll: true });
        });
        const bounds = (editingText ? field : target ?? thumbnail ?? canvas).getBoundingClientRect();
        const fromKeyboard = event.clientX === 0 && event.clientY === 0;
        menuId = id;
        commands = registered;
        send("context-menu", { id, label, entries,
          x: fromKeyboard ? bounds.left + 8 : event.clientX,
          y: fromKeyboard ? bounds.top + 8 : event.clientY,
        });
      });
    }

    function closeRibbonMenus() {
      for (const menu of [...editorRoot.querySelectorAll(".toolbar-menu:popover-open")].reverse())
        menu.hidePopover();
    }

    function setRibbonChoice(field, value) {
      field.value = value;
      field.dispatchEvent(new Event("change"));
    }

    function ribbonChoice(label, callback) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ribbon-menu-item";
      button.textContent = label;
      if (callback) button.onclick = () => {
        closeRibbonMenus();
        callback();
      };
      return button;
    }

    // 共享同一套菜单定位，保留 Popover API 的外部点击与 Escape 行为。
    function installRibbonPopover(menu, fallback) {
      let trigger;
      menu.addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        trigger = event.source ?? fallback;
        const anchor = trigger.getBoundingClientRect();
        if (trigger.closest(".toolbar-menu:not(.home-font-menu)")) {
          menu.classList.add("ribbon-submenu");
          menu.style.setProperty("--menu-top", Math.max(8, anchor.top - 6) + "px");
          menu.style.setProperty("--menu-bottom", "auto");
          menu.style.setProperty("--menu-left", anchor.right + 4 + "px");
          menu.style.setProperty("--menu-height", "calc(100dvh - 16px)");
          return;
        }
        menu.classList.remove("ribbon-submenu");
        const below = window.innerHeight - anchor.bottom - 12;
        const above = anchor.top - 12;
        const flip = below < 200 && above > below;
        menu.style.setProperty("--menu-top", flip ? "auto" : anchor.bottom + 4 + "px");
        menu.style.setProperty("--menu-bottom", flip ? window.innerHeight - anchor.top + 4 + "px" : "auto");
        menu.style.setProperty("--menu-left", anchor.left + "px");
        menu.style.setProperty("--menu-height", Math.max(40, flip ? above : below) + "px");
      });
      menu.addEventListener("toggle", (event) => {
        if (event.newState !== "open" || !trigger?.closest(".toolbar-menu")) return;
        const anchor = trigger.getBoundingClientRect();
        const bounds = menu.getBoundingClientRect();
        const leftEdge = window.innerWidth - editorRoot.getBoundingClientRect().width;
        const left = anchor.right + bounds.width + 4 <= window.innerWidth ? anchor.right + 4 :
          anchor.left - bounds.width - 4 >= leftEdge ? anchor.left - bounds.width - 4 : anchor.right + 4;
        menu.style.setProperty("--menu-left", left + "px");
        menu.style.setProperty("--menu-top", Math.max(8, Math.min(anchor.top - 6, window.innerHeight - bounds.height - 8)) + "px");
      });
      let hover;
      menu.addEventListener("pointerover", (event) => {
        clearTimeout(hover);
        const button = event.target.closest("button[popovertarget]:enabled");
        if (!button || event.pointerType !== "mouse" || button.contains(event.relatedTarget)) return;
        hover = setTimeout(() => {
          const child = $(button.getAttribute("popovertarget"));
          if (menu.matches(":popover-open") && button.matches(":hover") &&
              child?.classList.contains("toolbar-menu") && !child.matches(":popover-open"))
            child.showPopover({ source: button });
        }, 180);
      });
      menu.addEventListener("keydown", (event) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End", "ArrowRight", "ArrowLeft"].includes(event.key) ||
          !event.target.matches("button")) return;
        if (event.key === "ArrowLeft") {
          if (trigger?.closest(".toolbar-menu")) {
            event.preventDefault();
            menu.hidePopover();
            trigger.focus();
          }
          return;
        }
        if (event.key === "ArrowRight") {
          if (event.target.hasAttribute("popovertarget")) {
            event.preventDefault();
            event.target.click();
            $(event.target.getAttribute("popovertarget"))
              .querySelector("button:not(:disabled):not([hidden])")?.focus();
          }
          return;
        }
        if (event.target.closest(".toolbar-menu") !== menu) return;
        const items = [...menu.querySelectorAll("button:not(:disabled):not([hidden])")]
          .filter((item) => item.getClientRects().length);
        if (!items.length) return;
        const index = items.indexOf(event.target);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
          (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        items[next].focus();
      });
    }

    let selectionFrame = 0;
    function scheduleSelectionTools() {
      if (!desktopEditing || selectionFrame) return;
      selectionFrame = requestAnimationFrame(() => {
        selectionFrame = 0;
        if (selectionTools.dragging) return;
        const canvas = $("canvas");
        const frame = canvas.querySelector("[data-table-frame]");
        const targets = frame && canvas.querySelector(".table-cell.selected") ?
          [canvas.querySelector("[data-table-selection]") ?? frame] :
          [...canvas.querySelectorAll("[data-region-selection], .shape.selected, .shape.selected + .transform-controls .grip")];
        const tools = $("selectionTools");
        const note = $("selectionNote");
        // 未选中对象时，滚动和分隔栏拖动无需刷新控件或同步读取画布布局。
        if (!targets.length && tools.hidden && !note.matches(":popover-open")) return;
        selectionTools.refresh();
        const clip = $("canvasWorkspace").getBoundingClientRect();
        const bounds = targets.map((target) => target.getBoundingClientRect()).filter((box) =>
          box.bottom >= clip.top && box.top <= clip.bottom && box.right >= clip.left && box.left <= clip.right);
        tools.hidden = !bounds.length;
        if (tools.hidden) {
          if (note.matches(":popover-open")) note.hidePopover();
          return;
        }
        // 水平随单元格选区移动，垂直放在整表之外，避免挡住相邻行。
        const tableBounds = frame?.getBoundingClientRect();
        const topEdge = tableBounds?.top ?? Math.min(...bounds.map((box) => box.top));
        const bottomEdge = tableBounds?.bottom ?? Math.max(...bounds.map((box) => box.bottom));
        const center = (Math.min(...bounds.map((box) => box.left)) + Math.max(...bounds.map((box) => box.right))) / 2;
        for (const surface of [tools, note]) {
          if (surface === note && !note.matches(":popover-open")) continue;
          const { width, height } = surface.getBoundingClientRect();
          const gap = frame ? 28 : 8;
          const top = topEdge - height - gap >= clip.top ? topEdge - height - gap :
            Math.max(clip.top, Math.min(bottomEdge + gap, clip.bottom - height));
          const left = Math.max(clip.left + 4, Math.min(center - width / 2, clip.right - width - 4));
          surface.style.setProperty("--selection-left", left + "px");
          surface.style.setProperty("--selection-top", top + "px");
        }
      });
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器调用。
    function installSelectionTools() {
      const note = $("selectionNote");
      const field = $("note");
      const trigger = $("selectionAnnotate");
      $("sidebarNoteTitle").hidden = true;
      note.prepend(field);
      $("selectionNoteActions").append($("append"));
      trigger.prepend(ribbonIcon("draw"));
      const properties = $("selectionProperties");
      properties.append(ribbonIcon("properties"));
      properties.onclick = () => {
        showFormatInspector();
        if (!document.activeElement.matches(canvasTextField)) $("inspector").focus();
      };
      let draftAnchor;
      const drafts = new Map();
      const anchorKey = selectionTools.anchor;
      note.addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        // 在焦点转移到批注框之前固定文本、对象和单元格范围。
        note.annotationTarget = selectionAnnotationTarget();
        draftAnchor = anchorKey();
        field.value = drafts.get(draftAnchor) ?? "";
        $("selectionNoteError").textContent = "";
        note.style.setProperty("--selection-left", $("selectionTools").style.getPropertyValue("--selection-left"));
        note.style.setProperty("--selection-top", $("selectionTools").style.getPropertyValue("--selection-top"));
        scheduleSelectionTools();
      });
      note.addEventListener("toggle", (event) => {
        if (event.newState === "open") field.focus({ preventScroll: true });
      });
      field.addEventListener("input", () => {
        if (field.value) drafts.set(draftAnchor, field.value);
        else drafts.delete(draftAnchor);
      });
      $("append").addEventListener("click", (event) => {
        if (draftAnchor === anchorKey()) return;
        event.stopImmediatePropagation();
        note.hidePopover();
      }, true);
      note.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          $("append").click();
        }
      });
      document.addEventListener("scroll", scheduleSelectionTools, true);
      new ResizeObserver(scheduleSelectionTools).observe($("canvasWorkspace"));
    }

    const paragraphMarks = {
      bullets: "M4 4h.01M4 12h.01M4 20h.01",
      numbers: "M3 3l2-1v4M3 10a2 1.5 0 1 1 4 0l-4 4h4M3 18h2a1.3 1 0 0 1 0 2H4h1a1.3 1 0 0 1 0 2H3",
      outdent: "M9 12H1.5L5 8.5M1.5 12L5 15.5",
      indent: "M1.5 12H9L5.5 8.5M9 12L5.5 15.5",
      lineSpace: "M5 2v20M1.5 5.5L5 2l3.5 3.5M1.5 18.5L5 22l3.5-3.5",
    };

    function ribbonIcon(name) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
        "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(key, value);
      const path = document.createElementNS(svg.namespaceURI, "path");
      if (paragraphMarks[name]) {
        svg.classList.add("paragraph-icon");
        const mark = path.cloneNode();
        mark.setAttribute("d", paragraphMarks[name]);
        mark.setAttribute("stroke-width", name === "bullets" ? "4" : name === "numbers" ? "1.5" : "2");
        mark.setAttribute("class", "paragraph-mark");
        svg.append(mark);
        path.setAttribute("d", "M12 4H22M12 12H22M12 20H22");
        path.setAttribute("stroke-width", "1.8");
      } else {
        path.setAttribute("d", homeIcons[name]);
      }
      svg.append(path);
      return svg;
    }

    function installSecondaryRibbon(id, sections, readyGroups) {
      const ribbon = $(id);
      const row = ribbon.parentElement;
      ribbon.classList.add("home-ribbon");
      const overflow = document.createElement("div");
      overflow.id = id + "More";
      overflow.className = "toolbar-menu secondary-overflow";
      overflow.popover = "auto";
      editorRoot.append(overflow);
      const more = document.createElement("button");
      more.type = "button";
      more.className = "home-tile";
      more.setAttribute("popovertarget", overflow.id);
      more.append(ribbonIcon("more"), "更多");
      installRibbonPopover(overflow, more);
      overflow.addEventListener("click", (event) => {
        const command = event.target.closest("button:not([popovertarget])");
        if (command && overflow.matches(":popover-open")) overflow.hidePopover();
      });
      const groups = readyGroups ?? sections.map((commands) => {
        const group = document.createElement("div");
        group.className = "home-group secondary-ribbon-group";
        for (const [command, icon] of commands) {
          const control = $(command);
          if (ribbonInsertMenus[command]) {
            const [menu, label] = ribbonInsertMenus[command];
            const tile = document.createElement("button");
            tile.type = "button";
            tile.className = "home-tile";
            tile.setAttribute("popovertarget", menu);
            tile.append(ribbonIcon(icon), label);
            ribbonSelectTriggers.set(command, tile);
            group.append(tile);
            if (control) {
              control.classList.add("ribbon-command-source");
              group.append(control);
            }
          } else {
            control.classList.add("home-tile");
            control.prepend(ribbonIcon(icon));
            group.append(control);
          }
        }
        ribbon.append(group);
        return group;
      });
      ribbon.append(more);
      let visibleGroups = groups.length;
      function layout() {
        if (!ribbon.hasAttribute("data-current-tool-group")) return;
        const available = row.clientWidth - 13;
        const sizes = groups.map((group) => {
          const width = group.getAttribute("data-ribbon-width");
          if (width !== null) return Number(width);
          const measured = group.getBoundingClientRect().width;
          group.setAttribute("data-ribbon-width", String(measured));
          return measured;
        });
        let width = sizes.reduce((sum, size) => sum + size, 0);
        // 先逐个收起样式缩略图，再复用其余页签的整组折叠。
        const index = groups.findIndex(group=>group.querySelector(".table-gallery-strip"));
        if (index !== -1) {
          const strip = groups[index].querySelector(".table-gallery-strip");
          const step = 74;
          const shrink = Math.min(2, Math.max(0, Math.ceil((width - available) / step)));
          strip.style.width = (5 - shrink) * step + "px";
          const buttons = Array.from(strip.children);
          const active = buttons.findIndex(button => button.getAttribute("aria-pressed") === "true");
          const first = Math.max(0, active - (5 - shrink) + 1);
          buttons.forEach((button, i) => { button.hidden = i < first || i >= first + 5 - shrink; });
          sizes[index] -= shrink * step;
          width -= shrink * step;
          overflow.style.setProperty("--menu-width","min(355px, var(--editor-viewport-width) - 16px)");
        }
        let count = groups.length;
        if (width > available) {
          while (count > 0 && width + 58 > available) width -= sizes[--count];
        }
        if (count !== visibleGroups) {
          visibleGroups = count;
          groups.slice(0, count).forEach((group) => ribbon.insertBefore(group, more));
          overflow.replaceChildren(...groups.slice(count));
        }
        more.hidden = count === groups.length;
        if (more.hidden && overflow.matches(":popover-open")) overflow.hidePopover();
      }
      more.hidden = true;
      const resize=new ResizeObserver(layout);
      const mutation=new MutationObserver(layout);
      resize.observe(row);
      mutation.observe(ribbon, { attributes: true, attributeFilter: ["data-current-tool-group"] });
      if(readyGroups) {
        layout();
        return ()=>{resize.disconnect();mutation.disconnect();overflow.remove();};
      }
    }

    function homeTextTarget() {
      const shape = state && objects(state.deck.slides[page]).find((item) => item.id === selected);
      if (!shape?.editable || !(shape.paragraphs || shape.plainFlow)) return null;
      const paragraphs = shape.paragraphs ?? [shape.plainFlow];
      const range = homeTextRange?.id === shape.id && homeTextRange.version === shape.version ? homeTextRange : null;
      const text = paragraphs.map(({ runs }) => runs.map((run) => run.text).join("")).join("\n");
      const start = range?.start ?? 0, end = range?.end ?? text.length;
      return { shape, paragraphs, start, end, runs: selectedTextRuns(paragraphs, start, end) };
    }

    function homeParagraphTarget() {
      const target = homeTextTarget();
      if (!target) return null;
      const { shape, paragraphs, start, end } = target;
      const range = homeTextRange?.id === shape.id && homeTextRange.version === shape.version;
      const caret = !range && homeParagraphCaret?.id === shape.id ? homeParagraphCaret : null;
      let offset = 0;
      const indexes = paragraphs.flatMap(({ runs }, index) => {
        const from = offset;
        const to = from + runs.reduce((length, run) => length + run.text.length, 0);
        offset = to + 1;
        const included = range ? start <= to && end > from :
          caret ? (caret.index ?? (caret.offset >= from && caret.offset <= to ? index : -1)) === index : true;
        return included ? [index] : [];
      });
      return { ...target, indexes, range };
    }

    function commonParagraphValue(target, read) {
      if (target?.shape.cell && tableFocus?.selection) {
        const all = tableFocus.items.flatMap(c=>c.paragraphs ?? [c.plainFlow]).filter(Boolean);
        if (all.length) return tableCommon(all,read);
      }
      const values = target?.indexes.map((index) => read(target.paragraphs[index])) ?? [];
      return values.every((value) => value === values[0]) ? values[0] : undefined;
    }

    function paragraphMarkerValue(paragraph) {
      const marker = paragraph.list_style?.marker;
      if (!marker) return "none";
      if (marker.kind === "character") return "char:" + marker.text;
      return marker.scheme;
    }

    const fontAliases = new Map();
    let recentFonts = [];
    async function recordFont(name) {
      const family = familyOf(name);
      if (!family) return;
      recentFonts = [family.name, ...recentFonts.filter((n) => n !== family.name)].slice(0, 10);
      await cmd({ op: "rememberFont", name: family.name });
    }
    const familyOf = (name) => fontAliases.get(name?.trim().toLowerCase());
    const fontLabel = (name) => familyOf(name)?.display ?? name ?? "";
    function runFontLabel(shape, run, text = run.text) {
      const latin = run.font ?? shape.font;
      const [ea, cs] = run.script_fonts ?? [];
      const names = new Set();
      if (eastAsianScript.test(text)) names.add(fontLabel(ea || latin));
      if (complexScript.test(text)) names.add(fontLabel(cs || latin));
      if (!names.size || [...text].some((c) => /[\p{L}\p{N}]/u.test(c) &&
          !eastAsianScript.test(c) && !complexScript.test(c))) names.add(fontLabel(latin));
      return names.size === 1 ? [...names][0] : "";
    }
    // 查找和文字颜色预览都使用文稿文字偏移，不计入项目符号。
    function renderedTextRange(line, from, to) {
      const range = document.createRange();
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let offset = 0;
      for (let node; (node = walker.nextNode());) {
        if (node.parentElement.closest(".paragraph-marker")) continue;
        const end = offset + node.length;
        if (offset <= from && from < end) range.setStart(node, from - offset);
        if (to <= end) {
          range.setEnd(node, to - offset);
          return range;
        }
        offset = end;
      }
    }
    function fontSegments(target) {
      let offset = 0;
      const result = [];
      target.paragraphs.forEach((paragraph, pi) => {
        paragraph.runs.forEach((run, ri) => {
          const start = Math.max(0, target.start - offset);
          const end = Math.min(run.text.length, target.end - offset);
          if (run.editable && start < end) result.push({ run, pi, ri, start, end });
          offset += run.text.length;
        });
        offset++;
      });
      return result;
    }
    function wholeCellText(target) {
      return target?.shape.cell && tableFocus && (tableFocus.selection ||
        homeTextRange?.id !== target.shape.id && !document.activeElement?.closest("[data-inline-text]"));
    }
    function tableRunStyles(target) {
      if (!target?.shape.cell || !tableFocus?.selection) return null;
      const values = tableFocus.items.flatMap(c=>(c.paragraphs ?? [c.plainFlow]).flatMap(p=>
        p?.runs.filter(run=>run.editable).map(run=>({ ...runStyleValues(c,run), font:runFontLabel(c,run) })) ?? []));
      return values.length ? values : null;
    }
    function selectionFont(target) {
      if (!target) return "";
      const styles = tableRunStyles(target);
      if (styles) return tableCommon(styles,s=>s.font) ?? "";
      const values = fontSegments(target).map(({ run, start, end }) =>
        runFontLabel(target.shape, run, run.text.slice(start, end)));
      return values.length ? (values.every((v) => v === values[0]) ? values[0] : "") :
        fontLabel(target.paragraphs[0]?.runs[0]?.font ?? target.shape.font);
    }
    function refreshHomeRibbon() {
      if (!desktopEditing) return;
      const target = agentEditing ? null : homeTextTarget();
      const sample = target?.runs[0] ?? target?.paragraphs[0]?.runs[0];
      const styles = tableRunStyles(target);
      const style = styles ? Object.fromEntries(Object.keys(styles[0]).map(key =>
        [key,tableCommon(styles,s=>s[key])])) : sample ? runStyleValues(target.shape, sample) : null;
      for (const input of editorRoot.querySelectorAll("[data-home-style]")) {
        input.disabled = !style;
        const value = input.dataset.homeStyle === "font" ? selectionFont(target) : style?.[input.dataset.homeStyle];
        if (value !== undefined && input !== document.activeElement) input.value = value;
        else if ((!style || styles && value === undefined) && input.type !== "color") input.value = "";
      }
      for (const button of editorRoot.querySelectorAll("[data-home-toggle],[data-home-size],[data-home-baseline],[data-home-paragraph],[data-home-marker],#homeClearFormat"))
        button.disabled = !style;
      for (const button of editorRoot.querySelectorAll(
        '[popovertarget="homeSpacingMenu"],[popovertarget="homeParagraphSpacingMenu"],[popovertarget="homeFontChoices"],[popovertarget="homeSizeChoices"],#homeHighlight,#homeColor',
      )) button.disabled = !style;
      const paragraph = agentEditing ? null : homeParagraphTarget();
      const alignment = commonParagraphValue(paragraph, (line) => line.align);
      const body = paragraph && shapeTextBody(paragraph.shape);
      for (const button of $("homeParagraphControls").querySelectorAll("button")) {
        const kind = button.dataset.paragraphMenu;
        button.disabled = !paragraph?.indexes.length ||
          (kind === "homeTextColumnsMenu" && (!body || !!paragraph.shape.cell)) ||
          (kind === "homeTextAnchorMenu" && !editableTextAnchor(paragraph.shape));
        if (button.dataset.paragraphAlign)
          button.setAttribute("aria-pressed", String(button.dataset.paragraphAlign === alignment));
      }
      $("homeHighlight").style.setProperty("--paint-preview",
        (style?.highlight_on && style.highlight_color) || homePaint.highlight);
      $("homeColor").style.setProperty("--paint-preview", style?.color || homePaint.color);
      for (const button of editorRoot.querySelectorAll("[data-home-command]"))
        button.disabled = agentEditing || $(button.dataset.homeCommand).disabled;
      for (const [field, [menu]] of Object.entries(ribbonInsertMenus)) {
        const source = $(field);
        const trigger = ribbonSelectTriggers.get(field);
        if (trigger && source) trigger.hidden = source.hidden;
        for (const button of editorRoot.querySelectorAll(`[popovertarget="${menu}"]`))
          button.disabled = agentEditing || !!source?.disabled;
      }
      for (const button of editorRoot.querySelectorAll("[data-insert-media]"))
        button.disabled = agentEditing || $("insertMedia").disabled;
      $("insertSlideLink").disabled = !$("showActionEditor").querySelector("form:not([hidden])") ||
        $("showActionEditor").hidden || agentEditing;
      $("insertSlideLinkTab").disabled = $("insertSlideLink").disabled;
      $("insertSlideFooter").disabled = !Array.from($("insertPlaceholder").options)
        .some((option) => option.dataset.placeholderKind === "ftr");
      for (const button of editorRoot.querySelectorAll("[data-home-toggle]")) {
        const property = button.dataset.homeToggle;
        const value = style?.[property];
        button.setAttribute("aria-pressed", styles && value === undefined ? "mixed" : String(property === "underline_style" ? !!value && value !== "none" :
          property === "strike" ? !!value && value !== "noStrike" : !!value));
      }
      $("homeFormatBrush").disabled = agentEditing || (!style && !homeBrush);
      $("homeFormatBrush").setAttribute("aria-pressed", String(!!homeBrush));
    }

    function installParagraphTools(restoreTextRange) {
      const controls = $("homeParagraphControls");
      async function apply(field, value) {
        let target = homeParagraphTarget();
        if (!target?.indexes.length || agentEditing) return;
        if (wholeCellText(target) && (tableFocus.selection || !target.range && homeParagraphCaret?.id !== target.shape.id)) return tableFocus.formatText({field,value});
        const original = target;
        const edits = pendingEdits().filter((edit) => edit.object === original.shape.id);
        if (edits.length) {
          await commit(edits);
          target = homeParagraphTarget();
          if (target?.shape.id !== original.shape.id) return;
        }
        const { shape, paragraphs } = target;
        await change({ op: "setParagraphBatch", object: shape.id, field, value,
          paragraphs: original.indexes.filter((index) => paragraphs[index]).map((index) => [
            index, shape.paragraphs ? Math.max(0, ...paragraphs[index].runs.map((run) => run.version)) : shape.version,
          ]),
        });
        if (original.range) restoreTextRange(shape.id, original.start, original.end);
      }
      const tool = (icon, label, operation, value) => {
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute("aria-label", label);
        button.dataset.hint = label;
        button.append(ribbonIcon(icon));
        if (value === undefined) {
          button.setAttribute("popovertarget", operation);
          button.dataset.paragraphMenu = operation;
        } else {
          button.onclick = action(() => { closeRibbonMenus(); return apply(operation, value); });
          if (operation === "align") button.dataset.paragraphAlign = value;
        }
        controls.append(button);
      };
      for (const spec of [
        ["bullets", "项目符号", "homeBulletMenu"], ["numbers", "编号", "homeNumberMenu"],
        ["outdent", "减少缩进", "shiftIndent", "decrease"], ["indent", "增加缩进", "shiftIndent", "increase"],
        ["lineSpace", "行距", "homeParagraphSpacingMenu"], ["columns", "文字分栏", "homeTextColumnsMenu"],
        ["alignLeft", "左对齐", "align", "l"], ["alignCenter", "居中", "align", "ctr"],
        ["alignRight", "右对齐", "align", "r"], ["alignJustify", "两端对齐", "align", "just"],
        ["alignDistribute", "分散对齐", "align", "dist"], ["verticalAnchor", "文字垂直对齐", "homeTextAnchorMenu"],
      ]) tool(...spec);

      const markerChoices = {
        bullets: [["none", "无"], ["char:•", "圆点"], ["char:▪", "方块"], ["char:◆", "菱形"],
          ["char:◇", "空心菱形"], ["char:✓", "勾选"], ["char:➢", "箭头"], ["char:·", "小圆点"]],
        numbers: [["none", "无"], ["arabicPeriod", "数字编号"], ["circleNumDbPlain", "带圈数字"],
          ["arabicParenBoth", "括号编号"], ["romanUcPeriod", "罗马编号"], ["alphaUcPeriod", "大写字母"],
          ["alphaLcPeriod", "小写字母"], ["ea1ChsPeriod", "中文编号"]],
      };
      const item = (label, callback, selected) => {
        const button = ribbonChoice(label, action(callback));
        if (selected !== undefined) button.setAttribute("aria-pressed", String(selected));
        return button;
      };
      const markerDialog = $("homeParagraphMarkerDialog");
      const markerForm = $("homeParagraphMarkerForm");
      let markerMode;
      const schemes = new Map([...paragraphMarkerOptions.slice(2), ...markerChoices.numbers.slice(1)]);
      for (const [value, label] of schemes) markerForm.elements.scheme.add(new Option(label, value));
      for (const [kind, id] of [["bullets", "homeBulletMenu"], ["numbers", "homeNumberMenu"]]) {
        const menu = $(id);
        menu.addEventListener("beforetoggle", (event) => {
          if (event.newState !== "open") return;
          const target = homeParagraphTarget();
          const current = commonParagraphValue(target, paragraphMarkerValue);
          const grid = document.createElement("div");
          grid.className = "paragraph-marker-grid";
          for (const [value, label] of markerChoices[kind]) {
            const button = item(value === "none" ? label : "", () => apply("marker", value), current === value);
            button.classList.add("paragraph-marker-choice");
            button.setAttribute("aria-label", label);
            if (value !== "none") for (let sample = 1; sample <= 3; sample++) {
              const row = document.createElement("span");
              row.className = "paragraph-marker-preview";
              row.setAttribute("aria-hidden", "true");
              const mark = document.createElement("span");
              mark.textContent = value.startsWith("char:") ? value.slice(5) : formatListNumber(value, sample);
              row.append(mark);
              button.append(row);
            }
            grid.append(button);
          }
          grid.addEventListener("keydown", (key) => {
            const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 }[key.key];
            const buttons = [...grid.children];
            const index = buttons.indexOf(key.target);
            if (delta === undefined || index < 0) return;
            key.preventDefault();
            key.stopPropagation();
            const next = buttons[index + delta];
            if (next) next.focus();
            else if (delta > 0) grid.nextElementSibling?.focus();
          });
          menu.replaceChildren(grid, item("项目符号和编号", () => {
            markerMode = kind;
            const numbered = kind === "numbers";
            $("homeParagraphMarkerLabel").hidden = numbered;
            $("homeParagraphNumberLabel").hidden = $("homeParagraphStartLabel").hidden = !numbered;
            markerForm.elements.character.value = current?.startsWith("char:") ? current.slice(5) : "•";
            markerForm.elements.scheme.value = schemes.has(current) ? current : "arabicPeriod";
            markerForm.elements.start.value = commonParagraphValue(target,
              (paragraph) => paragraph.list_style?.marker?.start ?? 1) ?? 1;
            markerDialog.showModal();
          }));
        });
      }
      markerForm.onsubmit = (event) => {
        event.preventDefault();
        void action(async () => {
          const { character, scheme, start } = markerForm.elements;
          await apply("marker", markerMode === "numbers" ? scheme.value + ":" + start.value : "char:" + character.value.trim());
          markerDialog.close();
        })();
      };

      const lineSpacing = (paragraph) => {
        const layout = paragraph.layout;
        if (!layout) return undefined;
        if (layout.relative_spacing?.[0] != null) return layout.relative_spacing[0] / 1.2;
        return Math.abs(layout.line_height - layout.font_size * 1.2) < 0.01 ? 1 : undefined;
      };
      const spacingMenu = $("homeParagraphSpacingMenu");
      const spacingDialog = $("homeParagraphSpacingDialog");
      const spacingForm = $("homeParagraphSpacing");
      spacingMenu.addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const target = homeParagraphTarget();
        const value = commonParagraphValue(target, lineSpacing);
        spacingMenu.replaceChildren(...[1, 1.3, 1.5, 2, 2.5, 3].map((multiple) =>
          item(multiple + " 倍行距", () => apply("spacing", (multiple * 100).toFixed(1) + "%,,"),
            value !== undefined && Math.abs(value - multiple) < 0.001)),
        item("自定义行距", () => {
          const { line, before, after } = spacingForm.elements;
          line.value = value ?? "";
          before.value = commonParagraphValue(target, (paragraph) => (paragraph.layout?.space_before ?? 0) * 0.75) ?? "";
          after.value = commonParagraphValue(target, (paragraph) => (paragraph.layout?.space_after ?? 0) * 0.75) ?? "";
          spacingDialog.showModal();
        }));
      });
      spacingForm.onsubmit = (event) => {
        event.preventDefault();
        void action(async () => {
          const { line, before, after } = spacingForm.elements;
          await apply("spacing", [line.value && line.valueAsNumber * 100 + "%",
            before.value && before.value + "pt", after.value && after.value + "pt"].join(","));
          spacingDialog.close();
        })();
      };

      const columns = $("homeTextColumnsMenu");
      const anchor = $("homeTextAnchorMenu");
      const applyBody = (shape, property, version, text) =>
        shape.cell && tableFocus?.selection ? tableBody(tableFocus,property,text) :
        change({ op: "set", changes: [{ object: shape.id, property, version, text }] });
      columns.addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const { shape } = homeParagraphTarget() ?? {};
        const body = shape && shapeTextBody(shape);
        if (!body || shape.cell) return;
        const current = body.columns ?? { count: 1, spacing: 0, rtl: false };
        columns.replaceChildren(...[1, 2, 3].map((count) =>
          item(count + " 栏", () => applyBody(shape, "textColumns", shape.text_columns_version ?? 0,
            JSON.stringify({ ...current, count })), current.count === count)));
      });
      anchor.addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const { shape } = homeParagraphTarget() ?? {};
        if (!shape) return;
        const current = shape.cell && tableFocus?.selection ? tableCommon(tableFocus.items,editableTextAnchor) : editableTextAnchor(shape);
        const choices = [["t", "顶端对齐"], ["ctr", "垂直居中"], ["b", "底端对齐"]];
        if (shape.placeholder?.can_edit_text_anchor) choices.push(["inherit", "跟随版式"]);
        anchor.replaceChildren(...choices.map(([value, label]) =>
          item(label, () => applyBody(shape, "textAnchor", shape.text_anchor_version ?? 0, value), current === value)));
      });
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由嵌入此脚本的编辑器调用。
    function installHomeRibbon() {
      const start = $("startTools");
      const row = start.parentElement;
      const fontFields = $("homeFontFields");
      const fontGroup = fontFields.parentElement;
      const paragraphControls = $("homeParagraphControls");
      const paragraphGroup = paragraphControls.parentElement;
      const paragraphMenu = $("homeParagraphMenu");
      for (const menu of editorRoot.querySelectorAll(":scope > .toolbar-menu:not(:has(> .tool-group))"))
        installRibbonPopover(menu, start);
      $("undo").dataset.homeIcon = "undo";
      $("redo").dataset.homeIcon = "redo";
      $("undo").textContent = $("redo").textContent = "";
      for (const button of editorRoot.querySelectorAll("[data-home-icon]")) {
        button.prepend(ribbonIcon(button.dataset.homeIcon));
      }
      installSecondaryRibbon("insertTools", [
        [["insertTextBox", "text"], ["insertShape", "shape"]],
        [["insertPicture", "picture"], ["insertAudio", "audio"], ["insertVideo", "video"]],
        [["insertTable", "table"], ["insertChart", "chart"]],
        [["insertSlideLinkTab", "link"], ["insertFooter", "page"]],
        [["insertPlaceholder", "insert"], ["drawFreeform", "draw"], ["drawBezier", "draw"]],
      ]);
      installSecondaryRibbon("viewTools", [
        [["toggleRulers", "spacing"], ["toggleSpeakerNotes", "paragraph"], ["toggleInspector", "page"]],
        [["compare", "shape"], ["startSlideshow", "animation"], ["chooseShowScope", "page"]],
      ]);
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
        button.className = "ribbon-menu-item";
        button.append(ribbonIcon(source.dataset.homeIcon), source.textContent.trim());
        const target = source.getAttribute("popovertarget");
        if (target) button.setAttribute("popovertarget", target);
        else button.onclick = () => {
          $("homeMoreMenu").hidePopover();
          source.click();
        };
        return [group.dataset.homeSection, button];
      }));
      const fontMenu = $("homeFontMenu");
      const active = new Map(groups.map((group) => [group.dataset.homeSection, "wide"]));
      const widthOf = (key, mode) => mode === "hidden" ? 0 : widths.get(key)[mode === "compact" ? 1 : 0];
      let width = 146 + [...active].reduce((sum, [key, mode]) => sum + widthOf(key, mode), 0);
      const breakpoints = [{ width, active: new Map(active) }];
      for (const [key, mode] of [
        ["paragraph", "compact"], ["font", "compact"], ["insert", "compact"], ["print", "hidden"], ["page", "hidden"],
        ["animation", "hidden"], ["draw", "hidden"], ["paragraph", "hidden"],
        ["font", "hidden"], ["insert", "hidden"],
      ]) {
        width += widthOf(key, mode) - widthOf(key, active.get(key));
        active.set(key, mode);
        breakpoints.push({ width, active: new Map(active) });
      }
      let current, tableHosts;
      const design = $("tableDesignTools");
      const brush = $("homeFormatBrush");
      const history = brush.parentElement;
      // 同一组真实控件跟随页签移动，字体搜索、格式刷状态和快捷键只安装一次。
      function placeTypography() {
        if (!current) return;
        const hosts = design.hasAttribute("data-current-tool-group") && tableHosts;
        const brushHost = hosts?.brush ?? history;
        if (brush.parentElement !== brushHost) brushHost.prepend(brush);
        const fontHost = hosts?.font ?? (current.active.get("font") === "wide" ? fontGroup : fontMenu);
        if (fontFields.parentElement !== fontHost) {
          if (fontMenu.matches(":popover-open")) fontMenu.hidePopover();
          fontHost.append(fontFields);
        }
        const paragraphHost = hosts?.paragraph ?? (current.active.get("paragraph") === "wide" ? paragraphGroup : paragraphMenu);
        if (paragraphControls.parentElement !== paragraphHost) {
          if (paragraphMenu.matches(":popover-open")) paragraphMenu.hidePopover();
          paragraphHost.append(paragraphControls);
        }
      }
      hostTableTypography = hosts => { tableHosts = hosts; placeTypography(); };
      new MutationObserver(placeTypography).observe(design,{attributes:true,attributeFilter:["data-current-tool-group"]});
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
        placeTypography();
        overflow.replaceChildren(...[...current.active]
          .filter(([, mode]) => mode === "hidden")
          .map(([section]) => overflowButtons.get(section)));
      }
      new ResizeObserver(([entry]) => layoutHome(entry.target.clientWidth)).observe(row);
      layoutHome(row.clientWidth);

      for (const button of editorRoot.querySelectorAll("[data-home-command]")) {
        button.onclick = () => {
          closeRibbonMenus();
          $(button.dataset.homeCommand).click();
        };
      }
      installInsertMenus();

      document.addEventListener("selectionchange", () => {
        const selection = window.getSelection();
        const label = $("canvas").querySelector("[data-canvas-text-range], .shape.selected [data-selection-text]:has([data-inline-text]), .shape.selected [data-selection-text][data-inline-text]");
        const target = homeTextTarget();
        if (!label || !target || !selection.rangeCount ||
          !label.contains(selection.anchorNode) || !label.contains(selection.focusNode)) return;
        const range = selection.getRangeAt(0);
        const start = canvasTextOffset(label, range.startContainer, range.startOffset);
        const end = canvasTextOffset(label, range.endContainer, range.endOffset);
        homeParagraphCaret = selection.isCollapsed ? { id: target.shape.id, offset: start } : null;
        homeTextRange = selection.isCollapsed ? null : { id: target.shape.id, version: target.shape.version, start, end };
        scheduleSelectionTools();
        refreshHomeRibbon();
      });
      $("canvas").addEventListener("pointerdown", () => { homeTextRange = undefined; homeParagraphCaret = undefined; }, true);
      $("canvas").addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          homeTextRange = undefined;
          homeParagraphCaret = undefined;
          refreshHomeRibbon();
        }
      }, true);
      $("canvas").addEventListener("focusin", (event) => {
        if (!event.target.matches("[data-inline-text]")) return;
        const id = event.target.closest("[data-object-id]")?.dataset.objectId;
        const index = Number(event.target.closest("[data-text-paragraph]")?.dataset.textParagraph ?? 0);
        homeParagraphCaret = { id, index };
        homeTextRange = null;
        refreshHomeRibbon();
      });
      start.addEventListener("mousedown", (event) => {
        if (event.button === 0 && event.target.closest("button")) event.preventDefault();
      });
      const currentRun = ({ runs, paragraphs }) => runs[0] ?? paragraphs[0]?.runs[0];
      function restoreTextRange(id, start, end) {
        const shape = objects(state.deck.slides[page]).find((object) => object.id === id);
        const label = $("canvas").querySelector("[data-canvas-text-range], .shape.selected [data-selection-text]");
        if (!shape || !label || selected !== id) return;
        homeTextRange = { id, version: shape.version, start, end };
        scheduleSelectionTools();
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
        if (wholeCellText(target)) return tableFocus.formatText({style});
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
      installHomeTypography(format);
      installParagraphTools(restoreTextRange);
      for (const input of editorRoot.querySelectorAll("[data-home-style]")) {
        input.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" || event.isComposing) return;
          event.preventDefault();
          if (input.dataset.homeStyle !== "font") input.blur();
        });
        if (input.dataset.homeStyle === "font") continue;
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
          const nextStyle = current => {
            const style = runStyleValues(current.shape, currentRun(current));
            const toggle = button.dataset.homeToggle;
            const styles = toggle && tableRunStyles(current);
            if (styles && tableCommon(styles, s => s[toggle]) === undefined)
              return {[toggle]: toggle === "underline_style" ? "sng" : toggle === "strike" ? "sngStrike" : true};
            if (toggle === "strike") return {strike: style.strike === "noStrike" ? "sngStrike" : "noStrike"};
            if (toggle) return toggledTextStyle(current.shape, current.runs.length ? current.runs : [currentRun(current)], toggle);
            if (button.dataset.homeSize) return {size: Math.min(4000, Math.max(1, style.size + Number(button.dataset.homeSize)))};
            return {baseline: style.baseline === Number(button.dataset.homeBaseline) ? 0 : Number(button.dataset.homeBaseline)};
          };
          if (wholeCellText(target)) return tableFocus.formatText(() => ({style:nextStyle(homeTextTarget())}));
          await format(target, nextStyle(target));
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
      for (const button of editorRoot.querySelectorAll("[data-home-close]"))
        button.onclick = () => button.closest("dialog").close();
      installHomeDocumentCommands();
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 编辑器在重绘画布或移交编辑权时调用。
    let syncDocumentFind = () => {};
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 只读预览与编辑器共用入口。
    function installDocumentFind() {
      const panel = $("homeFindDialog"), query = $("homeQuery"), replacement = $("homeReplacement");
      const previous = $("homeFindPrevious"), next = $("homeFindNext"), close = $("homeFindClose");
      const one = $("homeReplace"), all = $("homeReplaceAll"), status = $("homeFindStatus");
      const isOpen = () => panel.matches(":popover-open");
      const locked = () => readOnly || agentEditing || handingOff;
      const options = () => ({
        find: query.value, caseSensitive: $("homeFindCase").checked,
        wholeWord: $("homeFindWord").checked, notes: $("homeFindNotes").checked,
      });
      let hits = [], index = 0, revision, request = 0, timer, writing = false, openedNotes = false;
      previous.append(ribbonIcon("findPrevious"));
      next.append(ribbonIcon("findNext"));
      close.append(ribbonIcon("findClose"));
      function controls() {
        $("homeReplaceRow").hidden = locked();
        $("homeFindCount").textContent = hits.length ? `${index + 1} / ${hits.length}` :
          query.value && revision === state.rev ? "无结果" : "";
        previous.disabled = next.disabled = writing || !hits.length;
        one.disabled = locked() || writing || !hits[index]?.editable;
        all.disabled = locked() || writing || !hits.some(hit => hit.editable);
      }
      function highlight(scroll) {
        CSS.highlights.delete("pptx-find");
        const hit = hits[index];
        if (!hit || hit.page !== page || !isOpen()) return;
        let line;
        if (hit.notes) {
          line = $("speakerNotesPreview").children[hit.paragraph];
        } else {
          const label = $("canvas").querySelector(`[data-find-object="${CSS.escape(hit.id)}"]`);
          line = label?.querySelector(":scope > div") ? label.children[hit.paragraph] : label;
        }
        if (!line) return;
        const range = renderedTextRange(line, hit.start, hit.end);
        if (!range) return;
        CSS.highlights.set("pptx-find", new Highlight(range));
        if (scroll) range.endContainer.parentElement.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      function locate(position) {
        index = hits.length ? (position + hits.length) % hits.length : 0;
        const hit = hits[index];
        controls();
        if (!hit) return;
        status.textContent = hit.editable || locked() ? "" : "此处文字只读";
        if (hit.page !== page) showPage(hit.page);
        if (hit.notes && $("speakerNotesPanel").hidden) {
          openedNotes = true;
          $("toggleSpeakerNotes").setAttribute("aria-expanded", "true");
          renderSpeakerNotes();
        } else if (!hit.notes) {
          restoreNotes();
        }
        highlight(true);
      }
      function reset() {
        request++;
        clearTimeout(timer);
        CSS.highlights.delete("pptx-find");
        status.textContent = "";
        hits = [];
        revision = undefined;
        controls();
      }
      async function search(position = 0, after) {
        reset();
        if (!query.value || !isOpen()) return;
        const current = request;
        try {
          if (!locked()) {
            await commitNotes(pendingNotes());
            await commit(pendingEdits());
          }
          if (current !== request) return;
          const result = await cmd({ op: "findText", query: options() });
          if (current !== request) return;
          if (result.rev !== state.rev) {
            schedule();
            return;
          }
          revision = result.rev;
          hits = result.hits;
          // 跳过替换文本自身产生的匹配，避免反复替换同一处。
          if (after) {
            while (hits[position]?.id === after.id && hits[position].paragraph === after.paragraph &&
                   hits[position].start < after.start) position++;
          }
          locate(position);
        } catch (error) {
          if (current === request) status.textContent = error.message;
        }
      }
      function schedule() {
        reset();
        timer = setTimeout(() => search(), 90);
      }
      syncDocumentFind = () => {
        if (!isOpen()) return;
        controls();
        if (writing || revision === undefined) return;
        if (revision !== state.rev) schedule();
        else highlight(false);
      };
      function move(step) {
        if (writing) return;
        if (revision !== state.rev || pendingEdits().length || pendingNotes().length)
          return search(step < 0 ? -1 : 0);
        if (hits.length) locate(index + step);
      }
      async function replace(every) {
        if (writing || locked() || !hits.length) return;
        if (revision !== state.rev || pendingEdits().length || pendingNotes().length) {
          await search();
          status.textContent = "内容已更改，请确认后再替换";
          return;
        }
        const target = hits[index], text = replacement.value, current = request;
        writing = true;
        controls();
        try {
          const { matches } = await change({
            op: "replaceText", version: revision, query: options(), replace: text, all: every, target,
          });
          if (request !== current) return;
          await search(every ? 0 : index, every ? null : { ...target, start: target.start + text.length });
          if (every && !status.textContent) status.textContent = `已替换 ${matches} 处`;
        } catch (error) {
          status.textContent = error.message;
        } finally {
          writing = false;
          controls();
          if (isOpen() && revision !== undefined && revision !== state.rev) schedule();
        }
      }
      function restoreNotes() {
        if (!openedNotes) return;
        openedNotes = false;
        $("toggleSpeakerNotes").setAttribute("aria-expanded", "false");
        renderSpeakerNotes();
      }
      for (const id of ["toggleSpeakerNotes", "footerNotes"])
        $(id).addEventListener("click", () => { openedNotes = false; });
      function hide() {
        reset();
        restoreNotes();
        panel.hidePopover();
        $("homeFind").focus({ preventScroll: true });
      }
      one.onclick = () => replace(false);
      all.onclick = () => replace(true);
      previous.onclick = () => move(-1);
      next.onclick = () => move(1);
      close.onclick = hide;
      query.oninput = schedule;
      for (const check of panel.querySelectorAll("input[type=checkbox]")) check.onchange = () => search();
      panel.onkeydown = event => {
        if (event.isComposing || event.key !== "Enter" || event.target.closest("button")) return;
        event.preventDefault();
        move(event.shiftKey ? -1 : 1);
      };
      $("homeFind").onclick = () => {
        if (!state) return;
        const top = $("homeFind").closest("header,nav").getBoundingClientRect().bottom + 6;
        panel.style.setProperty("--find-top", top + "px");
        if (!isOpen()) {
          panel.showPopover();
          void search();
        }
        query.focus();
        query.select();
      };
      document.addEventListener("keydown", (event) => {
        if (!state || event.isComposing || editorRoot.querySelector("dialog[open]")) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
          event.preventDefault();
          $("homeFind").click();
        } else if (event.key === "Escape" && isOpen()) {
          event.preventDefault();
          event.stopPropagation();
          hide();
        }
      }, true);
    }

    function installHomeDocumentCommands() {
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

    const homePointSizes = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 88, 96, 104, 112, 120, 128, 136, 144, 160, 192, 240, 288];
    const homeSpacingPresets = [["很紧", -3], ["紧密", -1.5], ["正常", 0], ["稀疏", 1.5], ["很松", 3]];
    const standardTextColors = ["#C00000", "#FF0000", "#FFC000", "#FFFF00", "#92D050", "#00B050", "#00B0F0", "#0070C0", "#002060", "#7030A0"];

    function installHomeTypography(format) {
      const style = () => {
        const target = homeTextTarget();
        const run = target?.runs[0] ?? target?.paragraphs[0]?.runs[0];
        return run ? runStyleValues(target.shape, run) : null;
      };
      const apply = (values) => action(() => format(homeTextTarget(), values))();
      const mark = (button, isCurrent) => {
        button.setAttribute("aria-pressed", String(isCurrent));
        return button;
      };
      const fontMenu = $("homeFontChoices");
      const font = $("homeFont");
      let catalog = [], referenced = [], query = "";
      const collator = new Intl.Collator("zh-CN-u-co-pinyin");
      const boundaries = [..."阿八嚓哒妸发旮哈击喀垃妈拿噢啪期然撒塌挖昔压匝"];
      const initials = (name) => [...name].map((char) => {
        if (!/\p{Script=Han}/u.test(char)) return char.toLowerCase();
        return "abcdefghjklmnopqrstwxyz"[boundaries.findLastIndex((v) => collator.compare(char, v) >= 0)] ?? "";
      }).join("");
      let restore = [];
      function clearPreview() {
        for (const reset of restore) reset();
        restore = [];
      }
      function* previewRuns(target) {
        const object = $("canvas").querySelector(`[data-object-id="${CSS.escape(target.shape.id)}"]`);
        if (!object) return;
        for (const { run, pi, ri, start, end } of fontSegments(target)) {
          const node = object.querySelector(target.shape.paragraphs
            ? `[data-editable-run][data-paragraph="${pi}"][data-run="${ri}"]` : "[data-font-preview-run]");
          if (!node || node.textContent !== run.text || node.isContentEditable) continue;
          yield { node, run, start, end };
        }
      }
      function preview(family) {
        clearPreview();
        const target = homeTextTarget();
        if (!target || agentEditing) return;
        for (const { node, run, start, end } of previewRuns(target)) {
          const original = [...node.childNodes];
          const [ea, cs] = run.script_fonts ?? [];
          const parts = [run.text.slice(0, start), run.text.slice(start, end), run.text.slice(end)];
          node.replaceChildren(...parts.map((part, i) => {
            const span = document.createElement("span");
            if (i === 1) span.style.fontFamily = JSON.stringify(family.name);
            renderRunText(span, part, i !== 1 ? run : { script_fonts: [
              family.east ? family.name : ea,
              family.complex || (family.arabic && /[\u0600-\u06ff]/u.test(part)) ||
                (family.hebrew && /[\u0590-\u05ff]/u.test(part)) ? family.name : cs,
            ] });
            return span;
          }));
          restore.push(() => node.replaceChildren(...original));
        }
      }
      function chooseFont(name) {
        clearPreview();
        const family = familyOf(name);
        query = "";
        font.blur();
        void action(async () => {
          const target = homeTextTarget();
          if (!target) return;
          await format(target, { font: family?.name ?? name });
          if (family) await recordFont(family.name);
          refreshHomeRibbon();
        })();
      }
      // 先用界面字体排出完整列表。WebView2 首次解析本机字体开销较高，每帧只处理少数可见行。
      const visibleFonts = new Set();
      let previewFrame;
      function paintVisibleFonts() {
        previewFrame = null;
        const deadline = window.performance.now() + 4;
        let remaining = 2;
        for (const row of visibleFonts) {
          visibleFonts.delete(row);
          if (!row.isConnected) continue;
          row.style.fontFamily = JSON.stringify(row.dataset.family);
          fontObserver.unobserve(row);
          if (!--remaining || window.performance.now() >= deadline) break;
        }
        if (visibleFonts.size) previewFrame = requestAnimationFrame(paintVisibleFonts);
      }
      const fontObserver = new window.IntersectionObserver(entries => {
        for (const {target, isIntersecting} of entries) {
          if (isIntersecting && fontMenu.contains(target) && fontMenu.matches(":popover-open"))
            visibleFonts.add(target);
          else visibleFonts.delete(target);
        }
        if (visibleFonts.size && !previewFrame) previewFrame = requestAnimationFrame(paintVisibleFonts);
      }, {root: fontMenu});
      function stopFontPreviews() {
        fontObserver.disconnect();
        visibleFonts.clear();
        window.cancelAnimationFrame(previewFrame);
        previewFrame = null;
        clearPreview();
      }
      function displayFonts() {
        stopFontPreviews();
        const current = selectionFont(homeTextTarget());
        const list = document.createDocumentFragment();
        const filter = query.trim().toLowerCase();
        const group = (title, entries) => {
          let heading;
          for (const [name, note] of entries) {
            if (!name || name.startsWith("+")) continue;
            const family = familyOf(name);
            const label = fontLabel(name);
            if (filter && !(family?.search ?? name.toLowerCase()).includes(filter)) continue;
            if (!heading) {
              heading = document.createElement("div");
              heading.className = "font-group";
              heading.textContent = title;
              list.append(heading);
            }
            const button = mark(ribbonChoice(label, () => chooseFont(name)), label === current);
            button.dataset.family = family?.name ?? name;
            if (family) fontObserver.observe(button);
            if (note) {
              const hint = document.createElement("small");
              hint.textContent = note;
              button.append(hint);
            }
            if (family) {
              button.onpointerenter = () => preview(family);
              button.onpointerleave = clearPreview;
              button.onfocus = () => preview(family);
              button.onblur = clearPreview;
            }
            list.append(button);
          }
        };
        const themes = state.deck.themes;
        const theme = (themes[state.deck.slides[page].theme] ?? Object.values(themes)[0])?.fonts ?? {};
        if (!filter) {
          group("主题字体", [[theme.headingFont, "标题"], [theme["headingFont.ea"], "中文标题"],
            [theme.bodyFont, "正文"], [theme["bodyFont.ea"], "中文正文"]]);
          group("最近使用的字体", recentFonts.filter(familyOf).map((n) => [n]));
        }
        group("所有字体", catalog.map((f) => [f.name]));
        group("文稿引用的字体", referenced.filter((n) => !familyOf(n)).map((n) => [n, catalog.length ? "未安装" : ""]));
        if (!list.childElementCount) {
          const empty = document.createElement("p");
          empty.textContent = filter ? "未找到匹配字体" : "正在读取字体…";
          list.append(empty);
        }
        fontMenu.replaceChildren(list);
        fontMenu.scrollTop = 0;
      }
      // 首屏先取文稿，字体枚举不占用文稿读取的请求队列。
      window.addEventListener("aaw:first-slide", () => {
        void cmd({ op: "fontFamilies" }).then(({ fonts, installed, recent }) => {
          referenced = fonts;
          recentFonts = recent;
          for (const family of installed) {
            family.search = [family.name, family.display, initials(family.display)].join(" ").toLowerCase();
            for (const alias of [family.display, family.name]) fontAliases.set(alias.toLowerCase(), family);
          }
          catalog = [...new Map(installed.map((f) => [f.display, f])).values()]
            .sort((a, b) => collator.compare(a.display, b.display));
          if (state) refreshHomeRibbon();
          if (fontMenu.matches(":popover-open")) displayFonts();
        }).catch(() => { $("notice").textContent = "无法读取字体列表"; });
      }, { once: true });
      fontMenu.addEventListener("beforetoggle", (event) => {
        if (event.newState === "open") displayFonts();
        else { stopFontPreviews(); query = ""; }
      });
      font.addEventListener("input", (event) => {
        if (event.isComposing) return;
        query = font.value;
        if (fontMenu.matches(":popover-open")) displayFonts();
        else fontMenu.showPopover({ source: font.parentElement.querySelector("button") });
      });
      font.addEventListener("keydown", (event) => {
        if (event.isComposing) return;
        if (event.key === "Enter" && font.value.trim()) {
          const match = familyOf(font.value.trim());
          const first = fontMenu.querySelector("button");
          if (!match && query && first) first.click();
          else { closeRibbonMenus(); chooseFont(font.value.trim()); }
        } else if (event.key === "Escape") {
          closeRibbonMenus();
          font.value = selectionFont(homeTextTarget());
        }
      });
      font.addEventListener("blur", () => {
        if (!query) return;
        font.value = selectionFont(homeTextTarget());
        query = "";
      });
      for (const [field, id] of [[font, "homeFontChoices"], [$("homeFontSize"), "homeSizeChoices"]]) {
        field.addEventListener("keydown", (event) => {
          if (event.key !== "ArrowDown" || !event.altKey) return;
          event.preventDefault();
          field.parentElement.querySelector("button").click();
          $(id).querySelector("button[aria-pressed=true], button")?.focus();
        });
      }
      $("homeSizeChoices").addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const size = style()?.size;
        const sizes = size && !homePointSizes.includes(size)
          ? [...homePointSizes, size].sort((left, right) => left - right) : homePointSizes;
        $("homeSizeChoices").replaceChildren(...sizes.map((points) =>
          mark(ribbonChoice(String(points), () => apply({ size: points })), size === points)));
      });

      const spacing = $("homeSpacingDialog");
      const spacingForm = $("homeSpacingForm");
      $("homeSpacingMenu").addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const current = style()?.spacing;
        $("homeSpacingMenu").replaceChildren(
          ...homeSpacingPresets.map(([label, value]) => mark(ribbonChoice(label, () => apply({ spacing: value })), current === value)),
          ribbonChoice("自定义字符间距", () => {
            const values = style();
            spacingForm.elements.spacing.value = values?.spacing ?? 0;
            spacingForm.elements.kern.value = values?.kern ?? 0;
            spacing.showModal();
          }),
        );
      });
      spacingForm.onsubmit = (event) => {
        event.preventDefault();
        const { spacing: field, kern } = spacingForm.elements;
        spacing.close();
        void apply({ spacing: field.valueAsNumber, kern: Math.round(kern.valueAsNumber * 100) });
      };

      const custom = $("homeCustomColorDialog");
      const customHex = $("homeCustomColorHex");
      const customSwatch = $("homeCustomColorSwatch");
      let applyCustom;
      const recent = [];
      function chooseColor(property, color) {
        if (color !== "none") {
          homePaint[property] = color;
          const index = recent.indexOf(color);
          if (index !== -1) recent.splice(index, 1);
          recent.unshift(color);
          recent.length = Math.min(10, recent.length);
        }
        const target = homeTextTarget();
        if (!target || agentEditing || handingOff) return;
        if (!CSS.highlights || typeof Highlight !== "function") return apply({ [property]: color });
        // 只绘制临时色层，版本、撤销和持久化仍由同一条格式命令确认。
        const name = "pptx-pending-" + property;
        const preview = new Highlight();
        if (color !== "none" && !wholeCellText(target)) {
          for (const { node, start, end } of previewRuns(target)) {
            const range = renderedTextRange(node, start, end);
            if (range) preview.add(range);
          }
        }
        if (preview.size) {
          $("canvas").style.setProperty("--" + name, color);
          CSS.highlights.set(name, preview);
        }
        return action(() => format(target, { [property]: color }))().finally(() => {
          if (CSS.highlights.get(name) === preview) {
            CSS.highlights.delete(name);
            $("canvas").style.removeProperty("--" + name);
          }
        });
      }
      function tintColor(color, lift) {
        const hex = color.slice(1);
        const target = lift > 0 ? 255 : 0;
        return "#" + [0, 2, 4].map((offset) => {
          const channel = Number.parseInt(hex.slice(offset, offset + 2), 16);
          return Math.round(channel + (target - channel) * Math.abs(lift)).toString(16).padStart(2, "0");
        }).join("").toUpperCase();
      }
      function installColors(menu, readCurrent, choose, empty) {
        menu.addEventListener("beforetoggle", (event) => {
          if (event.newState !== "open") return;
          const current = readCurrent()?.toUpperCase();
          const theme = state.deck.themes[state.deck.slides[page].theme]?.colors;
          const fallback = ["#FFFFFF", "#000000", "#E7E6E6", "#44546A", "#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47"];
          const themeColors = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"]
            .map((key, index) => {
              const value = theme?.[key];
              return /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : fallback[index];
            });
          function addGroup(label, colors) {
            const heading = document.createElement("p");
            heading.className = "home-color-label";
            heading.textContent = label;
            const grid = document.createElement("div");
            grid.className = "home-color-grid";
            grid.setAttribute("role", "group");
            grid.setAttribute("aria-label", label);
            colors.forEach((color) => {
              if (!color) return grid.append(document.createElement("span"));
              const button = mark(ribbonChoice("", () => choose(color)), current === color);
              button.style.setProperty("--swatch", color);
              button.setAttribute("aria-label", color);
              button.dataset.hint = color;
              grid.append(button);
            });
            menu.append(heading, grid);
          }
          menu.replaceChildren();
          if (empty)
            menu.append(mark(ribbonChoice(empty, () => choose("none")), current === "NONE"));
          addGroup("主题颜色", [0, 0.8, 0.6, 0.4, -0.25, -0.5].flatMap((lift, row) => themeColors.map(
            (color, col) => tintColor(color, col === 0 ? [0, -0.05, -0.15, -0.25, -0.35, -0.5][row] : lift),
          )));
          addGroup("标准色", standardTextColors);
          addGroup("最近使用", Array.from({ length: 10 }, (_, index) => recent[index]));
          menu.append(ribbonChoice("更多颜色", () => {
            applyCustom = choose;
            customHex.value = customSwatch.value = current?.startsWith("#") ? current : "#000000";
            custom.showModal();
          }));
        });
      }
      installTableColors = (menu, read, choose, empty = "无填充") =>
        installColors(menu,read,value => action(()=>choose(value))(),empty);
      for (const [property,id] of [["highlight","homeHighlightMenu"],["color","homeColorMenu"]])
        installColors($(id),()=> {
          const current = style();
          return property === "color" ? current?.color : current?.highlight_on ? current.highlight_color : "none";
        },color=>chooseColor(property,color), property === "highlight" ? "无颜色" : null);
      selectionTools.install(chooseColor);
      customSwatch.oninput = () => { customHex.value = customSwatch.value.toUpperCase(); };
      customHex.oninput = () => {
        if (/^#[\da-f]{6}$/i.test(customHex.value)) customSwatch.value = customHex.value;
      };
      $("homeCustomColorForm").onsubmit = (event) => {
        event.preventDefault();
        custom.close();
        applyCustom(customHex.value.toUpperCase());
      };
    }

    // 短路径只保留小尺寸下用于辨识的折边、方向和内部分隔线。
    const galleryLineArt = {
      nonIsoscelesTrapezoid: "M7 4H16L22 20H2Z",
      leftRightArrow: "M2 12L8 6V10H16V6L22 12L16 18V14H8V18Z",
      upDownArrow: "M12 2L18 8H14V16H18L12 22L6 16H10V8H6Z",
      flowChartConnector: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0Z",
      rect: "M4 4H20V20H4Z",
      roundRect: "M7 4H17Q20 4 20 7V17Q20 20 17 20H7Q4 20 4 17V7Q4 4 7 4Z",
      round1Rect: "M4 4H15Q20 4 20 9V20H4Z",
      round2DiagRect: "M4 4H15Q20 4 20 9V20H9Q4 20 4 15Z",
      round2SameRect: "M9 4H15Q20 4 20 9V20H4V9Q4 4 9 4Z",
      snip1Rect: "M4 4H15L20 9V20H4Z",
      snip2DiagRect: "M4 4H15L20 9V20H9L4 15Z",
      snip2SameRect: "M9 4H15L20 9V20H4V9Z",
      snipRoundRect: "M9 4H15L20 9V20H4V9Q4 4 9 4Z",
      ellipse: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0Z",
      donut: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0ZM7.5 12a4.5 4.5 0 1 0 9 0 4.5 4.5 0 1 0-9 0Z",
      arc: "M4 4A16 16 0 0 1 20 20",
      blockArc: "M3 17A9 9 0 0 1 21 17H17A5 5 0 0 0 7 17Z",
      leftBracket: "M15 3H10Q8 3 8 5V19Q8 21 10 21H15",
      rightBracket: "M9 3H14Q16 3 16 5V19Q16 21 14 21H9",
      bracketPair: "M8 4H4V20H8M16 4H20V20H16",
      leftBrace: "M17 3H14Q11 3 11 6V9Q11 12 7 12Q11 12 11 15V18Q11 21 14 21H17",
      rightBrace: "M7 3H10Q13 3 13 6V9Q13 12 17 12Q13 12 13 15V18Q13 21 10 21H7",
      bracePair: "M9 3H7Q5 3 5 6V9Q5 12 2 12Q5 12 5 15V18Q5 21 7 21H9M15 3H17Q19 3 19 6V9Q19 12 22 12Q19 12 19 15V18Q19 21 17 21H15",
      bevel: "M3 3H21V21H3ZM7 7H17V17H7Z|M3 3l4 4m14-4-4 4m4 14-4-4m-14 4 4-4",
      cube: "M3 8L8 3H21V16L16 21H3Z|M3 8H16L21 3M16 8V21",
      can: "M4 7C4 2 20 2 20 7V17C20 22 4 22 4 17Z|M4 7C4 12 20 12 20 7",
      foldedCorner: "M4 3H20V15L14 21H4Z|M14 21V15H20",
      chartPlus: "M4 4H20V20H4Z|M8 12H16M12 8V16",
      chartX: "M4 4H20V20H4Z|M8 8L16 16M16 8L8 16",
      chartStar: "M4 4H20V20H4Z|M8 8L16 16M16 8L8 16M12 7V17",
      squareTabs: "M3 3H9V9H3ZM15 3H21V9H15ZM3 15H9V21H3ZM15 15H21V21H15Z",
      cornerTabs: "M3 3H10L3 10ZM21 3H14L21 10ZM3 21H10L3 14ZM21 21H14L21 14Z",
      plaqueTabs: "M3 9V3H9ZM15 3H21V9ZM3 15V21H9ZM21 15V21H15Z",
      verticalScroll: "M7 5Q7 2 11 2H18Q21 2 21 5V17Q21 20 17 20H6Q3 20 3 17Q3 15 6 15H7Z|M11 2Q8 6 11 6H21M7 15H16Q19 15 19 18",
      horizontalScroll: "M5 7Q2 7 2 11V18Q2 21 5 21H17Q20 21 20 17V6Q20 3 17 3Q15 3 15 6V7Z|M2 11Q6 8 6 11V21M15 7V16Q15 19 18 19",
      ribbon: "M5 7H19V2L23 4L21 7L23 10H19V17Q12 20 5 17V10H1L3 7L1 4L5 2Z|M5 10V7M19 7V10",
      ribbon2: "M5 7Q12 4 19 7V14H23L21 17L23 20H19V17H5V20H1L3 17L1 14H5Z|M5 14V17M19 17V14",
      ellipseRibbon: "M5 7Q12 10 19 7V3L23 5L21 8L23 11H19V17Q12 20 5 17V11H1L3 8L1 5L5 3Z|M5 7V11M19 7V11",
      ellipseRibbon2: "M5 7Q12 4 19 7V12H23L21 15L23 18H19V17Q12 14 5 17V18H1L3 15L1 12H5Z|M5 12V17M19 12V17",
      leftRightRibbon: "M2 9L7 4V7H15Q19 7 19 10V12H22L17 20V17H9Q5 17 5 13V12H2Z|M9 7Q7 9 9 12L15 15Q17 16 17 17",
      bentArrow: "M3 20V10Q3 5 9 5H14V2L21 8L14 14V11H9Q8 11 8 13V20Z",
      uturnArrow: "M3 20V9C3 0 17 0 17 9V12H21L15 19L9 12H13V9C13 5 7 5 7 9V20Z",
      swooshArrow: "M3 19Q6 9 15 7V3L22 9L16 15V11Q9 12 3 19Z",
      circularArrow: "M17 6A8 8 0 1 0 20 14H16A4.5 4.5 0 1 1 14 9L11 10L20 11L20 3Z",
      leftCircularArrow: "M7 6A8 8 0 1 1 4 14H8A4.5 4.5 0 1 0 10 9L13 10L4 11L4 3Z",
      leftRightCircularArrow: "M4 9L7 3L9 6A7 7 0 0 1 20 10H16A4 4 0 0 0 10 9L12 12ZM20 15L17 21L15 18A7 7 0 0 1 4 14H8A4 4 0 0 0 14 15L12 12Z",
      flowChartDocument: "M3 4H21V17C15 13 11 23 3 19Z",
      flowChartMultidocument: "M3 8H17V18C12 15 8 22 3 19Z|M6 5H20V15M9 2H23V12",
      flowChartMagneticDisk: "M4 6C4 2 20 2 20 6V18C20 22 4 22 4 18Z|M4 6C4 10 20 10 20 6M4 12C4 16 20 16 20 12",
      flowChartMagneticDrum: "M6 4H18C22 4 22 20 18 20H6C2 20 2 4 6 4Z|M18 4C14 4 14 20 18 20",
      flowChartMagneticTape: "M11 3A8 8 0 1 0 11 19H21V16H17A8 8 0 0 0 11 3Z",
      flowChartDelay: "M3 4H12C23 4 23 20 12 20H3Z",
      flowChartDisplay: "M2 12L7 5H16C24 5 24 19 16 19H7Z",
      flowChartOnlineStorage: "M6 4H21Q16 12 21 20H6Q0 12 6 4Z",
      flowChartOfflineStorage: "M3 4H21L12 20Z|M7 11H17",
      flowChartPunchedTape: "M3 5C10 10 14 1 21 5V19C14 15 10 24 3 19Z",
      flowChartSummingJunction: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0Z|M6 6L18 18M18 6L6 18",
      flowChartOr: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0Z|M3 12H21M12 3V21",
      noSmoking: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0Z|M6 6L18 18",
      actionButtonBackPrevious: "M3 3H21V21H3Z|M15 7L8 12L15 17Z",
      actionButtonBeginning: "M3 3H21V21H3Z|M16 7L10 12L16 17ZM7 7V17",
      actionButtonBlank: "M3 3H21V21H3Z",
      actionButtonDocument: "M3 3H21V21H3Z|M8 7H13L16 10V17H8ZM13 7V10H16",
      actionButtonEnd: "M3 3H21V21H3Z|M8 7L14 12L8 17ZM17 7V17",
      actionButtonForwardNext: "M3 3H21V21H3Z|M9 7L16 12L9 17Z",
      actionButtonHelp: "M3 3H21V21H3Z|M9 9C9 5 16 5 16 9C16 12 12 11 12 14M12 17H12.1",
      actionButtonHome: "M3 3H21V21H3Z|M7 11L12 7L17 11M9 10V17H15V10M12 14V17",
      actionButtonInformation: "M3 3H21V21H3Z|M12 7H12.1M12 10V17",
      actionButtonMovie: "M3 3H21V21H3Z|M7 9H17V17H7ZM7 9L10 6H18L17 9",
      actionButtonReturn: "M3 3H21V21H3Z|M8 12H14C18 12 18 17 14 17M8 12L11 9M8 12L11 15",
      actionButtonSound: "M3 3H21V21H3Z|M6 10H9L13 7V17L9 14H6ZM15 9Q19 12 15 15",
    };
    const curvedGalleryArrow = "M3 17Q4 9 14 8V4L21 10L14 16V12Q7 12 3 17Z";
    const curvedGalleryAngles = { curvedRightArrow: 0, curvedDownArrow: 90, curvedLeftArrow: 180, curvedUpArrow: 270 };

    let recentShapes = [];
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 编辑器成功插入后更新。
    function rememberShape(value, arrow) {
      recentShapes = [{ value, arrow }, ...recentShapes.filter(item =>
        item.value !== value || item.arrow !== arrow)].slice(0, 9);
    }

    const drawingTools = {
      bezier: ["曲线", "M2 19C6 2 17 22 22 5"],
      freehand: ["任意多边形", "M2 18L6 4L14 10L22 6L19 20Z"],
      scribble: ["自由曲线", "M2 19C4 8 19 1 14 9S4 23 11 18S23 8 21 15"],
    };
    function shapeGalleryIcon(option, arrow) {
      const tool = drawingTools[option.value];
      const entry = tool ? [option.value] : shapeGalleryPresets[option.value];
      if (!entry) return null;
      const [kind, route, connector, presetScale] = entry;
      const namespace = "http://www.w3.org/2000/svg";
      const icon = document.createElementNS(namespace, "svg");
      icon.classList.add("shape-gallery-icon");
      icon.setAttribute("aria-hidden", "true");
      icon.setAttribute("viewBox", "0 0 24 24");
      const paths = document.createElementNS(namespace, "g");
      icon.append(paths);
      function add(data, detail = false) {
        if (!data) return;
        const path = document.createElementNS(namespace, "path");
        path.setAttribute("d", data);
        if (detail) path.classList.add("gallery-detail");
        paths.append(path);
      }
      const outline = (points, close = true) => routePath(points, false) + (close ? " Z" : "");
      if (tool) {
        add(tool[1]);
      } else if (connector || kind === "lineInv") {
        const points = kind === "lineInv" ? [3, 21, 21, 3] : [3, 3, 21, 21];
        const previewRoute = route?.length > 1 ? [0.28, 0.58, 0.76].slice(0, route.length) : route ?? [];
        const { corners } = connectorCorners(kind === "lineInv" ? "line" : kind, points, previewRoute, 0);
        add(routePath(corners, kind.startsWith("curve")));
        function head([x, y], [a, b]) {
          const angle = Math.atan2(y - b, x - a) * 180 / Math.PI;
          add("M-6 -3L0 0L-6 3");
          paths.lastChild.setAttribute("transform", "translate(" + x + " " + y + ") rotate(" + angle + ")");
        }
        if (arrow === "end" || arrow === "both") head(corners.at(-1), corners.at(-2));
        if (arrow === "both") head(corners[0], corners[1]);
      } else if (Object.hasOwn(curvedGalleryAngles, kind)) {
        add(curvedGalleryArrow);
        paths.setAttribute("transform", `rotate(${curvedGalleryAngles[kind]} 12 12)`);
      } else if (galleryLineArt[kind]) {
        const [primary, detail] = galleryLineArt[kind].split("|");
        add(primary);
        add(detail, true);
      } else if (/^(?:accent(?:Border)?|border)?callout[123]$/i.test(kind)) {
        const variant = Number(kind.at(-1));
        const hasBorder = /border/i.test(kind);
        const hasAccent = /^accent/.test(kind);
        if (hasBorder) add("M4 3H21V13H4Z");
        else add("M10 5H21M10 10H18", true);
        add(["M3 8L8 21", "M3 8L2 15L7 21", "M3 8L1 12L3 17L8 21"][variant - 1]);
        if (hasAccent) add("M7 4V12", true);
      } else {
        const wide = /Arrow|^flowChart|[Rr]ibbon|[Ww]ave/.test(kind);
        const width = 72, height = wide ? 53 : 72;
        icon.setAttribute("viewBox", `0 0 ${width} ${height}`);
        const layout = shapeLayout({ kind, route, presetScale }, width, height);
        if (layout?.layers) {
          for (const layer of layout.layers) {
            if (layer.fill === "norm") add(layer.path);
            else if (layer.stroke) add(layer.path, true);
          }
        } else {
          const primary = layout?.strokePoints ?? shapeOutline(kind, width, height, layout);
          add(outline(primary, !layout?.openStroke));
          for (const contour of layout?.contours ?? []) add(outline(contour));
          for (const seam of layout?.seams ?? []) add(outline(seam, false), true);
        }
      }
      return icon;
    }

    function fitShapeGallery(choices) {
      // 以真实墨迹边界对齐，留白不受原始预设坐标或辅助线范围影响。
      const icons = Array.from(choices.querySelectorAll(".shape-gallery-icon"));
      const boxes = icons.map((icon) => icon.getBBox());
      icons.forEach((icon, index) => {
        const { x, y, width, height } = boxes[index];
        const extent = Math.max(width, height) * 24 / 17.5;
        if (extent > 0) icon.setAttribute("viewBox", [
          x + (width - extent) / 2, y + (height - extent) / 2, extent, extent,
        ].join(" "));
      });
      choices.dataset.fitted = "";
    }

    function installInsertMenus() {
      for (const button of editorRoot.querySelectorAll("[data-textbox-direction]"))
        button.onclick = action(() => {
          closeRibbonMenus();
          return insertTextBox(undefined, button.dataset.textboxDirection === "vertical");
        });
      for (const button of editorRoot.querySelectorAll("[data-insert-media]"))
        button.onclick = () => {
          closeRibbonMenus();
          openInsertFile(button.dataset.insertMedia);
        };
      $("insertSlideLink").onclick = $("insertSlideLinkTab").onclick = () => {
        closeRibbonMenus();
        showFormatInspector();
        setInspectorSection("effects");
        const controls = $("showActionEditor");
        controls.open = true;
        controls.querySelector("select:enabled")?.focus();
      };
      $("insertSlideFooter").onclick = () => {
        closeRibbonMenus();
        const field = $("insertPlaceholder");
        const footer = Array.from(field.options).find((option) => option.dataset.placeholderKind === "ftr");
        if (footer) setRibbonChoice(field, footer.value);
      };
      for (const button of editorRoot.querySelectorAll("[data-print-footer]")) {
        button.onclick = () => {
          closeRibbonMenus();
          setRibbonChoice($("editPrintFields"), button.dataset.printFooter);
        };
      }

      const grid = $("insertTableGrid");
      const cells = Array.from({ length: 80 }, (_, index) => {
        const rows = Math.floor(index / 10) + 1, cols = index % 10 + 1;
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute("aria-label", `${rows} 行 ${cols} 列`);
        function highlight() {
          $("insertTableSize").textContent = `${rows} 行 × ${cols} 列`;
          cells.forEach((cell, i) =>
            cell.toggleAttribute("data-highlight", Math.floor(i / 10) < rows && i % 10 < cols));
        }
        button.onpointerenter = button.onfocus = highlight;
        button.onclick = action(() => {
          closeRibbonMenus();
          return placeTable(rows, cols);
        });
        return button;
      });
      grid.replaceChildren(...cells);
      grid.addEventListener("keydown", (event) => {
        const step = { ArrowUp: -10, ArrowDown: 10, ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (step === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        cells[Math.max(0, Math.min(cells.length - 1, cells.indexOf(event.target) + step))]?.focus();
      });

      const chartFamilies = [
        ["柱状图", /^column(?!Line)/], ["折线图", /^line/], ["条形图", /^bar(?!OfPie)/],
        ["饼图", /^(pie|doughnut|barOfPie)/], ["面积图", /^area/], ["雷达图", /^radar/],
        ["组合图", /^columnLine/], ["股票图", /^stock/],
      ];
      const available = (field) => Array.from(field.options)
        .filter((option) => option.value && !option.disabled && !option.hidden);
      const optionButton = (field, option) => {
        const button = ribbonChoice(option.textContent, () => setRibbonChoice(field, option.value));
        button.dataset.optionValue = option.value;
        return button;
      };
      $("homeChartMenu").addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const field = $("insertChart");
        const options = available(field);
        const families = chartFamilies.map(([label, pattern], index) => {
          const button = ribbonChoice(label);
          button.setAttribute("popovertarget", "insertChartVariantMenu");
          button.dataset.chartFamily = String(index);
          const matches = options.filter((option) => pattern.test(option.value));
          button.dataset.chartOptions = matches.map((option) => option.value).join(" ");
          button.hidden = !matches.length;
          return button;
        });
        $("homeChartMenu").replaceChildren(...families, ...options
          .filter((option) => !chartFamilies.some(([, pattern]) => pattern.test(option.value)))
          .map((option) => optionButton(field, option)));
      });
      $("insertChartVariantMenu").addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const pattern = chartFamilies[Number(event.source?.dataset.chartFamily)]?.[1];
        if (!pattern) return;
        const field = $("insertChart");
        event.target.replaceChildren(...available(field).filter((option) => pattern.test(option.value))
          .map((option) => optionButton(field, option)));
      });
      $("insertPlaceholderMenu").addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const field = $("insertPlaceholder");
        event.target.replaceChildren(...available(field).map((option) => optionButton(field, option)));
      });
      $("homeShapeMenu").addEventListener("toggle", (event) => {
        const choices = $("homeShapeChoices");
        if (event.newState === "open" && !choices.hasAttribute("data-fitted")) fitShapeGallery(choices);
      });
      $("homeShapeMenu").addEventListener("beforetoggle", (event) => {
        if (event.newState !== "open") return;
        const choices = $("homeShapeChoices");
        const field = $("insertShape");
        const draw = (value, arrow, locked) => {
          if (drawingTools[value]) return beginFreeform(value, locked)();
          if (arrow) field.dataset.arrow = arrow;
          if (locked) field.dataset.locked = "true";
          setRibbonChoice(field, value);
        };
        function shapeButton(option, arrow, label = option.textContent) {
          const button = ribbonChoice(label, () => draw(option.value, arrow, false));
          button.dataset.optionValue = option.value + (arrow ? "-" + arrow : "");
          button.setAttribute("aria-label", label);
          button.dataset.hint = label;
          button.replaceChildren(shapeGalleryIcon(option, arrow));
          button.oncontextmenu = event => {
            event.preventDefault();
            const menu = $("shapeLockMenu");
            menu.replaceChildren(ribbonChoice("锁定绘图模式", () => draw(option.value, arrow, true)));
            menu.style.left = event.clientX + "px";
            menu.style.top = event.clientY + "px";
            menu.showPopover();
            menu.firstElementChild.focus({ preventScroll: true });
            const box = menu.getBoundingClientRect();
            menu.style.left = Math.max(0, Math.min(event.clientX, window.innerWidth - box.width - 4)) + "px";
            menu.style.top = Math.max(0, Math.min(event.clientY, window.innerHeight - box.height - 4)) + "px";
          };
          return button;
        }
        choices.querySelector("[data-recent]")?.remove();
        if (recentShapes.length) {
          const section = document.createElement("section");
          section.className = "shape-gallery-group";
          section.dataset.recent = "";
          const title = document.createElement("h4");
          title.textContent = "最近使用的形状";
          section.append(title);
          for (const { value, arrow } of recentShapes) {
            const option = drawingTools[value] ? new Option(drawingTools[value][0], value)
              : Array.from(field.options).find(o => o.value === value);
            if (option) section.append(shapeButton(option, arrow, "最近使用：" + option.textContent +
              (arrow === "both" ? " 双箭头" : arrow ? " 箭头" : "")));
          }
          choices.prepend(section);
          delete choices.dataset.fitted;
        }
        if (choices.querySelector("section:not([data-recent])")) return;
        const groups = new Map();
        for (const option of available(field)) {
          const kind = option.value;
          const manualCategory = option.parentElement.label;
          const category = kind === "lineInv" || /^(elbow|curve)[245]$/.test(kind) ? "其他线条" :
            manualCategory === "星形" || /(?:Ribbon|Wave|^star|^seal|irregularSeal|Scroll)/i.test(kind) ? "星与旗帜" :
            /^(?:plaque|bevel|gear)/.test(kind) ? "基本形状" :
            manualCategory && manualCategory !== "其他形状" ? manualCategory :
            /(?:^rect$|Rect$)/.test(kind) ? "矩形" :
            /^math/.test(kind) ? "公式形状" :
            /^actionButton/.test(kind) ? "动作按钮" :
            /ArrowCallout/.test(kind) ? "块箭头" :
            /callout/i.test(kind) ? "标注" :
            /Arrow/.test(kind) ? "块箭头" :
            /^(?:chart|cornerTabs|squareTabs)/i.test(kind)
              ? "装饰与符号" : "基本形状";
          if (!groups.has(category)) groups.set(category, []);
          const family = { line: "直线", elbow3: "肘形连接符", curve3: "曲线连接符" }[kind];
          groups.get(category).push(shapeButton(option, undefined, family ?? option.textContent));
          if (family) {
            groups.get(category).push(shapeButton(option, "end", family + "箭头"),
              shapeButton(option, "both", family + "双箭头"));
          }
        }
        const order = ["连线", "矩形", "基本形状", "块箭头", "公式形状", "流程图", "星与旗帜", "标注", "动作按钮", "装饰与符号", "其他线条"];
        for (const [kind, [title]] of Object.entries(drawingTools))
          groups.get("连线").push(shapeButton(new Option(title, kind)));
        const basic = ["ellipse", "triangle", "rtTriangle", "parallelogram", "trapezoid", "diamond",
          "pentagon", "hexagon", "heptagon", "octagon", "decagon", "dodecagon"];
        const basicOrder = (button) => {
          const index = basic.indexOf(button.dataset.optionValue);
          return index < 0 ? basic.length : index;
        };
        for (const [name, buttons] of [...groups].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))) {
          if (name === "基本形状") buttons.sort((a, b) => basicOrder(a) - basicOrder(b));
          if (name === "矩形") {
            const rects = ["rect", "roundRect", "snip1Rect", "snip2SameRect", "snip2DiagRect", "snipRoundRect", "round1Rect", "round2SameRect", "round2DiagRect"];
            buttons.sort((a, b) => rects.indexOf(a.dataset.optionValue) - rects.indexOf(b.dataset.optionValue));
          }
          if (name === "连线") {
            const families = ["line", "elbow3", "curve3", "bezier", "freehand", "scribble"];
            const rank = button => {
              const i = families.indexOf(button.dataset.optionValue.split("-")[0]);
              return i < 0 ? families.length : i;
            };
            buttons.sort((a, b) => rank(a) - rank(b));
          }
          const section = document.createElement("section");
          section.className = "shape-gallery-group";
          const title = document.createElement("h4");
          title.textContent = name === "连线" ? "线条" : name;
          section.append(title, ...buttons);
          choices.append(section);
        }
      });
    }

    function moveSelectionMarker(group, animate) {
      const active = group.querySelector('button[aria-pressed="true"]');
      if (!active?.offsetWidth) return;
      const marker = group.firstElementChild;
      const width = group.classList.contains("inspector-categories") ? active.offsetWidth * .5 : active.offsetWidth;
      const offset = active.offsetLeft + (active.offsetWidth - width) / 2;
      const target = `translateX(${offset}px) scaleX(${width})`;
      if (marker.style.transform === target) return;
      const before = marker.style.transform && getComputedStyle(marker).transform;
      for (const animation of marker.getAnimations()) animation.cancel();
      marker.style.transform = target;
      if (before && animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        marker.animate([{ transform: before }, { transform: target }],
          { duration: 140, easing: "cubic-bezier(.2,.75,.25,1)" });
    }

    function setInspectorSection(section) {
      const sections = $("inspectorSections");
      const text = section === "text";
      $("inspectorBody").scrollTop = 0;
      sections.querySelector(".inspector-categories").hidden = text;
      for (const button of sections.querySelectorAll("[data-inspector-kind]"))
        button.setAttribute("aria-pressed", String(button.dataset.inspectorKind === (text ? "text" : "shape")));
      for (const item of sections.querySelectorAll("[data-inspector-section]"))
        item.hidden = item.dataset.inspectorSection !== section;
      for (const button of sections.querySelectorAll("[data-inspector-panel]"))
        button.setAttribute("aria-pressed", String(button.dataset.inspectorPanel === section));
      for (const group of sections.querySelectorAll(".inspector-tabs, .inspector-categories"))
        moveSelectionMarker(group, true);
      objectEffects.refresh();
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器调用。
    function installInspector() {
      $("inspectorHeader").hidden = $("inspectorSections").hidden = false;
      for (const id of ["objectHeading", "selection", "editDate", "edit", "rangeEditor", "runEditor", "textConflicts", "commit", "colorEditor"])
        $("inspectorText").append($(id));
      for (const id of ["paintEditor", "pictureAppearanceEditor", "chartEditor", "chartStyleEditor", "tableEditor", "tableDrafts", "arrowEditor"])
        $("inspectorPaint").append($(id));
      for (const id of ["mediaPlaybackEditor", "showActionEditor"])
        $("inspectorEffects").append($(id));
      for (const id of ["resetPlaceholderFrame", "cropEditor", "connectionEditor"])
        $("inspectorFrame").append($(id));
      $("closeInspector").onclick = () => {
        setInspectorOpen(false);
        if (document.activeElement.matches(canvasTextField)) return;
        const trigger = [$("selectionProperties"), $("toggleInspector"), $("canvas")]
          .find((node) => node.getClientRects().length);
        trigger?.focus({ preventScroll: true });
      };
      const sections = $("inspectorSections");
      const body = document.createElement("div");
      body.id = "inspectorBody";
      const remaining = [...$("inspector").children].filter((node) =>
        node !== $("inspectorHeader") && node !== sections);
      body.append(...sections.querySelectorAll("[data-inspector-section]"), ...remaining);
      sections.append(body);
      sections.addEventListener("click", (event) => {
        const button = event.target.closest("button");
        if (button?.dataset.inspectorKind) setInspectorSection(button.dataset.inspectorKind === "text" ? "text" : "paint");
        if (button?.dataset.inspectorPanel) setInspectorSection(button.dataset.inspectorPanel);
      });
      setInspectorSection("paint");
      const observer = new ResizeObserver(entries => {
        for (const { target } of entries) moveSelectionMarker(target, false);
      });
      for (const group of sections.querySelectorAll(".inspector-tabs, .inspector-categories"))
        observer.observe(group);
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由编辑器调用。
    function updateInspectorSelection(shape) {
      const sections = $("inspectorSections");
      const isTable = !!shape?.cell;
      if (!isTable) $("tableFrameControls")?.remove();
      if (!$("inspector").hasAttribute("data-animation-pane"))
        $("inspectorHeader").querySelector("h2").textContent = "设置形状格式";
      if (sections.hasAttribute("data-table-inspector") !== isTable) {
        sections.toggleAttribute("data-table-inspector",isTable);
        sections.querySelector('[data-inspector-panel="effects"]').hidden = isTable;
        setInspectorSection("paint");
      }
      $("inspectorPaint").querySelector("#inspectorPaintEmpty")?.remove();
      objectEffects.refresh();
      $("inspectorFrame").querySelector("#inspectorFrameForm")?.remove();
      if (!shape?.geometry && !shape?.table && !shape?.cell && !shape?.chart) {
        const empty = document.createElement("p");
        empty.id = "inspectorPaintEmpty";
        empty.textContent = shape ? "此对象的外观随文稿样式。可在「文本」中调整文字。" : "请选择幻灯片上的对象";
        $("inspectorPaint").prepend(empty);
      }
      scheduleSelectionTools();
    }
