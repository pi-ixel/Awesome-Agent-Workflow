import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 启动器小窗是纯静态 HTML + 普通 `<script>`，没有构建期检查，也没有组件测试
 * 能覆盖到它。用 jsdom 验证图标、键盘选中态、设置和贴边工具的排序。
 * 需要真实布局的拖动、滚动和动画交互在 launcherModes.pw.ts 中验证。
 *
 * 测试直接执行页面的展示脚本。通过模拟 `window.launcher` 来验证界面和宿主之间的调用。
 */
// jsdom 下 import.meta.url 不是 file://，按工作目录定位（vitest 从 desktop 根跑）。
const read = (name: string) =>
  readFileSync(join(process.cwd(), "public", "launcher", name), "utf8");

type Entry = {
  id: string;
  name: string;
  description?: string;
  keywords?: string[];
  icon?: string;
  glyph?: string;
  tone?: number;
  source?: string;
  recent?: number;
  pinned?: boolean;
  pinOrder?: number;
  dockOrder?: number;
};

const entries: Entry[] = [
  {
    id: "personal:json-format",
    name: "JSON 格式化",
    keywords: ["json"],
    glyph: "J",
    tone: 0,
    source: "personal",
    icon: "tool",
    recent: 3,
    pinned: true,
    pinOrder: 0,
  },
  {
    id: "personal:regex-lab",
    name: "正则试验台",
    keywords: ["regex"],
    glyph: "正",
    tone: 1,
    source: "personal",
    icon: "tool",
    recent: 2,
    pinned: false,
    pinOrder: -1,
  },
  {
    id: "builtin:tools",
    name: "工具中心",
    keywords: ["工具"],
    icon: "library",
    source: "builtin",
    recent: 0,
    pinned: true,
    pinOrder: 1,
  },
];

type EdgePayload = {
  enabled: boolean;
  side: "left" | "right" | "top" | "bottom";
  monitor?: string;
  position?: number;
  length?: number;
  opacity?: number;
  showNames?: boolean;
  columns?: number;
  rows?: number;
};

const defaultEdge = {
  enabled: true,
  side: "right",
  position: 50,
  length: 160,
  opacity: 88,
  showNames: false,
} as const;

type LauncherEntriesResult = {
  entries: Entry[];
  signedIn: boolean;
  theme?: "dark" | "warm";
  surface?: "center" | "edge";
  openSettings?: boolean;
  edgeSupported?: boolean;
  edge?: EdgePayload;
  shortcut: string;
  shortcutReady: boolean;
};

function boot(options?: {
  surface?: "center" | "edge";
  theme?: "dark" | "warm";
  edgeSupported?: boolean;
  edge?: EdgePayload;
}) {
  delete document.documentElement.dataset.surface;
  document.documentElement.dataset.theme = "dark";
  const html = read("index.html");
  document.body.innerHTML = html
    .slice(html.indexOf("<body>") + 6, html.indexOf("</body>"))
    .replace(/<script[\s\S]*?<\/script>/g, "");
  let wake = () => {};
  let resolveOpen = () => {};
  let shortcutPressed: (value: string) => void = () => {};
  const launcher = {
    entries: vi.fn((): Promise<LauncherEntriesResult> =>
      Promise.resolve({
        entries,
        signedIn: true,
        theme: options?.theme ?? "dark",
        surface: options?.surface ?? "center",
        edgeSupported: options?.edgeSupported ?? false,
        edge: options?.edge,
        shortcut: "Alt+Space",
        shortcutReady: true,
      }),
    ),
    // 默认永不 resolve：用来观察"打开中"的中间态。
    open: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveOpen = resolve;
        }),
    ),
    hide: vi.fn(() => Promise.resolve()),
    pin: vi.fn(async () => {}),
    shortcut: vi.fn(() =>
      Promise.resolve({ shortcut: "Alt+Space", shortcutReady: true }),
    ),
    configureEdge: vi.fn((edge: EdgePayload) =>
      Promise.resolve({
        edge,
        shortcut: "Alt+Space",
        shortcutReady: !edge.enabled,
      }),
    ),
    showCenter: vi.fn(() => Promise.resolve()),
    saveOrder: vi.fn(async () => {}),
    sorting: vi.fn(async () => {}),
    capture: vi.fn((active: boolean) => Promise.resolve(active)),
    onShortcutPressed: (callback: (value: string) => void) => {
      shortcutPressed = callback;
    },
    onRefresh: (callback: () => void) => {
      wake = callback;
    },
  };
  (window as unknown as { launcher: typeof launcher }).launcher = launcher;
  // 启动器是普通 <script>，测试必须原样执行它（没有可 import 的模块形态）。
  const scripts = [
    read("dock.js"),
    read("display-map.js"),
    read("launcher.js"),
  ].join("\n");
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- 执行被测静态脚本
  const run = new Function(scripts) as () => void;
  run();
  return {
    launcher,
    wake: () => wake(),
    finishOpen: () => resolveOpen(),
    pressShortcut: (value: string) => shortcutPressed(value),
  };
}

