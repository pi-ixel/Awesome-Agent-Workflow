// @vitest-environment jsdom
import { IndexIndicator } from "../../../../src/plugins/documents/ui/IndexIndicator.tsx";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { codeOptions } from "../../../../src/shared/codeOptions.ts";
import type { IndexCommand, IndexProgress } from "../../../../src/shared/indexProgress.ts";
import { navigationPreference as pref } from "../../../../src/shared/navigationPreference.ts";
import { HeaderIndicators } from "../../../../src/plugins/workbench/ui/HeaderIndicators.tsx";
import { CodeIntelligenceSettings } from "../../../../src/plugins/workbench/ui/CodeIntelligenceSettings.tsx";

const sample = (phase: IndexProgress["phase"], planned = 0, analyzed = 0, indexed = 0) =>
  ({ phase, planned, analyzed, indexed, elapsedMs: 2000 });
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let dispose: (() => void) | undefined;
async function mount(command: IndexCommand) {
  vi.useFakeTimers();
  const release = pref.register(() => Promise.resolve(true), (publish) => {
    publish("ready");
    return () => {};
  });
  const run = vi.fn((_action: string, mask: number = 15) => Promise.resolve({
    mask, supported: true, allowed: true, persistent: true, used: 1, files: 12, loaded: 1, stats: null,
  }));
  const rebuild = vi.fn(() => Promise.resolve({ complete: true, indexed: 1 }));
  const detach = codeOptions.attach({ run, rebuild, queries: () => [] });
  dispose = () => { pref.set(false); detach(); release(); };
  pref.supported();
  pref.set(true);
  codeOptions.changed(command);
  render(<><HeaderIndicators /><IndexIndicator command={command} root="D:/demo/RuoYi-Vue" /><CodeIntelligenceSettings /></>);
  await advance();
  return { run, rebuild };
}
afterEach(() => {
  cleanup();
  dispose?.();
  vi.useRealTimers();
});

it("按绑定启动一次，扫描不报百分比，展示真实分析、复用数，部分完成不再轮询", async () => {
  const command = vi.fn<IndexCommand>()
    .mockResolvedValueOnce(sample("scanning"))
    .mockResolvedValueOnce(sample("indexing", 12, 6, 4))
    .mockResolvedValue({ ...sample("partial", 12, 11, 7), mapperCandidates: 2, databaseBytes: 5_232_640 });
  await mount(command);
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("正在扫描");
  const stop = screen.getByRole("button", { name: "取消后台索引" });
  const indicator = screen.getByRole("button", { name: "管理当前项目索引" });
  expect(indicator.querySelector("circle")).toBeNull();
  expect(stop.getAttribute("data-hint")).not.toContain("%");
  expect(screen.queryByRole("progressbar", { name: "文件分析进度" })).toBeNull();
  act(() => codeOptions.changed(command));
  await advance(500);
  const bar = screen.getByRole("progressbar", { name: "文件分析进度" });
  expect(indicator.querySelector("circle")?.getAttribute("stroke-dasharray")).toBe("4 12");
  expect(bar.getAttribute("aria-valuemax")).toBe("12");
  expect(bar.getAttribute("aria-valuenow")).toBe("6");
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("可复用 4");
  await advance(5000);
  expect(indicator.hasAttribute("data-hint")).toBe(false);
  fireEvent.focus(indicator);
  expect(screen.getByRole("group", {name:"项目索引进度"}).textContent).toContain("覆盖不完整");
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("覆盖不完整");
  expect(screen.queryByRole("button", { name: "取消后台索引" })).toBeNull();
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("2 个 Mapper XML 候选");
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("索引库 5.23 MB");
  expect(command.mock.calls.flat()).toEqual(["indexStart", "indexStatus", "indexStatus"]);
});

it("未切换的旧编辑器不显示另一项目的索引操作，新项目就绪后图标收起", async () => {
  const previous = vi.fn<IndexCommand>().mockResolvedValue(sample("indexing", 9, 4, 3));
  await mount(previous);
  const indicator = () => screen.queryByRole("button", { name: "管理当前项目索引" });
  expect(indicator()).toBeTruthy();
  const next = vi.fn<IndexCommand>()
    .mockResolvedValueOnce(sample("indexing", 15, 8, 7))
    .mockResolvedValue(sample("ready", 15, 15, 15));
  act(() => codeOptions.changed(next));
  await advance();
  expect(indicator()).toBeNull();
  render(<IndexIndicator command={next} />);
  expect(indicator()?.querySelector("circle")?.getAttribute("stroke-dasharray")).toBe("7 15");
  await advance(500);
  expect(indicator()).toBeNull();
  expect(next.mock.calls.flat()).toEqual(["indexStart", "indexStatus"]);
});

