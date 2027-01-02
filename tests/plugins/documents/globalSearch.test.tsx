import "./codeNavigation/searchTiming.ts";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { GlobalSearch } from "../../../src/plugins/documents/search/GlobalSearch.tsx";
import type { DocumentsService } from "../../../src/plugins/documents/service.ts";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("双 Shift 搜索区分空的部分页，旧查询不会覆盖新查询，Ctrl+F 保留", async () => {
  const measure = vi.fn<(name: string) => void>();
  vi.stubGlobal("performance", {
    now: performance.now.bind(performance),
    measure,
    clearMeasures: vi.fn(),
  });
  const root = "D:/fixture";
  const response = {
    complete: true,
    items: [{ name: "old", kind: "method", path: root + "/A.java", line: 1 }],
  };
  let finish!: (value: typeof response) => void;
  const old = new Promise<typeof response>((r) => {
    finish = r;
  });
  const symbols = vi.fn((q: string, progress: (page: { complete: boolean; items: never[] }) => boolean) => {
    if (q !== "old") return Promise.resolve({ complete: false, items: [] });
    progress({ complete: false, items: [] });
    return old;
  });
  const page = vi.fn(() =>
    Promise.resolve({
      entries: [],
      more: false,
      done: true,
      next: 0,
      notice: null,
    }),
  );
  const docs = {
    watch: () => Promise.resolve(vi.fn()),
    openFileSearch: () =>
      Promise.resolve({ page, close: () => Promise.resolve() }),
    codeNavigation: { symbols, root, current: () => true, cancel: vi.fn() },
  } as unknown as DocumentsService;
  render(
    <GlobalSearch
      root={root}
      documents={docs}
      shortcutScope={() => docs}
      current={() => true}
      navigation={{ openPath: vi.fn(), openFileTree: vi.fn() }}
    />,
  );
  expect(fireEvent.keyDown(window, { key: "f", ctrlKey: true })).toBe(true);
  for (let i = 0; i < 2; i++) {
    fireEvent.keyDown(window, { key: "Shift" });
    fireEvent.keyUp(window, { key: "Shift" });
  }
  const input = await screen.findByRole("searchbox");
  fireEvent.change(input, { target: { value: "old" } });
  await waitFor(() =>
    expect(symbols).toHaveBeenCalledWith("old", expect.any(Function)),
  );
  expect(screen.queryByText(/符号覆盖不完整/)).toBeNull();
  expect(screen.getByText("搜索中…")).toBeTruthy();
  fireEvent.change(input, { target: { value: "NEW" } });
  await screen.findByText(/符号覆盖不完整/);
  await act(async () => {
    finish(response);
    await old;
  });
  expect(screen.queryByText("old")).toBeNull();
  expect(screen.queryByText("未找到匹配项")).toBeNull();
  expect(page).toHaveBeenCalledWith("new", 0);
  expect(measure.mock.calls.some(([name]) => name.startsWith("search."))).toBe(
    false,
  );
});
import { navigationForGrant } from "../../../src/plugins/host/filesystem/codeNavigation.ts";
it("符号分页可以前后切换，保留覆盖提示", async () => {
  const root = "D:/fixture";
  const data = (offset: number) => ({
    offset,
    total: 251,
    ticket: 7,
    epoch: 2,
    complete: false,
    items: Array.from({ length: Math.min(150, 251 - offset) }, (_, i) => ({
      name: "Hit" + (i + offset + 1),
      kind: "method",
      path: root + "/A.java",
      line: 1,
    })),
  });
  const grant = navigationForGrant(
    root,
    "s",
    () => true,
    <T,>(_op: string, args?: unknown) =>
      Promise.resolve(data((args as { input: { offset?: number } }).input.offset ?? 0) as T),
  );
  const docs = {
    watch: () => Promise.resolve(vi.fn()),
    openFileSearch: () => Promise.resolve(({
      page: () => Promise.resolve(({
        entries: [],
        more: false,
        done: true,
        next: 0,
        notice: null,
      })),
      close: async () => {},
    })),
    codeNavigation: grant,
  } as unknown as DocumentsService;
  render(
    <GlobalSearch
      root={root}
      documents={docs}
      shortcutScope={() => docs}
      current={() => true}
      navigation={{ openPath: vi.fn(), openFileTree: vi.fn() }}
    />,
  );
  for (let i = 0; i < 2; i++) {
    fireEvent.keyDown(window, { key: "Shift" });
    fireEvent.keyUp(window, { key: "Shift" });
  }
  fireEvent.change(await screen.findByRole("searchbox"), {
    target: { value: "Hit" },
  });
  fireEvent.click(await screen.findByText("下一页"));
  await screen.findByText(/^Hit151 ·/);
  expect(screen.getByText(/^Hit251 ·/)).toBeTruthy();
  expect(screen.queryByText(/^Hit1 ·/)).toBeNull();
  expect(screen.getByText(/符号覆盖不完整/)).toBeTruthy();
  fireEvent.click(screen.getByText("上一页"));
  await screen.findByText(/^Hit1 ·/);
});
it.each(["cancel", "session", "overlay", "epoch"])(
  "迟到的符号页失效 %s",
  async (reason) => {
    let active = true;
    const grant = navigationForGrant(
      "D:/fixture",
      "s",
      () => active,
      <T,>() =>
        Promise.resolve(({
          epoch: reason === "epoch" ? 3 : 2,
          ticket: 7,
          offset: 150,
          items: [],
          complete: false,
        }) as T),
    );
    const p = grant.symbolsPage("hit", { epoch: 2, ticket: 7 }, 150);
    if (reason === "cancel") grant.cancel();
    if (reason === "session") active = false;
    if (reason === "overlay") grant.invalidate();
    await expect(p).rejects.toThrow();
  },
);