const items = () => [
  ...document.querySelectorAll<HTMLElement>("#results .item"),
];

/** 首屏只按列数显示最近使用（jsdom 无布局，列数为 1），切到"全部功能"才铺满。 */
async function showAll() {
  await vi.waitFor(() => expect(items().length).toBeGreaterThan(0));
  document.getElementById("all")!.click();
  await vi.waitFor(() => expect(items()).toHaveLength(3));
}

it("renders a per-tool glyph and tone, and marks the keyboard cursor", async () => {
  boot();
  await vi.waitFor(() => expect(items().length).toBeGreaterThan(0));

  // 内置功能继续用矢量图标、没有字形（切到"全部功能"后固定区会隐藏，所以先查）。
  const builtin = document.querySelector<HTMLElement>(
    '#pinned .item[data-id="builtin:tools"] .item-mark',
  );
  expect(builtin).not.toBeNull();
  expect(builtin!.querySelector("svg")).not.toBeNull();
  expect(builtin!.querySelector(".item-glyph")).toBeNull();

  await showAll();

  const [first, second] = items();
  // 两个个人工具字形不同——之前所有工具共用同一个 `< >` 图标。
  expect(first!.querySelector(".item-glyph")?.textContent).toBe("J");
  expect(second!.querySelector(".item-glyph")?.textContent).toBe("正");
  expect(first!.querySelector<HTMLElement>(".item-mark")?.dataset.tone).toBe(
    "0",
  );
  expect(second!.querySelector<HTMLElement>(".item-mark")?.dataset.tone).toBe(
    "1",
  );

  // 键盘光标：默认落在第一个，焦点切换时跟着走。
  expect(first!.getAttribute("aria-current")).toBe("true");
  second!.focus();
  expect(second!.getAttribute("aria-current")).toBe("true");
  expect(first!.getAttribute("aria-current")).toBe("false");
});

it("keeps the settings page and the accelerator draft across a hide/show cycle", async () => {
  const { launcher, wake, finishOpen } = boot();
  finishOpen();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());

  document.getElementById("settings-open")!.click();
  const settings = document.getElementById("settings")!;
  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;
  expect(settings.hidden).toBe(false);

  accelerator.value = "Ctrl+Alt+K";
  accelerator.dispatchEvent(new Event("input"));

  // 失焦隐藏后再唤起 = refresh(reset = true)。设置页与草稿都必须还在。
  wake();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalledTimes(2));
  expect(settings.hidden).toBe(false);
  expect(accelerator.value).toBe("Ctrl+Alt+K");
});

it("only enters shortcut capture while the recording field is focused", async () => {
  const { launcher } = boot();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;

  document.getElementById("settings-open")!.click();
  // 打开设置页 ≠ 开始录制：热键仍然生效，用户可以用它把这个面板收回。
  expect(document.activeElement).not.toBe(accelerator);
  expect(launcher.capture).not.toHaveBeenCalledWith(true);

  // 录制时由宿主把当前快捷键送回输入框。
  accelerator.focus();
  await vi.waitFor(() =>
    expect(launcher.capture).toHaveBeenLastCalledWith(true),
  );

  // 输入框失焦后，快捷键恢复唤起和收起小窗的用途。
  accelerator.blur();
  await vi.waitFor(() =>
    expect(launcher.capture).toHaveBeenLastCalledWith(false),
  );

  // 离开设置页时也要退出录制。
  document.getElementById("settings-close")!.click();
  expect(launcher.capture).toHaveBeenLastCalledWith(false);
});