it("取消令未返回的进度过期，切换语言不恢复，只有确认重建才重新启动", async () => {
  let finish!: (v: IndexProgress) => void;
  const delay = new Promise<IndexProgress>((done) => { finish = done; });
  const command = vi.fn<IndexCommand>((op) => op === "indexStatus" ? delay :
    Promise.resolve(sample(op === "indexCancel" ? "cancelled" : "scanning")));
  const { rebuild } = await mount(command);
  await advance(500);
  fireEvent.click(screen.getByRole("button", { name: "取消后台索引" }));
  await advance();
  finish(sample("ready", 333, 333, 333));
  await advance(5000);
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("已取消");
  expect(document.body.textContent).not.toContain("333");
  fireEvent.click(screen.getByLabelText("Java"));
  await advance(5000);
  fireEvent.click(screen.getByText("重建索引"));
  expect(command.mock.calls.flat()).toEqual(["indexStart", "indexStatus", "indexCancel"]);
  fireEvent.click(screen.getByText("确认重建索引"));
  await advance();
  expect(command.mock.calls.flat()).toEqual(["indexStart", "indexStatus", "indexCancel", "indexStart"]);
  expect(rebuild).not.toHaveBeenCalled();
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("正在扫描");
});

it("等待取消确认才允许清理，清理后不自启，换新授权只显示新进度", async () => {
  let cancel!: (v: IndexProgress) => void;
  const stop = new Promise<IndexProgress>((done) => { cancel = done; });
  const task = vi.fn<IndexCommand>((op) => op === "indexCancel" ? stop : Promise.resolve(sample("indexing", 15, 10, 5)));
  const { run } = await mount(task);
  fireEvent.click(screen.getByText("清理缓存"));
  fireEvent.click(screen.getByText("确认清理缓存"));
  await advance(500);
  expect(task.mock.calls.flat()).toEqual(["indexStart", "indexCancel"]);
  expect(run.mock.calls.flat()).not.toContain("clear");
  cancel(sample("cancelled"));
  await advance(5000);
  expect(run.mock.calls.flat()).toContain("clear");
  expect(task).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText("后台索引进度")).toBeNull();
  let finish!: (v: IndexProgress) => void;
  const old = vi.fn<IndexCommand>(() => new Promise<IndexProgress>((done) => { finish = done; }));
  act(() => codeOptions.changed(old));
  await advance();
  act(() => codeOptions.changed());
  const next = vi.fn<IndexCommand>(() => Promise.resolve(sample("ready", 7, 7, 7)));
  act(() => codeOptions.changed(next));
  finish(sample("indexing", 9999, 9999, 9999));
  await advance(5000);
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("可复用 7");
  expect(document.body.textContent).not.toContain("9999");
  expect(old).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledOnce();
});

it("后台失败不降级到旧重建、不泄露异常，关闭后不再读取进度", async () => {
  const task = vi.fn<IndexCommand>()
    .mockResolvedValueOnce(sample("ready", 12, 12, 12))
    .mockRejectedValueOnce(Error("D:/secret"))
    .mockResolvedValue(sample("indexing", 12, 3, 3));
  const { rebuild } = await mount(task);
  fireEvent.click(screen.getByText("重建索引"));
  fireEvent.click(screen.getByText("确认重建索引"));
  await advance();
  expect(rebuild).not.toHaveBeenCalled();
  expect(screen.getByLabelText("后台索引进度").textContent).toContain("未能确认");
  expect(document.body.textContent).not.toContain("secret");
  act(() => codeOptions.changed(() => task("indexStart")));
  await advance();
  fireEvent.click(screen.getByLabelText("本地代码导航与全文搜索"));
  await advance(5000);
  expect(task).toHaveBeenCalledTimes(3);
  expect(screen.queryByLabelText("后台索引进度")).toBeNull();
  expect(screen.queryByRole("button", { name: "取消后台索引" })).toBeNull();
});

it("就绪后立即撤下旧状态，连续文件变更只合并重启一次，解绑取消排队", async () => {
  let changed!: () => void;
  const detach = vi.fn();
  const command = Object.assign(vi.fn<IndexCommand>().mockResolvedValue(sample("ready", 7, 7, 7)), {
    subscribeInvalidation(fn: () => void) {
      changed = fn;
      return detach;
    },
  });
  await mount(command);
  await advance(30000);
  expect(command).toHaveBeenCalledOnce();
  act(() => changed());
  expect(document.body.textContent).not.toContain("索引已就绪");
  await advance(400);
  act(() => changed());
  await advance(400);
  expect(command).toHaveBeenCalledOnce();
  await advance(30000);
  expect(command.mock.calls.flat()).toEqual(["indexStart", "indexStart"]);
  act(() => changed());
  act(() => codeOptions.changed());
  act(() => changed());
  await advance(30000);
  expect(detach).toHaveBeenCalledOnce();
  expect(command).toHaveBeenCalledTimes(2);
});

