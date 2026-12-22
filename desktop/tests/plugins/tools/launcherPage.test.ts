import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 启动器小窗是纯静态 HTML + 普通 `<script>`，没有构建期检查，也没有组件测试
 * 能覆盖到它。这里用 jsdom 把真实页面跑起来，锁住三件用户会直接踩到的事：
 * 图标能区分、键盘选中态有标记、设置页不会被"隐藏再唤起"吞掉。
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
  delayMs: number;
  side: "left" | "right" | "top" | "bottom";
  monitor?: string;
  position?: number;
  triggerSpan?: number;
  followCursor?: boolean;
  appearance?: "auto" | "light" | "warm" | "dark";
  opacity?: number;
  cue?: boolean;
};

type MonitorOption = {
  id: string;
  label: string;
};

type LauncherEntriesResult = {
  entries: Entry[];
  signedIn: boolean;
  theme?: "dark" | "warm";
  surface?: "center" | "edge";
  openSettings?: boolean;
  edgeSupported?: boolean;
  monitors?: MonitorOption[];
  edge?: EdgePayload;
  shortcut: string;
  shortcutReady: boolean;
};

function boot(options?: {
  surface?: "center" | "edge";
  theme?: "dark" | "warm";
  edgeSupported?: boolean;
  monitors?: MonitorOption[];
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
        monitors: options?.monitors,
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
    dragDock: vi.fn(() => Promise.resolve()),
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
  const scripts = [read("dock.js"), read("launcher.js")].join("\n");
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

it("positions the edge dock caption adjacent to the active icon on vertical and horizontal sides", async () => {
  const { launcher, wake } = boot({
    surface: "edge",
    edgeSupported: true,
    edge: {
      enabled: true,
      delayMs: 350,
      side: "left",
      appearance: "light",
      opacity: 65,
      cue: true,
    },
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());

  const dock = document.getElementById("dock")!;
  const caption = document.getElementById("dock-caption")!;
  expect(dock.hidden).toBe(false);
  expect(dock.dataset.side).toBe("left");
  expect(dock.dataset.dockTheme).toBe("light");
  expect(dock.style.getPropertyValue("--dock-alpha")).toBe("65%");

  const makeRect = (
    left: number,
    top: number,
    width: number,
    height: number,
  ) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  });

  dock.getBoundingClientRect = () => makeRect(0, 100, 248, 420);
  Object.defineProperty(caption, "offsetHeight", {
    configurable: true,
    value: 26,
  });
  Object.defineProperty(caption, "offsetWidth", {
    configurable: true,
    value: 96,
  });

  const dockButtons = [
    ...document.querySelectorAll<HTMLButtonElement>("#dock-items .dock-button"),
  ];
  expect(dockButtons).toHaveLength(4); // 3 entries + 搜索全部功能
  dockButtons.forEach((btn, idx) => {
    btn.getBoundingClientRect = () => makeRect(14, 114 + idx * 54, 48, 48);
  });

  // 选中第 1 个与第 3 个图标时，悬浮标签的 --caption-top 随按钮中心动态对齐，而非固定压在最底部。
  dockButtons[0]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(caption.dataset.open).toBe("true");
  expect(caption.textContent).toBe("JSON 格式化");
  const firstTop = Number.parseInt(
    caption.style.getPropertyValue("--caption-top"),
    10,
  );
  expect(firstTop).toBe(25); // (14 + 24) - 13 = 25

  dockButtons[2]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(caption.textContent).toBe("正则试验台");
  const thirdTop = Number.parseInt(
    caption.style.getPropertyValue("--caption-top"),
    10,
  );
  expect(thirdTop).toBe(133); // (122 + 24) - 13 = 133
  expect(thirdTop).toBeGreaterThan(firstTop);

  // 移开焦点后标签收起。
  dockButtons[2]!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  expect(caption.dataset.open).toBeUndefined();
  expect(caption.textContent).toBe("");

  // 点击工具栏外的透明留白区域会主动收起贴边栏。
  dock.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(launcher.hide).toHaveBeenCalledTimes(1);

  // 横向贴边（上侧）时，标签随按钮横向中心动态对齐。
  launcher.entries.mockResolvedValueOnce({
    entries,
    signedIn: true,
    theme: "dark",
    surface: "edge",
    edgeSupported: true,
    edge: {
      enabled: true,
      delayMs: 350,
      side: "top",
      appearance: "dark",
      opacity: 80,
      cue: true,
    },
    shortcut: "Alt+Space",
    shortcutReady: false,
  });
  wake();
  await vi.waitFor(() => expect(dock.dataset.side).toBe("top"));
  dock.getBoundingClientRect = () => makeRect(200, 0, 420, 128);
  const topButtons = [
    ...document.querySelectorAll<HTMLButtonElement>("#dock-items .dock-button"),
  ];
  topButtons.forEach((btn, idx) => {
    btn.getBoundingClientRect = () => makeRect(214 + idx * 54, 14, 48, 48);
  });
  topButtons[2]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(
    Number.parseInt(caption.style.getPropertyValue("--caption-left"), 10),
  ).toBe(98); // (122 + 24) - 48 = 98
});

function chooseRadio(name: string, value: string) {
  const input = [
    ...document.querySelectorAll<HTMLInputElement>(
      `#surface-form input[name="${name}"]`,
    ),
  ].find((item) => item.value === value)!;
  input.checked = true;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

it("auto-applies edge appearance, side, delay, and opacity with live preview without closing settings", async () => {
  const { launcher } = boot({
    surface: "center",
    theme: "warm",
    edgeSupported: true,
    edge: {
      enabled: false,
      delayMs: 350,
      side: "right",
      appearance: "auto",
      opacity: 88,
      cue: true,
    },
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());

  document.getElementById("settings-open")!.click();
  const settings = document.getElementById("settings")!;
  const previewScreen = document.getElementById("dock-preview-screen")!;
  const previewCaption = document.getElementById("dock-preview-caption")!;

  chooseRadio("surface", "edge");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      position: 50,
      triggerSpan: 20,
      followCursor: false,
      enabled: true,
      delayMs: 350,
      side: "right",
      appearance: "auto",
      opacity: 88,
      cue: true,
    }),
  );
  // 核心体验：切换启动方式或配色后，设置窗口绝不自动消失，用户可连续对比所有方案。
  expect(launcher.hide).not.toHaveBeenCalled();
  expect(settings.hidden).toBe(false);
  expect(previewScreen.dataset.dockTheme).toBe("warm");

  // 预览台真实渲染用户的工具图标与名称浮标。
  const previewButtons = [
    ...document.querySelectorAll<HTMLButtonElement>(
      "#dock-preview-bar .preview-dock-btn",
    ),
  ];
  expect(previewButtons).toHaveLength(4);
  expect(previewCaption.textContent).toBe("JSON 格式化");
  previewButtons[2]!.dispatchEvent(new FocusEvent("focus"));
  expect(previewCaption.textContent).toBe("正则试验台");

  // 连续一键切换多种外观配色、方向、停留时间、背景底色与隐身态预览。
  for (const theme of ["light", "dark", "warm"] as const) {
    chooseRadio("dock-appearance", theme);
    expect(previewScreen.dataset.dockTheme).toBe(theme);
    await vi.waitFor(() =>
      expect(launcher.configureEdge).toHaveBeenLastCalledWith(
        expect.objectContaining({ appearance: theme }),
      ),
    );
    expect(launcher.hide).not.toHaveBeenCalled();
    expect(settings.hidden).toBe(false);
  }

  chooseRadio("dock-side", "left");
  expect(previewScreen.dataset.side).toBe("left");
  const delayInput = document.getElementById("dock-delay") as HTMLInputElement;
  const delayOutput = document.getElementById("dock-delay-value")!;
  expect(delayOutput.textContent).toBe("0.35s");
  delayInput.value = "0";
  delayInput.dispatchEvent(new Event("input", { bubbles: true }));
  expect(delayOutput.textContent).toBe("0.00s");
  expect(delayInput.getAttribute("aria-valuetext")).toBe("0.00 秒");
  expect(document.getElementById("surface-status")!.textContent).toContain(
    "0.00s（触边立即展开）",
  );
  delayInput.value = "420";
  delayInput.dispatchEvent(new Event("input", { bubbles: true }));
  expect(delayOutput.textContent).toBe("0.42s");
  expect(delayInput.getAttribute("aria-valuetext")).toBe("0.42 秒");

  // 预览台背景底色与隐身态切换不会误触发宿主保存。
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith(
      expect.objectContaining({ delayMs: 420 }),
    ),
  );
  const callsBeforeStage = launcher.configureEdge.mock.calls.length;
  document
    .querySelector<HTMLButtonElement>('.stage-pill[data-backdrop="light"]')!
    .click();
  expect(previewScreen.dataset.backdrop).toBe("light");
  document.getElementById("stage-peek-toggle")!.click();
  expect(previewScreen.dataset.state).toBe("hidden");
  expect(launcher.configureEdge).toHaveBeenCalledTimes(callsBeforeStage);

  // 拖动不透明度实时更新预览，点击“收起窗口去边缘试试”时立即 flush 挂起保存并主动收起。
  const opacityInput = document.getElementById(
    "dock-opacity",
  ) as HTMLInputElement;
  opacityInput.value = "52";
  opacityInput.dispatchEvent(new Event("input", { bubbles: true }));
  expect(document.getElementById("dock-opacity-value")!.textContent).toBe(
    "52%",
  );
  expect(previewScreen.style.getPropertyValue("--dock-alpha")).toBe("52%");

  document.getElementById("test-edge-now")!.click();
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      position: 50,
      triggerSpan: 20,
      followCursor: false,
      enabled: true,
      delayMs: 420,
      side: "left",
      appearance: "warm",
      opacity: 52,
      cue: true,
    }),
  );
  await vi.waitFor(() => expect(launcher.hide).toHaveBeenCalledTimes(1));
});

