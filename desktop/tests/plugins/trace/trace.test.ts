import { expect, it, vi } from "vitest";
import {
  buildTrace,
  tokenTotals,
  toolLocation,
  type Stream,
} from "../../../src/plugins/trace/model/index.ts";
import { openTrace } from "../../../src/plugins/trace/service.ts";
import { createTraceHost } from "../../../src/plugins/host/adapters/trace.ts";
import type {
  RecordSummary,
  TraceHost,
} from "../../../src/contracts/trace/types.ts";
function stream(name: string, records: Partial<RecordSummary>[]): Stream {
  return {
    file: { name, size: records.length, created: "1", modified: "2" },
    rows: records.map((r, i) => ({
      fingerprint: "h" + i,
      at: i,
      type: "assistant",
      ...r,
    })),
    offset: records.length,
    partial: false,
  };
}
const user = {
  type: "user",
  uuid: "u",
  promptId: "p",
  isUserPrompt: true,
  title: "验证索引",
};
it("连续技能注入保留首条输入、轮次顺序与跨视图归属", () => {
  const main = stream("main", [
    user,
    {
      uuid: "pre",
      parentUuid: "u",
      messageId: "pre",
      usage: { input_tokens: 2, output_tokens: 1 },
    },
    { ...user, uuid: "skill", parentUuid: "pre", title: "注入一" },
    { ...user, uuid: "skill2", logicalParentUuid: "skill", title: "注入二" },
    {
      parentUuid: "skill2",
      messageId: "m",
      usage: { input_tokens: 5, output_tokens: 2 },
      blocks: [
        {
          type: "tool_use",
          index: 0,
          name: "Read",
          id: "read",
          path: "one.ts",
        },
      ],
    },
    { ...user, uuid: "u2", promptId: "q", title: "第二条请求" },
    {
      parentUuid: "u2",
      messageId: "next",
      usage: { input_tokens: 3, output_tokens: 1 },
    },
    { parentUuid: "missing", uuid: "lost" },
  ]);
  const child = stream("agent-x", [
    { type: "user", promptId: "p" },
    { messageId: "x" },
  ]);
  const model = buildTrace(
    new Map([
      ["agent-x", child],
      ["main", main],
    ]),
  );
  expect(model.rounds.map((r) => r.title)).toEqual(["验证索引", "第二条请求"]);
  expect(model.rounds.map((r) => r.totals?.total)).toEqual([10, 4]);
  expect(model.rounds[0]?.user?.row.uuid).toBe("u");
  expect(model.orphan.steps.map((s) => s.rows[0]?.row.uuid)).toEqual(["lost"]);
  expect(model.files[0]?.step).toBe(model.rounds[0]?.steps[1]);
  expect(model.agents[0]?.round).toBe("p");
});

