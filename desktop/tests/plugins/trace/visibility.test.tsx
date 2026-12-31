import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { panelSession } from "../../helpers/panelLocation.tsx";
import type { TraceHost } from "../../../src/contracts/trace/types.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import { openTrace } from "../../../src/plugins/trace/service.ts";
import { TracePanel } from "../../../src/plugins/trace/ui/TracePanel.tsx";
import { createTraceHost } from "../../../src/plugins/host/adapters/trace.ts";
import { StepDetail } from "../../../src/plugins/trace/ui/StepDetail.tsx";
import { openChrysTrace } from "../../../src/plugins/trace/chrys/reader.ts";
import { chrysFixture } from "./chrysFixture.ts";

it("切换工作台标签后保留原先查看的轮次", async () => {
  const read = vi.fn(() => Promise.resolve(chrysFixture()));
  const service = {
    open: (target: Parameters<TraceHost["sources"]>[0]) =>
      openChrysTrace(read, target),
  };
  const watch = () => () => {};
  const panel = (visible: boolean) => (
    <TracePanel
      visible={visible}
      target={{
        sessionId: "s",
        cwd: "local",
        workspacePath: "project",
        agentId: "chrys",
        agentKey: "chrys",
      }}
      service={service}
      watch={watch}
    />
  );
  const wrapper = panelSession();
  const view = render(panel(true), { wrapper });
  fireEvent.click(
    await screen.findByRole("button", { name: "第 2 轮 · 你好" }),
  );
  expect(await screen.findByText("你好！")).toBeVisible();
  view.rerender(panel(false));
  expect(screen.queryByRole("region", { name: "轨迹" })).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  view.rerender(panel(true));
  expect(await screen.findByText("你好！")).toBeVisible();
  expect(read).toHaveBeenCalledTimes(2);
  view.unmount();
  render(panel(true), { wrapper });
  expect(await screen.findByText("你好！")).toBeVisible();
});

it("打开详情时合并正文读取，思考内容等展开后再读取", async () => {
  const blocks = Array.from({ length: 17 }, (_, index) => ({
    index,
    type: index === 7 ? "thinking" : "text",
  }));
  const details = Object.fromEntries(
    blocks.map(({ index }) => [
      index,
      { text: "片段" + index, truncated: false },
    ]),
  );
  const invoke = vi.fn().mockResolvedValue(details);
  const reader = openTrace(createTraceHost(invoke), {
    cwd: "local",
    sessionId: "s",
  });
  const row = { at: 40, fingerprint: "hash", type: "assistant", blocks };
  render(
    <StepDetail
      step={{
        id: "m",
        round: "p",
        source: "main",
        title: "回复",
        tools: [],
        rows: [{ source: "main", row }],
      }}
      reader={reader}
      retries={new Set()}
      onAgent={() => {}}
    />,
  );
  await screen.findByText("片段16");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0]?.[1]).toMatchObject({
    request: {
      blocks: blocks.filter((b) => b.type === "text").map((b) => b.index),
    },
  });
  expect(screen.queryByText("片段7")).toBeNull();
  fireEvent.click(screen.getByText("思考过程"));
  await screen.findByText("片段7");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke.mock.calls[1]?.[1]).toMatchObject({ request: { blocks: [7] } });
});

it("隐藏期间不打开文件，取消轮末重试，迟到的旧会话结果不会覆盖新会话", async () => {
  vi.useFakeTimers();
  try {
    type Watch = ProjectService["sessions"]["watchEvents"];
    type Manifest = Awaited<ReturnType<TraceHost["sources"]>>;
    let finish!: (value: Manifest) => void;
    const pending = new Promise<Manifest>((resolve) => {
      finish = resolve;
    });
    const sources = vi.fn<TraceHost["sources"]>((target) =>
      target.sessionId === "A" ? pending : Promise.resolve({ missing: true }),
    );
    const page = vi.fn<TraceHost["page"]>();
    const host: TraceHost = { sources, page, verify: vi.fn(), detail: vi.fn() };
    let listener: Parameters<Watch>[1] | undefined;
    const watch: Watch = (_target, receive) => {
      listener = receive;
      return () => {
        listener = undefined;
      };
    };
    const service = {
      open: (target: Parameters<TraceHost["sources"]>[0]) =>
        openTrace(host, target),
    };
    const panel = (id: string, visible: boolean) => (
      <TracePanel
        key={id}
        visible={visible}
        service={service}
        watch={watch}
        target={{
          sessionId: id,
          cwd: "local",
          workspacePath: "project",
          agentKey: "agent",
        }}
      />
    );
    const view = render(panel("A", false));
    expect(sources).not.toHaveBeenCalled();
    view.rerender(panel("A", true));
    expect(sources).toHaveBeenCalledTimes(1);
    listener?.({ type: "turn_ended", sessionId: "A", stopReason: null });
    view.rerender(panel("B", false));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(sources).toHaveBeenCalledTimes(1);
    view.rerender(panel("B", true));
    await act(async () => {
      finish({
        sources: [{ name: "main", size: 10, created: null, modified: null }],
      });
      await pending;
    });
    expect(sources).toHaveBeenCalledTimes(2);
    expect(page).not.toHaveBeenCalled();
    expect(screen.getByText("尚未找到本会话的轨迹文件。")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});
