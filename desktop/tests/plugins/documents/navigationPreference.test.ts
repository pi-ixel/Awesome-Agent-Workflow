import { it, expect, vi } from "vitest";
import type { Terminal, ILinkProvider } from "@xterm/xterm";
import { navigationPreference as preference } from "../../../src/shared/navigationPreference.ts";
import { registerTerminalLinks } from "../../../src/plugins/terminal/rendering/terminalLinks.ts";
it("does not contact the host on startup, checks support on settings mount and persists an explicit opt-out", async () => {
  const available = vi.fn(() => Promise.resolve(true));
  const release = preference.register(available);
  expect(available).not.toHaveBeenCalled();
  preference.set(true);
  expect(preference.read()).toBe("unavailable");
  const close = preference.inspect();
  await vi.waitFor(() => expect(preference.read()).toBe("off"));
  expect(available).toHaveBeenCalledExactlyOnceWith(false);
  preference.set(true);
  close();
  expect(preference.read()).toBe("on");
  preference.set(false);
  expect(preference.read()).toBe("off");
  release();
  expect(preference.read()).toBe("unavailable");
});
it("routes explicit source locations separately from URLs, rejects parent traversal", () => {
  let handler!: ILinkProvider;
  const term = {
    buffer: {
      active: {
        getLine: (line: number) =>
          line === 1
            ? {
                translateToString: () =>
                  "src/Foo.java:32:1 ../secret.js:4 (D:\\repo\\lib.rs:12) https://example.com/a.js:4",
              }
            : undefined,
      },
    },
    registerLinkProvider: (p: ILinkProvider) => {
      handler = p;
      return { dispose() {} };
    },
  } as unknown as Terminal;
  const open = vi.fn(),
    url = vi.fn();
  registerTerminalLinks(term, url, (ref) => () => {
    open(ref);
  });
  handler.provideLinks(1, (links) => {
    expect(links?.length).toBe(3);
    for (const link of links ?? [])
      link.activate({ preventDefault() {} } as MouseEvent, link.text);
  });
  expect(open.mock.calls).toEqual([
    ["src/Foo.java:32:1"],
    ["D:\\repo\\lib.rs:12"],
  ]);
  expect(url).toHaveBeenCalledWith("https://example.com/a.js:4");
});
it("restores an explicit opt-in after restart only after a new host capability check", async () => {
  const unregister = preference.register(() => Promise.resolve(true));
  const close = preference.inspect();
  await vi.waitFor(() => expect(preference.read()).toBe("off"));
  preference.set(true);
  close();
  unregister();
  sessionStorage.clear();
  const denied = preference.register(() => Promise.resolve(false));
  await Promise.resolve();
  expect(preference.read()).toBe("unavailable");
  denied();
  const resume = vi.fn(() => Promise.resolve(true));
  const release = preference.register(resume);
  await vi.waitFor(() => expect(preference.read()).toBe("on"));
  expect(resume).toHaveBeenCalledExactlyOnceWith(true);
  preference.set(false);
  release();
  const probe = vi.fn(() => Promise.resolve(true));
  preference.register(probe)();
  expect(probe).not.toHaveBeenCalled();
});

it("restores gutter and language switches without restoring host authorization", async () => {
  const { codeOptions } = await import("../../../src/shared/codeOptions.ts");
  const detach = codeOptions.attach({
    run: () =>
      Promise.resolve({
        allowed: true,
        supported: true,
        mask: 14,
        loaded: 1,
        files: 3,
        used: 1,
        stats: null,
      }),
    rebuild: () => Promise.resolve({ complete: true, indexed: 0 }),
    queries: () => [],
  });
  codeOptions.set("gutter", false);
  await codeOptions.run("flags", 14);
  detach();
  vi.resetModules();
  const { codeOptions: restored } =
    await import("../../../src/shared/codeOptions.ts");
  expect(restored.read().gutter).toBe(false);
  expect(restored.allows("Service.java")).toBe(false);
  expect(restored.read().status).toBeUndefined();
  localStorage.removeItem("aaw.code-navigation.options.v1");
});