it("captures the accelerator from real key presses and refuses one without a modifier", async () => {
  const { launcher } = boot();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();

  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;
  const press = (init: KeyboardEventInit) =>
    accelerator.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );

  press({ key: "K", code: "KeyK", ctrlKey: true, altKey: true });
  expect(accelerator.value).toBe("Control+Alt+K");

  // 只有主键、没有修饰键：保留上一次的结果并当场说明原因，而不是等保存后报错。
  press({ key: "K", code: "KeyK" });
  expect(accelerator.value).toBe("Control+Alt+K");
  expect(document.getElementById("shortcut-hint")!.textContent).toContain(
    "修饰键",
  );

  press({ key: " ", code: "Space", ctrlKey: true });
  expect(accelerator.value).toBe("Control+Space");

  press({ key: "F11", ctrlKey: true, shiftKey: true });
  expect(accelerator.value).toBe("Control+Shift+F11");

  // 本地校验不过就不发 IPC。
  accelerator.value = "随便写的";
  document
    .getElementById("shortcut-form")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  expect(launcher.shortcut).not.toHaveBeenCalled();
});

it("shows an in-place busy state while a tool opens, and does not open twice", async () => {
  const { launcher, finishOpen } = boot();
  await showAll();

  const target = items()[1]!;
  target.click();
  await vi.waitFor(() => expect(target.dataset.busy).toBe("true"));
  expect(target.getAttribute("aria-busy")).toBe("true");

  // 忙碌期间的重复点击不会发出第二次 IPC。
  target.click();
  expect(launcher.open).toHaveBeenCalledTimes(1);

  finishOpen();
  await vi.waitFor(() => expect(target.dataset.busy).toBeUndefined());
  expect(target.getAttribute("aria-busy")).toBe("false");
});

it("shows the saved default after resetting an edited shortcut", async () => {
  const { launcher } = boot();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();
  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;
  accelerator.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "K",
      code: "KeyK",
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(accelerator.value).toBe("Control+Alt+K");
  document.getElementById("reset-shortcut")!.click();
  await vi.waitFor(() =>
    expect(launcher.shortcut).toHaveBeenCalledWith("Alt+Space"),
  );
  await vi.waitFor(() =>
    expect(document.getElementById("message")!.textContent).toContain("已保存"),
  );
  expect(accelerator.value).toBe("Alt+Space");
});

/**
 * 保存失败必须把输入框退回仍然生效的那组。
 * 之前失败后输入框还留着新值，用户以为改成功了，按下去却没反应。
 */
it("rolls the field back to the live shortcut when saving fails", async () => {
  const { launcher } = boot();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();
  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;
  accelerator.value = "Control+A";
  accelerator.dispatchEvent(new Event("input"));
  launcher.shortcut.mockRejectedValueOnce(
    new Error("这组键被其他程序占用了，原来的快捷键仍然生效。"),
  );
  document
    .getElementById("shortcut-form")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() =>
    expect(document.getElementById("shortcut-hint")!.textContent).toContain(
      "仍然生效",
    ),
  );
  expect(accelerator.value).toBe("Alt+Space");
});

it("warns that Ctrl+A means select-all elsewhere, without blocking the capture", async () => {
  const { launcher } = boot();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();
  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;
  const hint = document.getElementById("shortcut-hint")!;

  accelerator.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "a",
      code: "KeyA",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(accelerator.value).toBe("Control+A");
  expect(hint.textContent).toContain("全选");

  // 加一个 Shift 就绕开了这个冲突，提示也要跟着消失。
  accelerator.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "A",
      code: "KeyA",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(accelerator.value).toBe("Control+Shift+A");
  expect(hint.textContent).not.toContain("全选");
});

it("lets Tab navigate and Enter submit the shortcut form without capturing them", async () => {
  const { launcher } = boot();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();
  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;
  const original = accelerator.value;
  for (const init of [
    { key: "Tab", code: "Tab" },
    { key: "Tab", code: "Tab", shiftKey: true },
    { key: "Enter", code: "Enter" },
  ]) {
    const event = new KeyboardEvent("keydown", {
      ...init,
      bubbles: true,
      cancelable: true,
    });
    accelerator.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(accelerator.value).toBe(original);
  }
  expect(document.getElementById("shortcut-hint")!.textContent).not.toContain(
    "不能作为主键",
  );
});