it("可切换整边和局部感应，切换启动方式后保留位置，保存失败不收窗", async () => {
  const { launcher } = boot({
    surface: "center",
    edgeSupported: true,
    edge: {
      enabled: true,
      delayMs: 350,
      side: "top",
      position: 84,
      triggerSpan: 15,
      followCursor: true,
    },
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();
  const position = document.querySelector<HTMLInputElement>("#dock-position")!;
  const span = document.querySelector<HTMLInputElement>("#dock-span")!;
  const follow = document.querySelector<HTMLInputElement>("#dock-follow")!;
  const whole = document.getElementById("dock-whole")!;
  expect(position.valueAsNumber).toBe(84);
  expect(span.valueAsNumber).toBe(15);
  expect(follow.checked).toBe(true);
  whole.click();
  expect(span.valueAsNumber).toBe(100);
  expect(whole.getAttribute("aria-pressed")).toBe("true");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith(
      expect.objectContaining({
        position: 84,
        triggerSpan: 100,
        followCursor: true,
      }),
    ),
  );
  whole.click();
  chooseRadio("surface", "keyboard");
  chooseRadio("surface", "edge");
  follow.click();
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith(
      expect.objectContaining({
        enabled: true,
        position: 84,
        triggerSpan: 15,
        followCursor: false,
      }),
    ),
  );
  launcher.configureEdge.mockRejectedValueOnce(new Error("位置保存失败"));
  position.value = "1";
  position.dispatchEvent(new Event("input", { bubbles: true }));
  document.getElementById("test-edge-now")!.click();
  await vi.waitFor(() =>
    expect(document.getElementById("surface-status")!.textContent).toBe(
      "位置保存失败",
    ),
  );
  expect(position.valueAsNumber).toBe(84);
  expect(launcher.hide).not.toHaveBeenCalled();
});