it("扫描中代次过期自动续建，手工取消后不被文件事件重新启动", async () => {
  let changed!: () => void;
  const command = Object.assign(vi.fn<IndexCommand>()
    .mockResolvedValueOnce(sample("scanning"))
    .mockResolvedValueOnce(sample("invalidated"))
    .mockResolvedValueOnce(sample("indexing"))
    .mockResolvedValue(sample("cancelled")), {
    subscribeInvalidation(fn: () => void) {
      changed = fn;
      return () => {};
    },
  });
  await mount(command);
  await advance(500);
  await advance(800);
  expect(command.mock.calls.flat()).toEqual(["indexStart", "indexStatus", "indexStart"]);
  act(() => changed());
  fireEvent.click(screen.getByRole("button", { name: "取消后台索引" }));
  await advance();
  act(() => changed());
  await advance(30000);
  expect(command.mock.calls.flat()).toEqual(["indexStart", "indexStatus", "indexStart", "indexCancel"]);
});

it("进度卡仅显示授权项目名称和已持久数量，Esc 关闭，换域立即失效", async () => {
  const command = vi.fn<IndexCommand>()
    .mockResolvedValueOnce(sample("scanning"))
    .mockResolvedValue(sample("indexing", 286, 189, 183));
  await mount(command);
  const trigger = screen.getByRole("button", {name:"管理当前项目索引"});
  const card = () => screen.queryByRole("group", {name:"项目索引进度"});
  fireEvent.mouseEnter(trigger);
  expect(card()?.textContent).toContain("RuoYi-Vue");
  expect(card()?.textContent).not.toContain("D:/");
  expect(card()?.querySelector('[role="progressbar"]')).toBeNull();
  await advance(500);
  expect(card()?.textContent).toContain("183 / 286");
  expect(card()?.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe("183");
  expect(card()?.querySelector("button")?.textContent).toContain("管理索引");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(card()).toBeNull();
  fireEvent.focus(trigger);
  expect(card()).toBeTruthy();
  act(() => codeOptions.changed(vi.fn<IndexCommand>().mockResolvedValue(sample("ready"))));
  await advance();
  expect(card()).toBeNull();
});

it("索引失败显示可操作的真实原因，未知异常不暴露本机路径", async () => {
  const command = vi.fn<IndexCommand>().mockResolvedValue({
    ...sample("failed", 100, 3, 2),
    error: "本地索引未完成，缓存卷可用空间或内存预算不足。D:/private",
  });
  await mount(command);
  fireEvent.focus(screen.getByRole("button", { name: "管理当前项目索引" }));
  const card = screen.getByRole("group", { name: "项目索引进度" });
  expect(card.textContent).toContain("磁盘空间或内存预算不足");
  expect(card.textContent).not.toContain("D:/private");
  expect(card.querySelector('[role="progressbar"]')).toBeNull();
});

it.each([
  ["本地索引初始化资源暂时不足", "初始化索引时资源暂时不足"],
  ["diskAdmission", "索引所在磁盘的可用空间不足"],
  ["sqliteWrite", "索引数据库写入失败"],
  ["storage", "索引存储不可用"],
] as const)("区分索引存储失败 %s", async (error, message) => {
  await mount(vi.fn<IndexCommand>().mockResolvedValue({ ...sample("failed", 3, 2, 2), error }));
  fireEvent.focus(screen.getByRole("button", { name: "管理当前项目索引" }));
  const card = screen.getByRole("group", { name: "项目索引进度" });
  expect(card.textContent).toContain(message);
  expect(card.textContent).not.toContain("内存预算");
});

it("单文件内存不足时说明未完成的文件数，保留成功进度", async () => {
  await mount(vi.fn<IndexCommand>().mockResolvedValue({
    ...sample("partial", 3, 2, 2), memoryDeferred: 1,
  }));
  fireEvent.focus(screen.getByRole("button", { name: "管理当前项目索引" }));
  const card = screen.getByRole("group", { name: "项目索引进度" });
  expect(card.textContent).toContain("1 份文件因分析内存不足暂未完成");
  expect(card.textContent).toContain("已分析 2/3 份，可复用 2 份");
  expect(card.textContent).not.toContain("磁盘");
});
