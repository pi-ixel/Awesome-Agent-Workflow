import { Context } from "cordis";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { installDesktopFoundation } from "../../../src/bootstrap/foundation.ts";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import { createConfigurationScope } from "../../../src/plugins/configuration/storage/records.ts";
import * as workbenchPlugin from "../../../src/plugins/workbench/index.ts";
import { defaults } from "../../../src/plugins/workbench/shortcuts/catalog.ts";
import {
  createShortcuts,
  readOverrides,
} from "../../../src/plugins/workbench/shortcuts/registry.ts";
import {
  matchesShortcut,
  validKey,
} from "../../../src/plugins/workbench/shortcuts/keyboard.ts";
import { WorkbenchContext } from "../../../src/plugins/workbench/ui/bindings/react.ts";
import { ShortcutSettings } from "../../../src/plugins/workbench/ui/ShortcutSettings.tsx";
import { CodeIntelligenceSettings } from "../../../src/plugins/workbench/ui/CodeIntelligenceSettings.tsx";
import { projectFind } from "../../../src/plugins/documents/search/projectFind.ts";
import { EditorSettings } from "../../../src/plugins/workbench/ui/EditorSettings.tsx";
import { SidebarToggle } from "../../../src/plugins/workbench/ui/SidebarToggle.tsx";