it("试用贴边设置时等到最新一轮保存完成，之后点搜索直接进入搜索框", async () => {
  const edge = { enabled: true, delayMs: 350, side: "top" } as const;
  const { launcher, wake } = boot({
    surface: "center",
    edgeSupported: true,
    edge,
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();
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
  chooseRadio("dock-side", "left");
  const position = document.querySelector<HTMLInputElement>("#dock-position")!;
  position.value = "15";
  position.dispatchEvent(new Event("input", { bubbles: true }));
  document.getElementById("test-edge-now")!.click();
  await Promise.resolve();
  expect(launcher.hide).not.toHaveBeenCalled();
  finishSave();
  await vi.waitFor(() => expect(launcher.hide).toHaveBeenCalledTimes(1));
  expect(launcher.configureEdge).toHaveBeenLastCalledWith(
    expect.objectContaining({
      position: 15,
      side: "left",
      triggerSpan: 100,
    }),
  );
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
    edge: {
      enabled: true,
      delayMs: 350,
      side: "right",
      appearance: "dark",
      opacity: 88,
      cue: true,
    },
  });
  launcher.configureEdge.mockResolvedValueOnce({
    edge: {
      enabled: false,
      delayMs: 350,
      side: "right",
      appearance: "dark",
      opacity: 88,
      cue: true,
    },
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
  chooseRadio("surface", "keyboard");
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
    edge: {
      enabled: true,
      delayMs: 350,
      side: "right",
      appearance: "auto",
      opacity: 88,
      cue: true,
    },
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
    edge: {
      enabled: true,
      delayMs: 350,
      side: "right",
      appearance: "auto",
      opacity: 88,
      cue: true,
    },
    shortcut: "Alt+Space",
    shortcutReady: true,
  });
  wake();
  await vi.waitFor(() =>
    expect(document.getElementById("settings")!.hidden).toBe(false),
  );
});