/**
 * 用户想从别的组合键改回 Alt+Space 时踩到的两个坑，都要锁住：
 * 按下 Alt 的那一下就报"这个键不能作为主键"，以及窗口被自己的全局热键关掉。
 */
it("does not scold the user for pressing a modifier alone before the main key", async () => {
  const { launcher } = boot();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();

  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;
  const hint = document.getElementById("shortcut-hint")!;
  const press = (init: KeyboardEventInit) =>
    accelerator.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );

  // 草稿先停在别的组合键上，模拟"已经改成别的、又想改回去"。
  press({ key: "K", code: "KeyK", ctrlKey: true });
  expect(accelerator.value).toBe("Control+K");

  // 只按 Alt：这是组合键的第一步，既不该报错也不该冲掉草稿。
  press({ key: "Alt", code: "AltLeft", altKey: true });
  expect(hint.textContent).not.toContain("不能作为主键");
  expect(accelerator.value).toBe("Control+K");

  // 接着按下 Space，组合才成立。
  press({ key: " ", code: "Space", altKey: true });
  expect(accelerator.value).toBe("Alt+Space");
});

it("records the Alt+Space forwarded by the host only while the field is focused", async () => {
  const { launcher, pressShortcut } = boot();
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();
  const accelerator = document.getElementById(
    "accelerator",
  ) as HTMLInputElement;

  accelerator.value = "Ctrl+Alt+K";
  pressShortcut("Alt+Space");
  expect(accelerator.value).toBe("Ctrl+Alt+K");

  accelerator.focus();
  pressShortcut("Alt+Space");
  expect(accelerator.value).toBe("Alt+Space");

  document
    .getElementById("shortcut-form")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() =>
    expect(launcher.shortcut).toHaveBeenCalledWith("Alt+Space"),
  );
});

const dockTiles = () => [
  ...document.querySelectorAll<HTMLElement>("#dock-scroll .dock-tile"),
];
const dockIds = () => dockTiles().map((tile) => tile.dataset.id);

it("悬停或聚焦工具中心时保留贴边栏标题和数量", async () => {
  boot({ surface: "edge", edgeSupported: true, edge: defaultEdge });
  await vi.waitFor(() => expect(dockTiles()).toHaveLength(entries.length));
  const center = document.querySelector<HTMLButtonElement>(
    '.dock-button[data-id="builtin:tools"]',
  )!;
  const hint = document.getElementById("dock-hint")!;
  const title = document.querySelector(".dock-title")!;
  const expectedTitle = `工具中心${entries.length}`;
  expect(title.textContent).toBe(expectedTitle);
  const hover = (target: Element) =>
    target.dispatchEvent(new Event("pointerover", { bubbles: true }));
  hover(dockTiles()[0]!);
  expect(hint.textContent).toBe("JSON 格式化");
  hover(center);
  expect(hint.textContent).toBe("");
  center.focus();
  expect(hint.textContent).toBe("");
  expect(title.textContent).toBe(expectedTitle);
});

it("贴边工具显示或隐藏名称都保留居中启动器原有的字形、色板和矢量图标", async () => {
  const { launcher, wake } = boot();
  await showAll();
  const icons = (scope: string) =>
    entries.map(({ id }) => {
      const mark = document.querySelector<HTMLElement>(
        scope + ' [data-id="' + id + '"] .item-mark',
      )!;
      return {
        glyph: mark.querySelector(".item-glyph")?.textContent,
        tone: mark.dataset.tone,
        svg: mark.querySelector("svg")?.outerHTML,
      };
    });
  const original = icons("#results");
  for (const showNames of [false, true]) {
    launcher.entries.mockResolvedValueOnce({
      entries,
      signedIn: true,
      surface: "edge",
      edgeSupported: true,
      edge: { ...defaultEdge, showNames },
      shortcut: "Alt+Space",
      shortcutReady: false,
    });
    wake();
    await vi.waitFor(() => {
      expect(document.getElementById("dock")!.dataset.showNames).toBe(
        String(showNames),
      );
      expect(dockTiles()).toHaveLength(entries.length);
    });
    expect(icons("#dock-scroll")).toEqual(original);
    for (const tile of dockTiles()) {
      const name = entries.find((item) => item.id === tile.dataset.id)!.name;
      expect(tile.querySelector(".dock-name")?.textContent).toBe(name);
      expect(
        tile.querySelector(".dock-button")?.getAttribute("aria-label"),
      ).toBe(name);
    }
  }
});