it("分叉后仅凭唯一匹配的启动记录归属子代理，嵌套启动顺序无关", () => {
  const launch = (
    id: string,
    agentId: string,
    parentUuid: string,
  ): Partial<RecordSummary>[] => [
    {
      uuid: id,
      parentUuid,
      blocks: [{ type: "tool_use", index: 0, id, name: "Agent" }],
    },
    {
      type: "user",
      parentUuid: id,
      promptId: "p",
      blocks: [{ type: "tool_result", index: 0, tool_use_id: id, agentId }],
    },
  ];
  const main = stream("main", [
    user,
    { ...user, uuid: "u2", promptId: "q" },
    { ...user, uuid: "branch", parentUuid: "u2" },
    ...launch("good", "x", "u"),
    ...launch("one", "conflict", "u"),
    ...launch("two", "conflict", "branch"),
    ...launch("orphan", "unowned", "branch"),
    ...launch("same", "duplicate", "u"),
    ...launch("same", "duplicate", "u"),
  ]);
  const sub = (id: string, rows: Partial<RecordSummary>[] = [{}]) =>
    stream("agent-" + id, [{ type: "user", promptId: "p" }, ...rows]);
  const streams = [
    sub("nested"),
    sub("x", launch("nested-call", "nested", "input")),
    sub("conflict"),
    sub("unowned"),
    sub("duplicate"),
    sub("id-only"),
    main,
  ];
  const model = buildTrace(new Map(streams.map((s) => [s.file.name, s])));
  expect(model.agents.map((a) => [a.id, a.round])).toEqual([
    ["nested", "p"],
    ["x", "p"],
    ["conflict", undefined],
    ["unowned", undefined],
    ["duplicate", undefined],
    ["id-only", undefined],
  ]);
  expect(
    model.steps.flatMap((s) =>
      s.tools.flatMap((t) => (t.agent ? [t.agent] : [])),
    ),
  ).toEqual(["nested", "x"]);
  expect(model.orphan.steps.some((s) => s.rows[0]?.row.uuid === "orphan")).toBe(
    true,
  );
  expect(model.rounds[1]?.steps).toHaveLength(0);
  for (const a of model.agents)
    expect(a.steps.every((s) => s.round === (a.round ?? ""))).toBe(true);
});
it("仅将真实用户输入作为轮次，按调用去重，忽略压缩摘要并保留断链", () => {
  const m = buildTrace(
    new Map([
      [
        "main",
        stream("main", [
          user,
          {
            ...user,
            uuid: "summary",
            promptId: "fake",
            isCompactSummary: true,
          },
          {
            uuid: "a",
            parentUuid: "u",
            messageId: "m",
            usage: { input_tokens: 7, output_tokens: 2 },
          },
          {
            uuid: "b",
            parentUuid: "a",
            messageId: "m",
            usage: { input_tokens: 7, output_tokens: 3 },
          },
          { uuid: "lost", parentUuid: "none" },
          { uuid: "cycle", parentUuid: "cycle" },
        ]),
      ],
    ]),
  );
  expect(m.rounds).toHaveLength(1);
  expect(m.rounds[0]!.steps).toHaveLength(1);
  expect(m.rounds[0]!.steps[0]!.usage?.output_tokens).toBe(3);
  expect(m.orphan.steps).toHaveLength(2);
  expect(tokenTotals(m.rounds[0]!.steps)).toEqual({
    input: 7,
    output: 3,
    total: 10,
  });
  expect(tokenTotals(m.orphan.steps)).toBeUndefined();
});
it("各来源内关联工具与指标，并行子代理只在确认归属时关联", () => {
  const time = "2026-11-29T10:24:01Z";
  const main = stream("main", [
    user,
    {
      uuid: "a",
      parentUuid: "u",
      timestamp: time,
      messageId: "m",
      blocks: [
        { type: "tool_use", index: 0, id: "x", name: "Edit", path: "a.ts" },
        {
          type: "tool_use",
          index: 1,
          id: "unanswered",
          name: "Read",
          path: "b.ts",
        },
      ],
    },
    {
      type: "user",
      parentUuid: "a",
      promptId: "p",
      timestamp: "2026-11-29T10:24:02Z",
      blocks: [
        {
          type: "tool_result",
          index: 0,
          tool_use_id: "x",
          added: 2,
          removed: 1,
          is_error: false,
        },
      ],
    },
  ]);
  const obs = stream("obs", [
    {
      type: "query-metrics",
      agent_id: "main",
      message_id: "m",
      request_seq: 2,
      ttft_ms: 300,
    },
    {
      type: "query-metrics",
      agent_id: "main",
      message_id: "m",
      request_seq: 1,
      ttft_ms: 200,
    },
    {
      type: "context-snapshot",
      agent_id: "main",
      request_seq: 2,
      usage_percent: 16,
    },
  ]);
  const m = buildTrace(
    new Map([
      ["main", main],
      ["obs", obs],
      [
        "agent-a",
        stream("agent-a", [
          { type: "user", promptId: "p" },
          { messageId: "m" },
        ]),
      ],
      [
        "agent-b",
        stream("agent-b", [
          { type: "user", promptId: "other" },
          { messageId: "m" },
        ]),
      ],
    ]),
  );
  expect(m.rounds[0]?.context).toBe(16);
  expect(m.rounds[0]?.steps[0]?.metric?.ttft_ms).toBe(300);
  expect(m.files[0]?.tool).toMatchObject({
    duration: 1000,
    approx: true,
    result: { block: { added: 2, removed: 1 } },
  });
  expect(m.files[1]?.tool.result).toBeUndefined();
  expect(m.agents[0]?.round).toBe("p");
  expect(m.agents[1]?.round).toBeUndefined();
  expect(m.agents[0]?.steps[0]?.metric).toBeUndefined();
});
it("索引仅从上次完整行的位置续读，文件替换时重建，旧请求可丢弃", async () => {
  let size = 1,
    created = "a";
  const rows = stream("main", [user, { parentUuid: "u", uuid: "a" }]).rows;
  const page = vi.fn<TraceHost["page"]>((_target, _source, offset, { end }) =>
    Promise.resolve({
      rows: rows.slice(offset, end),
      next: end,
      fingerprint: rows[end - 1]!.fingerprint,
      pending: false,
      partial: false,
    }),
  );
  const detail = vi.fn();
  const host: TraceHost = {
    verify: vi.fn().mockResolvedValue("old-prefix"),
    sources: () =>
      Promise.resolve({
        sources: [{ name: "main", size, created, modified: String(size) }],
      }),
    page,
    detail,
  };
  const reader = openTrace(host, { sessionId: "sid", cwd: "D:/project" });
  const initial = await reader.refresh();
  expect(await reader.refresh()).toBe(initial);
  expect(page).toHaveBeenCalledTimes(1);
  size = 2;
  await reader.refresh();
  expect(page.mock.calls.at(-1)?.[2]).toBe(1);
  created = "b";
  await reader.refresh();
  expect(page.mock.calls.at(-1)?.[2]).toBe(0);
  expect(await reader.refresh(() => false)).toBeUndefined();
  expect(detail).not.toHaveBeenCalled();
});