it("coalesces rapid concurrent setting switches without stale UI flashback and rolls back cleanly on save error", async () => {
  let resolveFirst!: (value: {
    edge: EdgePayload;
    shortcut: string;
    shortcutReady: boolean;
  }) => void;
  const { launcher } = boot({
    surface: "center",
    edgeSupported: true,
    edge: {
      enabled: true,
      delayMs: 350,
      side: "right",
      appearance: "auto",
      opacity: 88,
      cue: true,
    },
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();

  // 第 1 次切换挂起在途时，用户又快速连切了外观配色与方向。
  launcher.configureEdge.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
  );
  chooseRadio("dock-appearance", "light");
  chooseRadio("dock-appearance", "dark");
  chooseRadio("dock-side", "bottom");

  const previewScreen = document.getElementById("dock-preview-screen")!;
  expect(previewScreen.dataset.dockTheme).toBe("dark");
  expect(previewScreen.dataset.side).toBe("bottom");
  expect(launcher.configureEdge).toHaveBeenCalledTimes(1);

  // 第 1 次旧回包返回不应把界面倒覆写回 light/right，而是立即合并发出最新状态。
  resolveFirst({
    edge: {
      enabled: true,
      delayMs: 350,
      side: "right",
      appearance: "light",
      opacity: 88,
      cue: true,
    },
    shortcut: "Alt+Space",
    shortcutReady: false,
  });

  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenCalledTimes(2),
  );
  expect(launcher.configureEdge).toHaveBeenLastCalledWith({
    position: 50,
    triggerSpan: 100,
    followCursor: false,
    enabled: true,
    delayMs: 350,
    side: "bottom",
    appearance: "dark",
    opacity: 88,
    cue: true,
  });
  expect(previewScreen.dataset.dockTheme).toBe("dark");
  expect(previewScreen.dataset.side).toBe("bottom");

  // 保存异常时：保留在设置页内提示错误，并将控件无损回滚到最后生效的 dark/bottom。
  launcher.configureEdge.mockRejectedValueOnce(
    new Error("配置写入繁忙，请重试。"),
  );
  chooseRadio("dock-appearance", "warm");
  await vi.waitFor(() =>
    expect(document.getElementById("surface-status")!.dataset.tone).toBe(
      "error",
    ),
  );
  expect(document.getElementById("surface-status")!.textContent).toContain(
    "配置写入繁忙",
  );
  expect(previewScreen.dataset.dockTheme).toBe("dark");
  expect(document.getElementById("settings")!.hidden).toBe(false);
});