it("贴边优先按置顶顺序和手动顺序排列，新增工具接在末尾并按最近使用排序", async () => {
  const { launcher, wake } = boot({
    surface: "edge",
    edgeSupported: true,
    edge: { ...defaultEdge, side: "left", opacity: 65 },
  });
  await vi.waitFor(() =>
    expect(dockIds()).toEqual([
      "personal:json-format",
      "builtin:tools",
      "personal:regex-lab",
    ]),
  );
  const dock = document.getElementById("dock")!;
  expect(dock.hidden).toBe(false);
  expect(dock.dataset.side).toBe("left");
  expect(dock.style.getPropertyValue("--dock-alpha")).toBe("65%");
  // 刷新时服务端返回的顺序、使用频率和上次的手动排序故意互相冲突。
  launcher.entries.mockResolvedValueOnce({
    entries: [
      { id: "new:older", name: "新工具", recent: 15, dockOrder: -1 },
      { ...entries[0]!, pinOrder: 1, dockOrder: 0 },
      { ...entries[1]!, dockOrder: 3 },
      { id: "new:latest", name: "最新工具", recent: 30 },
      { ...entries[2]!, pinOrder: 0, dockOrder: 1 },
      { id: "old", name: "原有工具", recent: 0, dockOrder: 2 },
    ],
    signedIn: true,
    surface: "edge",
    edgeSupported: true,
    edge: { ...defaultEdge, side: "top" },
    shortcut: "Alt+Space",
    shortcutReady: false,
  });
  wake();
  await vi.waitFor(() =>
    expect(dockIds()).toEqual([
      "builtin:tools",
      "personal:json-format",
      "old",
      "personal:regex-lab",
      "new:latest",
      "new:older",
    ]),
  );
  expect(dock.dataset.side).toBe("top");
  expect(
    dockTiles()
      .filter((tile) => tile.dataset.pinned === "true")
      .map((tile) => tile.dataset.id),
  ).toEqual(["builtin:tools", "personal:json-format"]);
  expect(launcher.saveOrder).not.toHaveBeenCalled();
});

function chooseSurface(value: "keyboard" | "edge") {
  document
    .querySelector<HTMLInputElement>(
      '#surface-form input[value="' + value + '"]',
    )!
    .click();
}

const opacityInput = () =>
  document.querySelector<HTMLInputElement>("#dock-opacity")!;
function previewOpacity(value: number) {
  const input = opacityInput();
  input.value = String(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function openEdgeSettings(edge: EdgePayload = defaultEdge) {
  const state = boot({ surface: "center", edgeSupported: true, edge });
  await vi.waitFor(() => expect(state.launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();
  return state;
}

const showNamesInput = () =>
  document.querySelector<HTMLInputElement>("#dock-show-names")!;
const lengthInput = () =>
  document.querySelector<HTMLInputElement>("#dock-length")!;
const columnsInput = () =>
  document.querySelector<HTMLInputElement>("#dock-columns")!;
const rowsInput = () => document.querySelector<HTMLInputElement>("#dock-rows")!;

it("启用贴边后提供感应区、工具布局、透明度和名称预览，点击试用才收起", async () => {
  const { launcher } = await openEdgeSettings({
    enabled: false,
    side: "right",
  });
  const settings = document.getElementById("settings")!;
  const preview = document.getElementById("dock-preview-screen")!;
  chooseSurface("edge");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenCalledWith(defaultEdge),
  );
  expect([
    ...document.querySelectorAll(
      "#surface-form input:not([name=surface]), #surface-form select",
    ),
  ]).toEqual([
    lengthInput(),
    columnsInput(),
    rowsInput(),
    opacityInput(),
    showNamesInput(),
  ]);
  expect(lengthInput().valueAsNumber).toBe(160);
  expect(columnsInput().valueAsNumber).toBe(3);
  expect(rowsInput().valueAsNumber).toBe(4);
  expect(document.querySelector("#dock-color,[data-cue-color]")).toBeNull();
  expect(showNamesInput().checked).toBe(false);
  expect(preview.dataset.showNames).toBe("false");
  expect(opacityInput().min).toBe("20");
  expect(opacityInput().max).toBe("100");
  expect(opacityInput().valueAsNumber).toBe(88);
  expect(settings.hidden).toBe(false);
  expect(launcher.hide).not.toHaveBeenCalled();

  previewOpacity(52);
  expect(document.getElementById("dock-opacity-value")!.textContent).toBe(
    "52%",
  );
  expect(preview.style.getPropertyValue("--dock-alpha")).toBe("52%");
  document.getElementById("test-edge-now")!.click();
  await vi.waitFor(() => expect(launcher.hide).toHaveBeenCalledTimes(1));
  expect(launcher.configureEdge).toHaveBeenLastCalledWith({
    ...defaultEdge,
    opacity: 52,
  });
});

it("感应长度和位置只提交明确修改的字段，切换布局不写回旧几何信息", async () => {
  const { launcher } = await openEdgeSettings({ ...defaultEdge, length: 320 });
  const length = lengthInput();
  expect(length.value).toBe("320");
  length.value = "135";
  length.dispatchEvent(new Event("input", { bubbles: true }));
  const cue = document.querySelector<HTMLButtonElement>(".dock-preview-cue")!;
  cue.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
  );
  window.dispatchEvent(new Event("blur"));
  const moved = { ...defaultEdge, length: 135, position: 49 };
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenCalledWith(moved, {
      length: 135,
      position: 49,
    }),
  );
  expect(launcher.configureEdge).toHaveBeenCalledTimes(1);
  columnsInput().value = "2";
  columnsInput().dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      ...moved,
      columns: 2,
      rows: 4,
    }),
  );
});

