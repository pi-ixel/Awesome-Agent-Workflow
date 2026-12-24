// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { render, fireEvent, act } from "@testing-library/react";
import type { VoiceHost } from "../../../src/contracts/voiceInput/types.ts";
import { Dictation } from "../../../src/plugins/voiceInput/ui/Dictation.tsx";
it("inserts only final text at selection and ignores stale callbacks", () => {
  let deliver = (e: unknown) => {
    void e;
  };
  const commit = vi.fn();
  const input = document.createElement("textarea");
  input.value = "甲乙丙";
  input.setSelectionRange(1, 2);
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn((_: unknown, receive: typeof deliver) => {
      deliver = receive;
      return Promise.resolve();
    }),
  };
  const app = render(
    <Dictation
      host={host}
      field={{
        input,
        draft: "a",
        text: input.value,
        commit,
        lock: vi.fn(),
        disabled: false,
      }}
    />,
  );
  fireEvent.click(app.getByRole("button", { name: "语音输入" }));
  const options = host.start.mock.calls[0]![0] as { task: string };
  act(() => {
    deliver({ ...options, draft: "b", rev: 1, kind: "final", text: "错" });
    deliver({ ...options, rev: 2, kind: "preview", text: "临时" });
  });
  expect(commit).not.toHaveBeenCalled();
  act(() => {
    deliver({ ...options, rev: 3, kind: "final", text: "正确" });
    deliver({ ...options, rev: 3, kind: "final", text: "正确" });
    deliver({ ...options, kind: "done" });
  });
  expect(commit).toHaveBeenCalledExactlyOnceWith("甲正确丙", 3);
});
it("Escape cancels and Enter only stops recording", () => {
  const input = document.createElement("textarea");
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn<VoiceHost["start"]>((options, receive) => {
      receive({
        task: String(options.task),
        draft: String(options.draft),
        segment: 0,
        rev: 1,
        kind: "preview",
        level: 0,
        code: "",
        text: "临时听写",
      });
      return Promise.resolve();
    }),
  };
  const app = render(
    <Dictation
      host={host}
      field={{
        input,
        draft: "test",
        text: "",
        commit: vi.fn(),
        lock: vi.fn(),
        disabled: false,
      }}
    />,
  );
  fireEvent.click(app.getByRole("button", { name: "语音输入" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(host.control).toHaveBeenCalledWith("cancel", expect.any(String));
  expect(app.queryByText(/撤销取消|复制听写文字/)).toBeNull();
  fireEvent.click(app.getByRole("button", { name: "语音输入" }));
  fireEvent.keyDown(window, { key: "Enter" });
  expect(host.control).toHaveBeenLastCalledWith("stop", expect.any(String));
});
it("disabling dictation removes the microphone and keeps settings available", async () => {
  const { Settings } =
    await import("../../../src/plugins/voiceInput/ui/Settings.tsx");
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn(async () => {}),
  };
  const app = render(
    <>
      <Settings host={host} />
      <Dictation
        host={host}
        field={{
          input: null,
          draft: "test",
          text: "",
          commit: vi.fn(),
          lock: vi.fn(),
          disabled: false,
        }}
      />
    </>,
  );
  const hint = () =>
    app.getByRole("button", { name: "语音输入" }).getAttribute("data-hint");
  expect(hint()).toBe("语音输入（Ctrl+Shift+D）");
  const shortcut = app.getByLabelText("快捷键");
  expect(app.getAllByRole("switch")).toHaveLength(3);
  expect(app.getByRole("button", { name: "测量底噪" })).toBeTruthy();
  expect(app.queryByText("恢复默认")).toBeNull();
  expect(shortcut.textContent).toBe("Ctrl + Shift + D");
  fireEvent.click(shortcut);
  fireEvent.keyDown(shortcut, { key: "k", altKey: true });
  expect(hint()).toBe("语音输入（Alt+K）");
  fireEvent.click(shortcut);
  fireEvent.keyDown(shortcut, { key: "Backspace" });
  expect(hint()).toBe("语音输入");
  fireEvent.click(shortcut);
  fireEvent.keyDown(shortcut, { key: "d", ctrlKey: true, shiftKey: true });
  expect(host.start).not.toHaveBeenCalled();
  fireEvent.contextMenu(shortcut);
  fireEvent.click(await app.findByRole("menuitem", { name: "清除快捷键" }));
  expect(hint()).toBe("语音输入");
  fireEvent.contextMenu(shortcut);
  fireEvent.click(await app.findByRole("menuitem", { name: "恢复默认快捷键" }));
  expect(hint()).toBe("语音输入（Ctrl+Shift+D）");
  fireEvent.contextMenu(app.getByRole("button", { name: "语音输入" }));
  const system = await app.findByRole("menuitemradio", { name: "跟随系统" });
  expect(system.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(system);
  fireEvent.click(app.getByLabelText("启用语音输入"));
  expect(app.queryByRole("button", { name: "语音输入" })).toBeNull();
  fireEvent.click(app.getByLabelText("启用语音输入"));
  expect(app.getByRole("button", { name: "语音输入" })).toBeTruthy();
});
it("starts capture on pointer down and stops at the 300 ms threshold", () => {
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn(async () => {}),
  };
  const app = render(
    <Dictation
      host={host}
      field={{
        input: document.createElement("textarea"),
        draft: "test",
        text: "",
        commit: vi.fn(),
        lock: vi.fn(),
        disabled: false,
      }}
    />,
  );
  const now = vi.spyOn(performance, "now").mockReturnValue(20);
  try {
    fireEvent.pointerDown(app.getByRole("button", { name: "语音输入" }), {
      button: 0,
    });
    expect(host.start).toHaveBeenCalledOnce();
    now.mockReturnValue(320);
    fireEvent.pointerUp(window, { button: 0 });
    expect(host.control).toHaveBeenCalledWith("stop", expect.any(String));
  } finally {
    now.mockRestore();
  }
});
it("does not download a damaged resource until the size is confirmed", async () => {
  const { Settings } =
    await import("../../../src/plugins/voiceInput/ui/Settings.tsx");
  const resources = vi.fn((action: string) =>
    Promise.resolve(
      action === "check" ? "repair:dictionary.json · 0.12 MiB" : "内置模型",
    ),
  );
  const host = {
    resources,
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn(async () => {}),
  };
  const app = render(<Settings host={host} project="demo" />);
  fireEvent.click(app.getByText("检测并修复"));
  const confirm = await app.findByText("确认修复");
  expect(resources).not.toHaveBeenCalledWith("repair");
  expect(app.getByText(/0.12 MiB/)).toBeTruthy();
  fireEvent.click(confirm);
  expect(resources).toHaveBeenCalledWith("repair");
});
it("previews a signed resource and waits for explicit import", async () => {
  const { Settings } =
    await import("../../../src/plugins/voiceInput/ui/Settings.tsx");
  const resources = vi.fn((action: string) =>
    Promise.resolve(action === "preview" ? "词典 1.1.0" : "本地模型"),
  );
  const host = {
    resources,
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn(async () => {}),
  };
  const app = render(<Settings host={host} project="demo" />);
  fireEvent.click(app.getByText("导入资源包"));
  const confirm = await app.findByText("确认导入");
  expect(resources).not.toHaveBeenCalledWith("import");
  fireEvent.click(confirm);
  expect(resources).toHaveBeenCalledWith("import");
});
it("keeps project entries separate from global entries", async () => {
  const { Settings } =
    await import("../../../src/plugins/voiceInput/ui/Settings.tsx");
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn(async () => {}),
  };
  const app = render(<Settings host={host} project="demo" />);
  fireEvent.click(app.getByText("管理词典"));
  fireEvent.click(app.getByText("当前项目"));
  fireEvent.click(app.getByText("新增词条"));
  fireEvent.change(app.getByLabelText("标准术语"), {
    target: { value: "WebView2" },
  });
  fireEvent.change(app.getByLabelText("易混词"), {
    target: { value: "网页二" },
  });
  fireEvent.click(app.getByText("保存"));
  expect(app.getByText(/WebView2/)).toBeTruthy();
  fireEvent.click(app.getByText("全局"));
  expect(app.queryByText(/WebView2/)).toBeNull();
});
it("releases a resident idle engine when dictation is disabled", async () => {
  const { Settings } =
    await import("../../../src/plugins/voiceInput/ui/Settings.tsx");
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn(async () => {}),
  };
  const app = render(<Settings host={host} />);
  fireEvent.click(app.getByLabelText("启用语音输入"));
  expect(host.control).toHaveBeenCalledWith("shutdown", "");
  fireEvent.click(app.getByLabelText("启用语音输入"));
});
it("finishes into the original draft when its input unmounts", () => {
  let deliver: (v: unknown) => void = () => {};
  const background = vi.fn();
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn((_: unknown, f: typeof deliver) => {
      deliver = f;
      return Promise.resolve();
    }),
  };
  const app = render(
    <Dictation
      host={host}
      field={{
        input: document.createElement("textarea"),
        draft: "old",
        text: "",
        commit: vi.fn(),
        background,
        lock: vi.fn(),
        disabled: false,
      }}
    />,
  );
  fireEvent.click(app.getByRole("button", { name: "语音输入" }));
  const opt = host.start.mock.calls[0]![0] as { task: string };
  app.unmount();
  expect(host.control).toHaveBeenCalledWith("stop", opt.task);
  deliver({ ...opt, rev: 1, kind: "final", text: "原会话" });
  deliver({ ...opt, kind: "done" });
  expect(background).toHaveBeenCalledExactlyOnceWith("原会话", "");
});
it("retries an interrupted engine once, warns about missing speech and keeps finals", () => {
  const callbacks: ((event: unknown) => void)[] = [];
  const commit = vi.fn();
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn((_: unknown, f: (v: unknown) => void) => {
      callbacks.push(f);
      return Promise.resolve();
    }),
  };
  const app = render(
    <Dictation
      host={host}
      field={{
        input: document.createElement("textarea"),
        draft: "old",
        text: "",
        commit,
        lock: vi.fn(),
        disabled: false,
      }}
    />,
  );
  fireEvent.click(app.getByRole("button", { name: "语音输入" }));
  const event = (i: number, kind: string) =>
    callbacks[i]!({
      ...(host.start.mock.calls[i]![0] as object),
      kind,
      rev: 1,
      text: "已定稿",
      code: "crash",
    });
  act(() => {
    event(0, "recording");
    event(0, "final");
    event(0, "error");
  });
  expect(host.start).toHaveBeenCalledTimes(2);
  act(() => {
    event(0, "final");
    event(1, "error");
  });
  expect(host.start).toHaveBeenCalledTimes(2);
  expect(commit).toHaveBeenCalledExactlyOnceWith("已定稿", 3);
  expect(app.getByText(/可能丢失/)).toBeTruthy();
});
it("does not trigger dictation during shortcut editing or composition", () => {
  const host = {
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
    start: vi.fn(async () => {}),
  };
  const app = render(
    <>
      <input aria-label="快捷键" />
      <Dictation
        host={host}
        field={{
          input: document.createElement("textarea"),
          draft: "old",
          text: "",
          commit: vi.fn(),
          lock: vi.fn(),
          disabled: false,
        }}
      />
    </>,
  );
  fireEvent.keyDown(app.getByLabelText("快捷键"), {
    ctrlKey: true,
    shiftKey: true,
    key: "D",
  });
  fireEvent.keyDown(window, {
    ctrlKey: true,
    shiftKey: true,
    key: "D",
    isComposing: true,
  });
  expect(host.start).not.toHaveBeenCalled();
});
it("keeps preparation separate, rejects reordered segments, and suppresses held Enter after done", () => {
  vi.useFakeTimers();
  try {
    let receive: (event: unknown) => void = () => {};
    const input = document.createElement("textarea");
    const preview = vi.fn(),
      checkpoint = vi.fn(),
      commit = vi.fn();
    const host = {
      devices: () => Promise.resolve([]),
      start: vi.fn((_: unknown, cb: typeof receive) => {
        receive = cb;
        return Promise.resolve();
      }),
      control: vi.fn(async () => {}),
    };
    const app = render(
      <Dictation
        host={host}
        field={{
          input,
          draft: "a",
          text: "",
          preview,
          checkpoint,
          commit,
          lock: vi.fn(),
          disabled: false,
        }}
      />,
    );
    fireEvent.click(app.getByLabelText("语音输入"));
    expect(app.queryByLabelText("确认听写")).toBeNull();
    const options = host.start.mock.calls[0]![0] as object;
    const emit = (e: object) => act(() => receive({ ...options, ...e }));
    emit({ kind: "recording" });
    const button = app.getByLabelText("确认听写");
    expect(button.querySelectorAll(".voice-bars i")).toHaveLength(5);
    emit({ kind: "level", level: 0.5 });
    expect(
      button.querySelector(".voice-bars")?.getAttribute("style"),
    ).toContain("scaleY");
    emit({ kind: "final", rev: 1, segment: 1, text: "乱序" });
    emit({ kind: "final", rev: 2, segment: 0, text: "甲" });
    emit({ kind: "final", rev: 3, segment: 0, text: "重复" });
    emit({ kind: "preview", rev: 4, segment: 1, text: "乙" });
    expect(checkpoint).toHaveBeenCalledExactlyOnceWith("甲");
    expect(preview).toHaveBeenLastCalledWith({
      before: "甲",
      temporary: "乙",
      after: "",
    });
    fireEvent.keyDown(window, { key: "Enter" });
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(app.queryByText("正在整理最后一段…")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(app.getByText("正在整理最后一段…")).toBeTruthy();
    emit({ kind: "final", rev: 5, segment: 1, text: "丙" });
    emit({ kind: "done" });
    expect(commit).toHaveBeenCalledExactlyOnceWith("甲丙", 2);
    expect(fireEvent.keyDown(window, { key: "Enter", repeat: true })).toBe(
      false,
    );
    fireEvent.keyUp(window, { key: "Enter" });
    expect(fireEvent.keyDown(window, { key: "Enter" })).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
it("protects editing shortcuts and microphone choices during recording", async () => {
  const { Settings } =
    await import("../../../src/plugins/voiceInput/ui/Settings.tsx");
  const host = {
    devices: () => Promise.resolve([{ id: 5, name: "外接麦克风" }]),
    start: vi.fn(async () => {}),
    control: vi.fn(() => Promise.reject(Error("occupied"))),
  };
  const app = render(<Settings host={host} />);
  const keys = app.getByLabelText("快捷键");
  const old = keys.textContent;
  fireEvent.click(keys);
  expect(app.getByText("请按下组合键…")).toBeTruthy();
  fireEvent.keyDown(keys, { key: "Control", ctrlKey: true });
  fireEvent.keyDown(keys, { key: "Shift", ctrlKey: true, shiftKey: true });
  expect(keys.textContent).toContain("Ctrl + Shift +");
  fireEvent.keyUp(keys, { key: "Shift", ctrlKey: true });
  expect(keys.textContent).not.toContain("Shift");
  fireEvent.keyDown(keys, { key: "Escape" });
  expect(keys.textContent).toBe(old);
  fireEvent.click(keys);
  fireEvent.keyDown(keys, { ctrlKey: true, key: "v" });
  expect(app.getByText(/与现有快捷键冲突/)).toBeTruthy();
  fireEvent.blur(keys);
  expect(keys.textContent).toBe(old);
  fireEvent.click(app.getByLabelText("麦克风"));
  fireEvent.click(await app.findByText("外接麦克风"));
  expect(await app.findByText(/请先结束听写/)).toBeTruthy();
  expect(app.getByText("跟随系统")).toBeTruthy();
});

it("only releases hold dictation on a member of the captured chord", async () => {
  const { save, defaults } =
    await import("../../../src/plugins/voiceInput/ui/preferences.ts");
  save({ mode: "hold" });
  const host = {
    start: vi.fn(async () => {}),
    control: vi.fn(async () => {}),
    devices: () => Promise.resolve([]),
  };
  const app = render(
    <Dictation
      host={host}
      field={{
        input: document.createElement("textarea"),
        draft: "d",
        text: "",
        commit: vi.fn(),
        lock: vi.fn(),
        disabled: false,
      }}
    />,
  );
  try {
    fireEvent.keyDown(window, { key: "D", ctrlKey: true, shiftKey: true });
    expect(host.start).toHaveBeenCalledOnce();
    fireEvent.keyUp(window, { key: "Alt" });
    expect(host.control).not.toHaveBeenCalled();
    fireEvent.keyUp(window, { key: "Shift" });
    fireEvent.keyUp(window, { key: "d" });
    expect(host.control).toHaveBeenCalledExactlyOnceWith(
      "stop",
      expect.any(String),
    );
  } finally {
    app.unmount();
    save(defaults);
  }
});

it.each(["mic", "shortcut"])(
  "switches from %s to the other control once",
  (first) => {
    const host = {
      start: vi.fn<VoiceHost["start"]>((opts, receive) => {
        receive({
          task: String(opts.task),
          draft: String(opts.draft),
          kind: "recording",
          rev: 1,
          level: 0,
          text: "",
          code: "",
        });
        return Promise.resolve();
      }),
      control: vi.fn(async () => {}),
      devices: () => Promise.resolve([]),
    };
    const app = render(
      <Dictation
        host={host}
        field={{
          input: document.createElement("textarea"),
          draft: "d",
          text: "",
          commit: vi.fn(),
          lock: vi.fn(),
          disabled: false,
        }}
      />,
    );
    const chord = { key: "D", ctrlKey: true, shiftKey: true };
    const shortcut = () => {
      fireEvent.keyDown(window, chord);
      fireEvent.keyDown(window, { ...chord, repeat: true });
      fireEvent.keyUp(window, chord);
    };
    if (first === "mic") {
      fireEvent.pointerDown(app.getByLabelText("语音输入"), {
        button: 0,
        pointerId: 1,
      });
      fireEvent.pointerUp(window, { pointerId: 1 });
    } else shortcut();
    expect(host.control).not.toHaveBeenCalled();
    if (first === "mic") shortcut();
    else fireEvent.click(app.getByLabelText("确认听写"));
    expect(host.start).toHaveBeenCalledOnce();
    expect(host.control).toHaveBeenCalledExactlyOnceWith(
      "stop",
      expect.any(String),
    );
  },
);

function recoveryApp(host: VoiceHost) {
  return render(
    <Dictation
      host={host}
      field={{
        input: document.createElement("textarea"),
        draft: "recover",
        text: "",
        commit: vi.fn(),
        lock: vi.fn(),
        disabled: false,
      }}
    />,
  );
}

it("keeps restart available after enumeration failure and probes without recording", async () => {
  const host = {
    devices: vi
      .fn()
      .mockRejectedValueOnce("process:devices_exit:1")
      .mockResolvedValue([{ id: 0, name: "Mic" }]),
    start: vi.fn(),
    control: vi.fn(async () => {}),
  };
  const app = recoveryApp(host);
  fireEvent.contextMenu(app.getByRole("button", { name: "语音输入" }));
  await app.findByText("无法获取麦克风列表");
  fireEvent.click(app.getByText("重启语音服务"));
  await app.findByText("语音服务已重启，麦克风列表已刷新");
  expect(host.control).toHaveBeenCalledExactlyOnceWith("restart", "");
  expect(host.devices).toHaveBeenCalledTimes(2);
  expect(host.start).not.toHaveBeenCalled();
});

it.each([
  ["process:start_spawn:1450", 2, "系统错误 1450"],
  ["communication:start_write:232", 2, "系统错误 232"],
  ["resource:start_spawn:2", 1, "语音组件缺失"],
  ["denied:start_spawn:5", 1, "系统拒绝启动"],
  ["occupied", 1, "其他窗口正在听写"],
  ["unsupported", 1, "当前版本不包含语音输入"],
  ["unexpected failure", 1, "语音暂不可用，原因已记入诊断日志"],
] as const)("limits recovery for %s", async (code, count, message) => {
  const host = {
    devices: vi.fn(),
    control: vi.fn(),
    start: vi.fn().mockRejectedValue(new Error(code)),
  };
  const app = recoveryApp(host);
  fireEvent.click(app.getByRole("button", { name: "语音输入" }));
  await app.findByText(new RegExp(message));
  expect(host.start).toHaveBeenCalledTimes(count);
});