it("survives a 120-step Monte Carlo rapid user interaction simulation with consistent final state", async () => {
  let hostState: EdgePayload = {
    enabled: true,
    delayMs: 350,
    side: "right",
    appearance: "auto",
    opacity: 88,
    cue: true,
  };
  const { launcher } = boot({
    surface: "center",
    theme: "dark",
    edgeSupported: true,
    edge: { ...hostState },
  });
  launcher.configureEdge.mockImplementation(async (next: EdgePayload) => {
    await Promise.resolve();
    hostState = { ...next };
    return {
      edge: { ...hostState },
      shortcut: "Alt+Space",
      shortcutReady: !hostState.enabled,
    };
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());
  document.getElementById("settings-open")!.click();

  let seed = 20261201;
  const rand = (max: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % max;
  };
  const sides = ["left", "right", "top", "bottom"] as const;
  const appearances = ["auto", "light", "warm", "dark"] as const;
  const backdrops = ["split", "light", "dark"] as const;
  const delayInput = document.getElementById("dock-delay") as HTMLInputElement;
  const opacityInput = document.getElementById(
    "dock-opacity",
  ) as HTMLInputElement;
  const cueCheckbox = document.getElementById("dock-cue") as HTMLInputElement;

  for (let step = 0; step < 120; step += 1) {
    const action = rand(7);
    if (action === 0) {
      chooseRadio("surface", rand(4) === 0 ? "keyboard" : "edge");
    } else if (action === 1) {
      chooseRadio("dock-side", sides[rand(sides.length)]!);
    } else if (action === 2) {
      chooseRadio("dock-appearance", appearances[rand(appearances.length)]!);
    } else if (action === 3) {
      delayInput.value = String(rand(101) * 10);
      delayInput.dispatchEvent(new Event("input", { bubbles: true }));
      if (rand(2) === 0) window.dispatchEvent(new Event("blur"));
    } else if (action === 4) {
      opacityInput.value = String(20 + rand(81));
      opacityInput.dispatchEvent(new Event("input", { bubbles: true }));
      if (rand(2) === 0) window.dispatchEvent(new Event("blur"));
    } else if (action === 5) {
      cueCheckbox.checked = !cueCheckbox.checked;
      cueCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const bd = backdrops[rand(backdrops.length)]!;
      document
        .querySelector<HTMLButtonElement>(`.stage-pill[data-backdrop="${bd}"]`)!
        .click();
    }
    // 任意一步调参都不允许强行关掉设置窗口。
    expect(document.getElementById("settings")!.hidden).toBe(false);
    expect(launcher.hide).not.toHaveBeenCalled();
  }

  // 触发 blur 确保任何最后一步滑杆防抖也立即落盘，并验证 UI 与宿主状态完全一致。
  window.dispatchEvent(new Event("blur"));
  await vi.waitFor(() => {
    const checkedSurface = document.querySelector<HTMLInputElement>(
      '#surface-form input[name="surface"]:checked',
    )!.value;
    expect(hostState.enabled).toBe(checkedSurface === "edge");
    expect(hostState.delayMs).toBe(Number(delayInput.value));
    expect(hostState.opacity).toBe(Number(opacityInput.value));
    expect(hostState.cue).toBe(cueCheckbox.checked);
  });
  expect(document.getElementById("dock-delay-value")!.textContent).toBe(
    `${(hostState.delayMs / 1000).toFixed(2)}s`,
  );
  const previewScreen = document.getElementById("dock-preview-screen")!;
  expect(previewScreen.dataset.side).toBe(hostState.side);
  expect(previewScreen.style.getPropertyValue("--dock-alpha")).toBe(
    `${hostState.opacity}%`,
  );
});

it("lets dual-monitor users pin the edge dock to left-screen right edge or right-screen left edge", async () => {
  const { launcher } = boot({
    surface: "center",
    edgeSupported: true,
    monitors: [
      { id: "\\\\.\\DISPLAY1", label: "左屏" },
      { id: "\\\\.\\DISPLAY2", label: "右屏" },
    ],
    edge: {
      enabled: true,
      delayMs: 350,
      side: "right",
      appearance: "auto",
      opacity: 88,
      cue: true,
    },
  });
  await vi.waitFor(() => expect(launcher.entries).toHaveBeenCalled());

  document.getElementById("settings-open")!.click();
  const monitorRow = document.getElementById("dock-monitor-row")!;
  expect(monitorRow.hidden).toBe(false);

  // 停靠在 A（左屏）右侧接缝
  chooseRadio("dock-monitor", "\\\\.\\DISPLAY1");
  chooseRadio("dock-side", "right");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      position: 50,
      triggerSpan: 100,
      followCursor: false,
      enabled: true,
      delayMs: 350,
      side: "right",
      monitor: "\\\\.\\DISPLAY1",
      appearance: "auto",
      opacity: 88,
      cue: true,
    }),
  );

  // 停靠在 B（右屏）左侧接缝
  chooseRadio("dock-monitor", "\\\\.\\DISPLAY2");
  chooseRadio("dock-side", "left");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      position: 50,
      triggerSpan: 100,
      followCursor: false,
      enabled: true,
      delayMs: 350,
      side: "left",
      monitor: "\\\\.\\DISPLAY2",
      appearance: "auto",
      opacity: 88,
      cue: true,
    }),
  );

  // 切回“跟随光标”会清除固定屏幕绑定，允许两侧屏幕自动跟随光标触发
  chooseRadio("dock-monitor", "auto");
  await vi.waitFor(() =>
    expect(launcher.configureEdge).toHaveBeenLastCalledWith({
      position: 50,
      triggerSpan: 100,
      followCursor: false,
      enabled: true,
      delayMs: 350,
      side: "left",
      appearance: "auto",
      opacity: 88,
      cue: true,
    }),
  );
});