it("上次保存尚未完成时输入下一项，行数在失焦前也不会被旧回包覆盖", async () => {
  const { launcher } = await openEdgeSettings();
  let release!: () => void;
  launcher.configureEdge.mockImplementationOnce(
    (edge) =>
      new Promise((resolve) => {
        release = () =>
          resolve({ edge, shortcut: "Alt+Space", shortcutReady: false });
      }),
  );
  document
    .querySelector<HTMLButtonElement>('button[aria-label="增加列数"]')!
    .click();
  const rows = rowsInput();
  rows.focus();
  rows.value = "6";
  rows.dispatchEvent(new Event("input", { bubbles: true }));
  release();
  await Promise.resolve();
  expect(rows.value).toBe("6");
  rows.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      ...defaultEdge,
      columns: 4,
      rows: 6,
    }),
  );
  expect(launcher.configureEdge).toHaveBeenCalledTimes(2);
});

it("长感应条靠近屏幕末端时，按一次方向键就从可见中心往回移", async () => {
  const { launcher } = await openEdgeSettings({
    ...defaultEdge,
    position: 100,
    length: 612,
  });
  const cue = document.querySelector<HTMLButtonElement>(".dock-preview-cue")!;
  cue.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
  );
  window.dispatchEvent(new Event("blur"));
  const position = 99 - (50 * 612) / Number(lengthInput().max);
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenCalledWith(
      { ...defaultEdge, position, length: 612 },
      { position },
    ),
  );
});

it("手动行列限制在 1 到 8，恢复自动后保存失败时回滚行列和预览", async () => {
  const { launcher } = await openEdgeSettings({
    ...defaultEdge,
    columns: 0,
    rows: 99,
  });
  expect(columnsInput().value).toBe("1");
  expect(rowsInput().value).toBe("8");
  expect(
    document.getElementById("dock-grid-reset")!.getAttribute("aria-pressed"),
  ).toBe("false");
  rowsInput().value = "1";
  rowsInput().dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      ...defaultEdge,
      columns: 1,
      rows: 1,
    }),
  );
  launcher.configureEdge.mockRejectedValueOnce(new Error("布局保存失败"));
  const reset = document.getElementById("dock-grid-reset")!;
  reset.click();
  expect(columnsInput().value).toBe("3");
  await vi.waitFor(() =>
    expect(document.getElementById("surface-status")!.textContent).toBe(
      "布局保存失败",
    ),
  );
  expect(columnsInput().value).toBe("1");
  expect(rowsInput().value).toBe("1");
  expect(
    document.querySelectorAll("#dock-preview-bar .item-mark"),
  ).toHaveLength(1);
  reset.click();
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith(defaultEdge),
  );
  expect(reset.getAttribute("aria-pressed")).toBe("true");
});