describe("工作台快捷键", () => {
  it("仅对有效按键迁移，保留清除、已卸载插件和其他配置", () => {
    expect(
      defaults
        .flatMap((action) => action.defaults)
        .filter((key) => !validKey(key)),
    ).toEqual([]);
    expect(
      readOverrides({
        "editor.save": "Ctrl+S",
        "editor.redo": [],
        "extension.open": ["F8", "F8"],
        "tree.rename": ["Alt+F4"],
        "chat.submit": ["Meta+R"],
      }),
    ).toEqual({
      "editor.save": ["Ctrl+S"],
      "editor.redo": [],
      "extension.open": ["F8"],
    });
    let value = JSON.stringify({
      other: 1,
      shortcutOverrides: { "extension.open": "F8" },
    });
    const make = () =>
      createShortcuts(
        createConfigurationScope(
          {
            getItem: () => value,
            setItem: (_, next) => {
              value = next;
            },
          },
          "test",
          new Set(["shortcutOverrides"]),
        ),
        () => {},
      );
    const first = make();
    first.service.enable("editor.save", "editor.undo");
    first.service.update("editor.save", ["Ctrl+S", "Ctrl+Alt+S"]);
    first.service.update("editor.undo", []);
    first.dispose();
    const second = make();
    expect(second.service.getSnapshot().actions).toEqual([]);
    expect(second.service.keys("editor.save")).toEqual([]);
    second.service.enable("global.settings");
    // 自定义按键优先于升级后的新默认值，即使编辑器还没有挂载。
    expect(second.service.keys("global.settings")).toEqual([]);
    second.service.update("global.settings", ["F9"]);
    expect(
      second.service
        .conflicts("global.settings", ["Ctrl+Alt+S"])
        .map((a) => a.id),
    ).toEqual(["editor.save"]);
    const release = second.service.enable("editor.save", "editor.undo");
    const other = second.service.enable("editor.save");
    const unregister = second.service.register({
      id: "extension.open",
      title: "扩展",
      scope: "global",
      defaults: [],
    });
    expect(second.service.label("editor.save")).toBe("Ctrl+S / Ctrl+Alt+S");
    expect(second.service.keys("editor.undo")).toEqual([]);
    expect(second.service.keys("extension.open")).toEqual(["F8"]);
    const detach = second.attach(window);
    const handler = vi.fn(() => true);
    second.service.bind("extension.open", handler);
    fireEvent.keyDown(window, { key: "F8" });
    unregister();
    fireEvent.keyDown(window, { key: "F8" });
    expect(handler).toHaveBeenCalledTimes(1);
    detach();
    release();
    release();
    expect(second.service.keys("editor.save")).toContain("Ctrl+Alt+S");
    other();
    expect(second.service.keys("editor.save")).toEqual([]);
    expect(JSON.parse(value)).toMatchObject({
      other: 1,
      shortcutOverrides: {
        "extension.open": ["F8"],
        "editor.undo": [],
        "editor.save": ["Ctrl+S", "Ctrl+Alt+S"],
      },
    });
    second.dispose();
  });
  it("同键不同域、替换冲突、恢复，屏蔽输入法和终端", () => {
    let value: string | null = null;
    const registry = createShortcuts(
      createConfigurationScope(
        {
          getItem: () => value,
          setItem: (_, next) => {
            value = next;
          },
        },
        "test",
      ),
      () => {},
    );
    const s = registry.service;
    s.enable(
      "editor.nextProblem",
      "tree.rename",
      "global.shortcuts",
      "editor.find",
    );
    expect(
      defaults.some((a) =>
        ["editor.addToChat", "editor.saveAll"].includes(a.id),
      ),
    ).toBe(false);
    const enter = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true });
    expect(matchesShortcut(undefined, "editor.splitLine", enter)).toBe(true);
    expect(matchesShortcut(s, "editor.splitLine", enter)).toBe(false);
    const release = s.enable("editor.splitLine");
    expect(matchesShortcut(s, "editor.splitLine", enter)).toBe(true);
    expect(
      matchesShortcut(
        s,
        "editor.splitLine",
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          isComposing: true,
        }),
      ),
    ).toBe(false);
    s.update("editor.splitLine", ["F9"]);
    expect(matchesShortcut(s, "editor.splitLine", enter)).toBe(false);
    release();
    const detach = registry.attach(window);
    const editor = vi.fn(() => true),
      tree = vi.fn(() => true),
      global = vi.fn(() => true);
    s.bind("editor.nextProblem", editor);
    s.bind("tree.rename", tree);
    s.bind("global.shortcuts", global);
    const target = document.createElement("div");
    document.body.append(target);
    try {
      target.dataset.shortcutScope = "editor";
      expect(fireEvent.keyDown(target, { key: "F2" })).toBe(false);
      fireEvent.compositionStart(target);
      fireEvent.keyDown(target, { key: "F2" });
      fireEvent.compositionEnd(target);
      fireEvent.keyDown(target, { key: "F2", keyCode: 229 });
      fireEvent.keyDown(target, { key: "F2", isComposing: true });
      target.dataset.shortcutScope = "tree";
      fireEvent.keyDown(target, { key: "F2" });
      expect(editor).toHaveBeenCalledTimes(1);
      expect(tree).toHaveBeenCalledTimes(1);
      expect(s.conflicts("editor.nextProblem", ["F2"])).toEqual([]);
      expect(() => s.update("global.shortcuts", ["F2"])).toThrow("冲突");
      s.update("global.shortcuts", ["F2"], true);
      expect(s.keys("tree.rename")).toEqual([]);
      expect(s.keys("editor.nextProblem")).toEqual([]);
      fireEvent.keyDown(target, { key: "F2" });
      target.dataset.shortcutScope = "terminal";
      fireEvent.keyDown(target, { key: "F2" });
      expect(global).toHaveBeenCalledTimes(1);
      expect(() => s.update("editor.find", ["Alt+F4"])).toThrow("保留");
      s.reset();
      expect(s.keys("tree.rename")).toEqual(["F2"]);
    } finally {
      target.remove();
      detach();
      registry.dispose();
    }
  });
  it("编辑器先分发项目搜索，保留重绑、输入法、弹窗及终端边界", () => {
    let value: string | null = null;
    const registry = createShortcuts(
      createConfigurationScope(
        {
          getItem: () => value,
          setItem: (_, next) => {
            value = next;
          },
        },
        "test",
      ),
      () => {},
    );
    const s = registry.service;
    s.enable("global.projectSearch", "editor.find");
    const project = vi.fn(() => true);
    const local = vi.fn(() => true);
    const consumed = vi.fn((e: KeyboardEvent) => e.preventDefault());
    const target = document.createElement("div");
    target.dataset.shortcutScope = "editor";
    target.contentEditable = "true";
    target.addEventListener("keydown", consumed);
    document.body.append(target);
    const detach = registry.attach(window);
    const key = { ctrlKey: true, shiftKey: true, key: "f", code: "KeyF" };
    try {
      const unbind = s.bind("global.projectSearch", project);
      s.bind("editor.find", local);
      fireEvent.keyDown(target, key);
      fireEvent.keyDown(target, { ...key, key: "F" });
      fireEvent.keyDown(target, { ...key, shiftKey: false });
      expect(project).toHaveBeenCalledTimes(2);
      expect(local).toHaveBeenCalledTimes(1);
      expect(consumed).not.toHaveBeenCalled();
      fireEvent.keyDown(target, { ...key, isComposing: true });
      fireEvent.keyDown(target, { ...key, keyCode: 229 });
      target.setAttribute("role", "dialog");
      fireEvent.keyDown(target, key);
      target.removeAttribute("role");
      target.dataset.shortcutScope = "terminal";
      fireEvent.keyDown(target, key);
      target.dataset.shortcutScope = "editor";
      target.dataset.browserViewport = "";
      fireEvent.keyDown(target, key);
      delete target.dataset.browserViewport;
      const bar = document.createElement("div");
      bar.setAttribute("role", "dialog");
      bar.dataset.fileFind = "";
      const input = document.createElement("input");
      bar.append(input);
      target.append(bar);
      fireEvent.keyDown(input, key);
      expect(project).toHaveBeenCalledTimes(3);
      fireEvent.keyDown(input, { ...key, shiftKey: false });
      expect(local).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(input, { ...key, isComposing: true });
      target.setAttribute("role", "dialog");
      fireEvent.keyDown(input, key);
      target.removeAttribute("role");
      expect(project).toHaveBeenCalledTimes(3);
      s.update("global.projectSearch", ["Ctrl+Shift+J"]);
      fireEvent.keyDown(input, key);
      fireEvent.keyDown(target, key);
      expect(project).toHaveBeenCalledTimes(3);
      const custom = { ...key, key: "j", code: "KeyJ" };
      fireEvent.keyDown(target, custom);
      fireEvent.keyDown(input, custom);
      expect(project).toHaveBeenCalledTimes(5);
      s.update("global.projectSearch", undefined);
      fireEvent.keyDown(target, { ...key, key: "А", code: "KeyF" });
      expect(project).toHaveBeenCalledTimes(6);
      s.update("global.projectSearch", []);
      fireEvent.keyDown(target, { ...key, key: "А", code: "KeyF" });
      expect(project).toHaveBeenCalledTimes(6);
      unbind();
      consumed.mockClear();
      fireEvent.keyDown(target, custom);
      expect(consumed).toHaveBeenCalledTimes(1);
      expect(project).toHaveBeenCalledTimes(6);
    } finally {
      target.remove();
      detach();
      registry.dispose();
    }
  });
  it("全局动作让既有项目搜索、默认与自定义听写、输入框及终端优先", () => {
    let value = JSON.stringify({
      shortcutOverrides: {
        "global.settings": [
          "Ctrl+Shift+F",
          "Ctrl+Shift+D",
          "Ctrl+Alt+M",
          "Ctrl+Z",
        ],
      },
    });
    const owner = createShortcuts(
      createConfigurationScope(
        {
          getItem: () => value,
          setItem: (_, next) => {
            value = next;
          },
        },
        "test",
      ),
      () => {},
    );
    const s = owner.service;
    s.enable("global.settings");
    const global = vi.fn(() => true);
    s.bind("global.settings", global);
    const release = owner.attach(window);
    const search = vi.fn(),
      voice = vi.fn();
    let voiceKey = "d";
    const legacy = (e: KeyboardEvent) => {
      if (projectFind(e)) search();
      else if (
        e.ctrlKey &&
        e.key === voiceKey &&
        (voiceKey === "d" ? e.shiftKey : e.altKey)
      )
        voice();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", legacy, true);
    const { container, unmount } = render(
      <>
        <input />
        <textarea />
        <div contentEditable />
        <div className="xterm" />
      </>,
    );
    try {
      expect(() => s.update("global.settings", ["Ctrl+Shift+F"], true)).toThrow(
        "项目全文搜索",
      );
      fireEvent.keyDown(document.body, {
        key: "f",
        ctrlKey: true,
        shiftKey: true,
      });
      fireEvent.keyDown(document.body, {
        key: "d",
        ctrlKey: true,
        shiftKey: true,
      });
      voiceKey = "m";
      fireEvent.keyDown(document.body, {
        key: "m",
        ctrlKey: true,
        altKey: true,
      });
      expect(search).toHaveBeenCalledTimes(1);
      expect(voice).toHaveBeenCalledTimes(2);
      for (const input of container.querySelectorAll(
        "input,textarea,[contenteditable]",
      )) {
        expect(fireEvent.keyDown(input, { key: "z", ctrlKey: true })).toBe(
          true,
        );
      }
      expect(global).not.toHaveBeenCalled();
      const term = vi.fn(() => true);
      s.register({
        id: "terminal.focus",
        title: "终端操作",
        scope: "terminal",
        defaults: ["F8"],
      });
      s.bind("terminal.focus", term);
      expect(s.conflicts("global.settings", ["F8"])).toEqual([]);
      s.update("global.settings", ["F8"], true);
      expect(s.conflicts("terminal.focus", ["F8"])).toEqual([]);
      expect(s.keys("terminal.focus")).toEqual(["F8"]);
      fireEvent.keyDown(container.querySelector(".xterm")!, { key: "F8" });
      expect(term).toHaveBeenCalledOnce();
      expect(global).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: "F8" });
      expect(global).toHaveBeenCalledOnce();
    } finally {
      unmount();
      window.removeEventListener("keydown", legacy, true);
      release();
      owner.dispose();
    }
  });
  it("导航动作尚未接入时仍可展开原有按键说明", () => {
    const ui = render(<CodeIntelligenceSettings />);
    try {
      fireEvent.click(screen.getByRole("button", { name: "全部快捷键" }));
      expect(screen.getByText("Ctrl + Shift + F")).toBeInTheDocument();
      expect(screen.getByText("Ctrl + F12")).toBeInTheDocument();
    } finally {
      ui.unmount();
    }
  });
  it("真实插件打开设置、分组筛选、重绑后触发侧栏并同步提示，卸载后释放", async () => {
    const context = new Context();
    try {
      await installDesktopFoundation(context);
      await context.plugin(workbenchPlugin, {
        appearanceRoot: document.documentElement,
      });
      await workbenchPlugin.installWorkbench(context);
      const wb = context.workbench;
      const ui = render(
        <WorkbenchContext.Provider value={wb}>
          <SidebarToggle collapsed={false} />
          <EditorSettings />
          <ShortcutSettings active />
        </WorkbenchContext.Provider>,
      );
      try {
        expect(wb.getSnapshot().settings.map((tab) => tab.id)).not.toContain(
          "editor",
        );
        expect(
          wb.getSnapshot().settingsReset.map((tab) => tab.id),
        ).not.toContain("editor");
        expect(screen.queryByLabelText("本地自动保存")).not.toBeInTheDocument();
        let release: (() => void) | undefined;
        act(() => {
          release = wb.editorPreferences?.enable("autoSave");
        });
        expect(wb.getSnapshot().settings.map((tab) => tab.id)).toContain(
          "editor",
        );
        expect(screen.queryByLabelText("代码字体")).not.toBeInTheDocument();
        expect(screen.queryByRole("tab", { name: "代码智能" })).toBeNull();
        expect(screen.getByLabelText("本地代码导航与全文搜索")).toBeVisible();
        expect(screen.queryByText("语言支持")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "管理索引" }));
        expect(screen.getByText("语言支持")).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: "收起索引设置" }));
        fireEvent.click(screen.getByLabelText("本地自动保存"));
        expect(wb.editorPreferences?.read().autoSave).toBe(false);
        const advanced = screen.getByRole("button", { name: "展开高级设置" });
        expect(screen.queryByText("高级")).toBeNull();
        expect(advanced).toHaveTextContent(/^高级设置$/);
        expect(advanced).toHaveAttribute("aria-expanded", "false");
        expect(advanced.querySelector("svg")).toBeTruthy();
        fireEvent.click(advanced);
        expect(advanced).toHaveAttribute("aria-expanded", "true");
        const delay = screen.getByLabelText("自动保存延迟（毫秒）");
        fireEvent.change(delay, { target: { value: "1700" } });
        fireEvent.blur(delay);
        expect(wb.editorPreferences?.read().autoSaveDelayMs).toBe(1700);
        fireEvent.click(screen.getByRole("button", { name: "收起高级设置" }));
        expect(screen.queryByLabelText("自动保存延迟（毫秒）")).toBeNull();
        expect(advanced).toHaveAttribute("aria-expanded", "false");
        act(() => {
          release?.();
        });
        expect(wb.getSnapshot().settings.map((tab) => tab.id)).not.toContain(
          "editor",
        );
        expect(screen.queryByLabelText("本地自动保存")).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: ",", ctrlKey: true, altKey: true });
        expect(wb.navigation.getState().settingsInitialTab).toBe("shortcuts");
        expect(screen.queryByText("重命名")).not.toBeInTheDocument();
        expect(screen.queryByText("主动补全")).not.toBeInTheDocument();
        expect(screen.queryByText("行内修改")).not.toBeInTheDocument();
        act(() => {
          wb.shortcuts?.enable(
            "tree.rename",
            "editor.nextProblem",
            "global.projectSearch",
            "editor.undo",
            "editor.definition",
          );
        });
        const filter = (name: string) => screen.getByRole("button", { name });
        expect(filter("全部")).toHaveAttribute("aria-pressed", "true");
        expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
        expect(screen.queryByText("按键搜索")).not.toBeInTheDocument();
        expect(screen.queryByText("常用")).not.toBeInTheDocument();
        expect(screen.queryByText("文件树或文件")).not.toBeInTheDocument();
        const summaries = () =>
          [...ui.container.querySelectorAll("summary")].map(
            (s) => s.textContent,
          );
        expect(summaries()).toEqual([
          "编辑",
          "查找",
          "导航",
          "代码",
          "文件",
          "工作台",
        ]);
        let releaseAgent: (() => void) | undefined;
        act(() => {
          releaseAgent = wb.shortcuts?.register({
            id: "chat.test",
            title: "测试会话操作",
            scope: "chat",
            defaults: [],
          });
        });
        expect(summaries()).toEqual([
          "编辑",
          "查找",
          "导航",
          "代码",
          "文件",
          "Agent",
          "工作台",
        ]);
        act(() => releaseAgent?.());
        expect(screen.queryByText("Agent")).toBeNull();
        const search = screen.getByText("查找");
        const projectSearch = screen.getByLabelText("编辑快捷键 项目全文搜索");
        expect(projectSearch).toBeVisible();
        fireEvent.click(search);
        expect(projectSearch).not.toBeVisible();
        expect(screen.getByText("下一个问题")).toBeVisible();
        fireEvent.click(search);
        expect(projectSearch).toBeVisible();
        act(() => wb.shortcuts?.open("代码导航"));
        expect(summaries()[0]).toBe("导航");
        fireEvent.click(filter("已修改"));
        expect(screen.queryByText("下一个问题")).not.toBeInTheDocument();
        act(() => wb.shortcuts?.update("editor.nextProblem", []));
        expect(screen.getByText("下一个问题")).toBeVisible();
        fireEvent.click(screen.getByLabelText("编辑快捷键 下一个问题"));
        fireEvent.click(filter("恢复默认"));
        fireEvent.click(filter("保存"));
        expect(screen.queryByText("下一个问题")).not.toBeInTheDocument();
        expect(wb.shortcuts?.keys("editor.nextProblem")).toEqual(["F2"]);
        fireEvent.click(filter("全部"));
        expect(screen.getByText("重命名")).toBeInTheDocument();
        expect(screen.getByText("下一个问题")).toBeInTheDocument();
        const toggle = screen.getByRole("button", { name: "展开/收起侧边栏" });
        fireEvent.contextMenu(toggle);
        fireEvent.click(screen.getByLabelText("编辑快捷键 展开/收起侧边栏"));
        fireEvent.keyDown(screen.getByLabelText("录入快捷键 展开/收起侧边栏"), {
          key: "F8",
        });
        fireEvent.click(screen.getByRole("button", { name: "保存" }));
        expect(toggle).toHaveAttribute("data-hint", "展开/收起侧边栏 · F8");
        act(() => wb.navigation.getState().closeOverlay());
        const before = wb.navigation.getState().sidebarCollapsed;
        fireEvent.keyDown(window, { key: "F8" });
        expect(wb.navigation.getState().sidebarCollapsed).toBe(!before);
        act(() => wb.shortcuts?.update("global.settings", ["F9"]));
        fireEvent.keyDown(window, { key: "F9" });
        expect(wb.navigation.getState().settingsInitialTab).toBe("general");
      } finally {
        ui.unmount();
      }
    } finally {
      await context.fiber.dispose();
      window.localStorage.removeItem(desktopSettingsKey);
    }
    expect(fireEvent.keyDown(window, { key: "F8" })).toBe(true);
  });
});