it("分段上报按字段保留最后一个已确认值，包括重置为零", () => {
  const call = { type: "assistant", parentUuid: "u", messageId: "m" };
  const model = buildTrace(
    new Map([
      [
        "main",
        stream("main", [
          user,
          { ...call, usage: { input_tokens: 7, cache_read_input_tokens: 2 } },
          { ...call, usage: { output_tokens: 3 } },
          { ...call, usage: { cache_read_input_tokens: 0 } },
        ]),
      ],
    ]),
  );
  expect(model.steps[0]?.usage).toEqual({
    input_tokens: 7,
    output_tokens: 3,
    cache_read_input_tokens: 0,
  });
  expect(model.rounds[0]?.totals?.total).toBe(10);
});
it("同一次调用从后续片段分别补齐模型和提供方", () => {
  const call = { parentUuid: "u", messageId: "m" };
  const { steps } = buildTrace(
    new Map([
      [
        "main",
        stream("main", [
          user,
          call,
          { ...call, model: "模型" },
          { ...call, _cac_providerId: "提供方" },
          call,
        ]),
      ],
    ]),
  );
  expect(steps).toHaveLength(1);
  expect(steps[0]).toMatchObject({ model: "模型", provider: "提供方" });
});

it("同一行同时展开的 16 个块只读一次，其他行和稍后展开的块独立读取", async () => {
  const indices = Array.from({ length: 16 }, (_, i) => i);
  const details = Object.fromEntries(
    indices.map((i) => [i, { text: String(i), truncated: false }]),
  );
  const invoke = vi.fn().mockResolvedValue(details);
  const host = createTraceHost(invoke);
  const target = { cwd: "work", sessionId: "s" };
  const read = (index: number, offset = 20) =>
    host.detail(target, "main", offset, "hash", index);
  const result = await Promise.all([
    ...indices.map((i) => read(i)),
    read(1),
    read(2, 90),
  ]);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke.mock.calls[0]?.[1]).toMatchObject({
    request: { offset: 20, blocks: indices },
  });
  expect(result.map((r) => r.text)).toEqual([...indices, 1, 2].map(String));
  invoke.mockRejectedValueOnce(new Error("读取失败"));
  await expect(read(0)).rejects.toThrow("读取失败");
  await expect(read(0)).resolves.toEqual(details[0]);
  expect(invoke).toHaveBeenCalledTimes(4);
});
it("重复和缺失 ID 的文件调用都保留，各自定位，结果与耗时不串用", () => {
  const blocks = ["a", "b", "c"].map((path, index) => ({
    path,
    index,
    type: "tool_use",
    name: "Edit",
    id: index < 2 ? "duplicate" : undefined,
  }));
  const main = stream("main", [
    user,
    { parentUuid: "u", blocks },
    {
      type: "user",
      promptId: "p",
      blocks: [
        { type: "tool_result", index: 0, tool_use_id: "duplicate", added: 7 },
      ],
    },
  ]);
  const obs = stream("obs", [
    {
      type: "tool-metrics",
      agent_id: "main",
      tool_use_id: "duplicate",
      duration_ms: 100,
    },
  ]);
  const { files } = buildTrace(
    new Map([
      ["main", main],
      ["obs", obs],
    ]),
  );
  expect(files.map((f) => f.path)).toEqual(["a", "b", "c"]);
  expect(new Set(files.map((f) => toolLocation(f.tool))).size).toBe(3);
  expect(
    files.every(
      (f) => f.tool.result === undefined && f.tool.duration === undefined,
    ),
  ).toBe(true);
});
it("文件原地重写并增长时重新建立索引", async () => {
  const tail = { ...user, promptId: "tail", uuid: "tail", title: "相同末行" };
  let contents = [user, tail];
  const host: TraceHost = {
    verify: (_target, _source, ranges) => {
      const segment = ranges[0]!;
      const digest = contents
        .slice(0, segment.end)
        .map((r) => r.title)
        .join("|");
      return Promise.resolve(digest === segment.fingerprint ? digest : null);
    },
    sources: () =>
      Promise.resolve({
        sources: [
          {
            name: "main",
            created: "same",
            size: contents.length,
            modified: String(contents.length),
          },
        ],
      }),
    page: (_target, _source, offset, { end, maxRows }) => {
      const next = Math.min(end, offset + maxRows);
      const rows = contents
        .slice(offset, next)
        .map((row, i) => ({ ...row, at: offset + i, fingerprint: row.title }));
      return Promise.resolve({
        next,
        rows,
        fingerprint: rows.map((r) => r.title).join("|"),
        partial: false,
        pending: false,
      });
    },
    detail: vi.fn(),
  };
  const reader = openTrace(host, { sessionId: "s", cwd: "p" });
  await reader.refresh();
  contents = [
    { ...user, title: "重写后的第一轮" },
    tail,
    { ...user, promptId: "p2", uuid: "u2", title: "第二轮" },
  ];
  expect((await reader.refresh())?.model.rounds.map((r) => r.title)).toEqual([
    "重写后的第一轮",
    "相同末行",
    "第二轮",
  ]);
});
it("预留已缓存子代理的记录配额，最后一页只取剩余行数", async () => {
  let mainSize = 0;
  const take: number[] = [];
  const host: TraceHost = {
    verify: vi.fn(),
    sources: () =>
      Promise.resolve({
        sources: [
          ["main", mainSize],
          ["agent-one", 30000],
        ].map(([name, size]) => ({
          name: String(name),
          size: Number(size),
          created: "1",
          modified: String(size),
        })),
      }),
    page: (_target, name, at, { end, maxRows }) => {
      const next = Math.min(end, at + maxRows);
      if (name === "main") take.push(maxRows);
      const rows = Array.from({ length: next - at }, (_, i) => ({
        type: "assistant",
        at: at + i,
        fingerprint: String(at + i),
      }));
      return Promise.resolve({
        next,
        rows,
        fingerprint: String(next),
        partial: false,
        pending: false,
      });
    },
    detail: vi.fn(),
  };
  const reader = openTrace(host, { sessionId: "s", cwd: "p" });
  expect((await reader.refresh())?.model.steps).toHaveLength(30000);
  mainSize = 30000;
  const updated = await reader.refresh();
  expect(updated?.model.steps).toHaveLength(50000);
  expect(updated?.partial).toBe(true);
  expect(take.at(-1)).toBe(20000 % 256);
});
it("跨文件追加不会突破会话字节配额", async () => {
  const MiB = 1024 ** 2;
  let mainSize = 0;
  const ends: number[] = [];
  const host: TraceHost = {
    verify: vi.fn(),
    sources: () =>
      Promise.resolve({
        sources: [mainSize, 64 * MiB, 63 * MiB].map((size, i) => ({
          name: ["main", "obs", "agent-one"][i]!,
          size,
          created: "1",
          modified: String(size),
        })),
      }),
    page: (_target, name, _at, { end }) => {
      if (name === "main") ends.push(end);
      return Promise.resolve({
        next: end,
        rows: [],
        fingerprint: "h",
        partial: false,
        pending: false,
      });
    },
    detail: vi.fn(),
  };
  const reader = openTrace(host, { sessionId: "s", cwd: "p" });
  await reader.refresh();
  mainSize = 10 * MiB;
  expect((await reader.refresh())?.partial).toBe(true);
  expect(ends).toEqual([MiB]);
});