it("显示名称开关即时保存，失败时恢复已生效的开关和预览", async () => {
  const { launcher } = await openEdgeSettings();
  const input = showNamesInput();
  const preview = document.getElementById("dock-preview-screen")!;
  input.click();
  expect(preview.dataset.showNames).toBe("true");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      ...defaultEdge,
      showNames: true,
    }),
  );
  launcher.configureEdge.mockRejectedValueOnce(new Error("名称设置保存失败"));
  input.click();
  expect(preview.dataset.showNames).toBe("false");
  await vi.waitFor(() =>
    expect(document.getElementById("surface-status")!.textContent).toContain(
      "名称设置保存失败",
    ),
  );
  expect(input.checked).toBe(true);
  expect(preview.dataset.showNames).toBe("true");
  expect(launcher.hide).not.toHaveBeenCalled();
  input.click();
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith(defaultEdge),
  );
  expect(input.checked).toBe(false);
  expect(preview.dataset.showNames).toBe("false");
});

it("旧版整边配置切换唤起方式后使用默认长度，保留停靠点并移除过时字段", async () => {
  const legacy = {
    enabled: true,
    side: "top",
    position: 84,
    delayMs: 350,
    triggerSpan: 100,
    followCursor: true,
    appearance: "warm",
    cue: false,
    cueColor: "#be2675",
  } as const;
  const { launcher } = await openEdgeSettings(legacy);
  chooseSurface("keyboard");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      ...defaultEdge,
      side: "top",
      enabled: false,
      position: 84,
    }),
  );
  chooseSurface("edge");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      ...defaultEdge,
      side: "top",
      position: 84,
    }),
  );
});

it("保存不透明度时保留感应条拖到副屏后的位置和长度，保存失败也不收窗", async () => {
  const edge = {
    ...defaultEdge,
    monitor: "\\\\.\\DISPLAY2",
    side: "left",
    position: 0,
    length: 417,
    opacity: 70,
    showNames: true,
    columns: 2,
    rows: 3,
  } as const;
  const { launcher } = await openEdgeSettings(edge);
  expect(lengthInput().valueAsNumber).toBe(edge.length);
  previewOpacity(20);
  window.dispatchEvent(new Event("blur"));
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      ...edge,
      opacity: 20,
    }),
  );
  launcher.configureEdge.mockRejectedValueOnce(new Error("保存失败"));
  previewOpacity(100);
  document.getElementById("test-edge-now")!.click();
  await vi.waitFor(() =>
    expect(document.getElementById("surface-status")!.textContent).toContain(
      "保存失败",
    ),
  );
  expect(launcher.hide).not.toHaveBeenCalled();
  expect(opacityInput().valueAsNumber).toBe(20);
  expect(lengthInput().valueAsNumber).toBe(edge.length);
  expect(
    document
      .getElementById("dock-preview-screen")!
      .style.getPropertyValue("--dock-alpha"),
  ).toBe("20%");
  expect(document.getElementById("settings")!.hidden).toBe(false);
});

it("试用前等待正在保存的设置，合并期间的滑动，回到搜索时直接聚焦输入框", async () => {
  const edge = { ...defaultEdge, side: "top" } as const;
  const { launcher, wake } = await openEdgeSettings(edge);
  let finishSave!: () => void;
  launcher.configureEdge.mockImplementationOnce(
    (payload) =>
      new Promise((resolve) => {
        finishSave = () =>
          resolve({
            edge: payload,
            shortcut: "Alt+Space",
            shortcutReady: false,
          });
      }),
  );
  previewOpacity(70);
  opacityInput().dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenCalledTimes(1),
  );
  previewOpacity(40);
  previewOpacity(60);
  document.getElementById("test-edge-now")!.click();
  await Promise.resolve();
  expect(launcher.hide).not.toHaveBeenCalled();
  expect(launcher.configureEdge).toHaveBeenCalledTimes(1);
  finishSave();
  await vi.waitFor(() => expect(launcher.hide).toHaveBeenCalledTimes(1));
  expect(launcher.configureEdge).toHaveBeenCalledTimes(2);
  expect(launcher.configureEdge).toHaveBeenLastCalledWith({
    ...edge,
    opacity: 60,
  });
  expect(opacityInput().valueAsNumber).toBe(60);
  launcher.entries.mockResolvedValueOnce({
    signedIn: true,
    surface: "center",
    openSettings: false,
    edgeSupported: true,
    edge,
    shortcut: "Alt+Space",
    shortcutReady: false,
    entries,
  });
  wake();
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(document.getElementById("query")),
  );
});

it("immediately reveals shortcut settings when switching from edge mode back to keyboard mode", async () => {
  const { launcher } = boot({
    surface: "center",
    edgeSupported: true,
    edge: defaultEdge,
  });
  launcher.configureEdge.mockResolvedValueOnce({
    edge: { ...defaultEdge, enabled: false },
    shortcut: "Alt+Space",
    shortcutReady: false,
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());

  document.getElementById("settings-open")!.click();
  const dockLocation = document.getElementById("dock-location")!;
  const keyboardSettings = document.getElementById("keyboard-settings")!;
  expect(dockLocation.hidden).toBe(false);
  expect(keyboardSettings.hidden).toBe(true);

  // 切回快捷键小窗：当场展开快捷键设置框（无需二次提交），并直接提示热键占用状态。
  chooseSurface("keyboard");
  expect(dockLocation.hidden).toBe(true);
  expect(keyboardSettings.hidden).toBe(false);
  await vi.waitFor(() =>
    expect(document.getElementById("shortcut-hint")!.textContent).toContain(
      "占用",
    ),
  );
});

it("opens launcher settings directly when right-clicking the edge dock and blocks browser contextmenu", async () => {
  const { launcher, wake } = boot({
    surface: "edge",
    edgeSupported: true,
    edge: defaultEdge,
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());

  const dock = document.getElementById("dock")!;
  const menuEvent = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
  });
  dock.dispatchEvent(menuEvent);
  expect(menuEvent.defaultPrevented).toBe(true);
  expect(launcher.showCenter).toHaveBeenCalledTimes(1);
  expect(launcher.showCenter).toHaveBeenCalledWith(true);

  // 居中窗口收到宿主下发的设置意图后，直接打开启动器设置。
  launcher.entries.mockResolvedValueOnce({
    entries,
    signedIn: true,
    theme: "dark",
    surface: "center",
    openSettings: true,
    edgeSupported: true,
    edge: defaultEdge,
    shortcut: "Alt+Space",
    shortcutReady: true,
  });
  wake();
  await vi.waitFor(() =>
    expect(document.getElementById("settings")!.hidden).toBe(false),
  );
});

it("快速交替切换方式与滑动不透明度，最终状态与最后一次操作一致", async () => {
  let hostState: EdgePayload = { ...defaultEdge };
  const { launcher } = await openEdgeSettings(hostState);
  launcher.configureEdge.mockImplementation(async (next: EdgePayload) => {
    await Promise.resolve();
    hostState = { ...next };
    return {
      edge: { ...hostState },
      shortcut: "Alt+Space",
      shortcutReady: !hostState.enabled,
    };
  });

  let seed = 20261201;
  const rand = (max: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % max;
  };
  const expected: EdgePayload = { ...defaultEdge };
  for (let step = 0; step < 120; step += 1) {
    if (!expected.enabled || rand(5) === 0) {
      expected.enabled = !expected.enabled;
      chooseSurface(expected.enabled ? "edge" : "keyboard");
    } else if (rand(4) === 0) {
      expected.showNames = !expected.showNames;
      showNamesInput().click();
    } else {
      expected.opacity = 20 + rand(81);
      previewOpacity(expected.opacity);
      if (rand(3) === 0) window.dispatchEvent(new Event("blur"));
    }
    expect(document.getElementById("settings")!.hidden).toBe(false);
    expect(launcher.hide).not.toHaveBeenCalled();
  }
  window.dispatchEvent(new Event("blur"));
  await vi.waitFor(() => expect(hostState).toEqual(expected));
  expect(
    document.querySelector<HTMLInputElement>(
      '#surface-form input[name="surface"]:checked',
    )!.value,
  ).toBe(expected.enabled ? "edge" : "keyboard");
  expect(opacityInput().valueAsNumber).toBe(expected.opacity);
  expect(showNamesInput().checked).toBe(expected.showNames);
});
