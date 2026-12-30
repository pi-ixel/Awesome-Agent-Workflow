import { DiagnosticsWindow } from "../../src/plugins/diagnostics/ui/DiagnosticsWindow.tsx";
import type {
  DiagnosticRecord,
  DiagnosticsReader,
  DesktopMemoryPoint,
} from "../../src/plugins/diagnostics/types.ts";

const record: DiagnosticRecord = {
  id: 120,
  at: Date.now(),
  runId: "desktop-preview",
  source: "示例 Agent",
  channel: "acp",
  level: "info",
  message: "收到工作区初始化结果",
  context: { operationId: "op-release", durationMs: 35 },
  hasRaw: true,
};

const rawText = JSON.stringify(
  {
    jsonrpc: "2.0",
    id: 120,
    result: { title: "发布检查示例", cwd: "D:/release", status: "ready" },
  },
  null,
  2,
);

const showResources = new URLSearchParams(location.search).has("resources");
const showSessions = new URLSearchParams(location.search).has("sessions");
const concurrent = [
  { sessionId: "a82f31c9-main", sessionTitle: "修复登录问题", isActive: true },
  { sessionId: "b93d27a1-other", sessionTitle: "优化浏览器性能" },
].map((item) => ({ ...item, workspacePath: "D:/Awesome-Agent-Workflow" }));
const sessionRows = [
  {
    ...record,
    id: 117,
    message: "连接就绪",
    context: { connectionId: "shared" },
  },
  ...concurrent.map(({ sessionId }, index) => ({
    ...record,
    id: 118 + index,
    message: index ? "session/update" : "session/prompt",
    context: { sessionId, connectionId: "shared" },
  })),
  {
    ...record,
    channel: "mcp",
    message: "浏览器工具已连接",
    context: { sessionId: concurrent[0]!.sessionId },
  },
];
const session = { scope: "workspace+agent", sessionId: "example" };
const point = (
  age: number,
  ui: number,
  browser: number,
): DesktopMemoryPoint => {
  const mib = 1024 ** 2;
  return {
    at: record.at - age,
    memory: {
      total: (90 + ui + browser) * mib,
      executable: 90 * mib,
      interface: ui * mib,
      browser: browser * mib,
      other: 0,
    },
  };
};

const reader: DiagnosticsReader = {
  isNative: () => true,
  status: () =>
    Promise.resolve({
      now: Date.now(),
      droppedBatches: 0,
      error: null,
      observing: true,
      latestId: record.id,
    }),
  snapshot: () =>
    Promise.resolve(
      showResources || showSessions
        ? {
            at: record.at,
            data: {
              runtime: showSessions
                ? concurrent
                : [
                    {
                      diagnosticScope: session.scope,
                      sessionId: session.sessionId,
                      isActive: true,
                    },
                  ],
              memory: [],
              memorySamplingSupported: true,
              theme: "light",
            },
          }
        : null,
    ),
  resources: (focused) =>
    Promise.resolve({
      supported: showResources,
      groups: [],
      history: [],
      exited: [],
      error: null,
      ...(focused?.scope === session.scope &&
      focused.sessionId === session.sessionId
        ? {
            desktopMemory: point(0, 600, 640),
            turnMemory: {
              session,
              startedAt: record.at - 26000,
              endedAt: record.at - 2000,
              before: point(27000, 810, 0),
              peak: point(12000, 810, 1148),
              hasOverlap: true,
            },
          }
        : {}),
    }),
  probeConnection: () => Promise.resolve(),
  query: (filters) =>
    Promise.resolve(
      filters.after === record.id || filters.before === record.id
        ? []
        : showSessions
          ? sessionRows.filter(({ context }) => {
              const id = "sessionId" in context ? context.sessionId : null;
              return filters.publicOnly
                ? !id
                : !filters.sessionId ||
                    filters.sessionId === id ||
                    (!id &&
                      Array.isArray(filters.connectionIds) &&
                      filters.connectionIds.includes("shared"));
            })
          : [record],
    ),
  raw: async () => {
    const response = await fetch(
      "/tests/visual/fixture.html?sample-diagnostics-request",
    );
    if (!response.ok) throw new Error("原始报文读取失败");
    return rawText;
  },
  export: () => Promise.resolve(null),
};

export function DiagnosticsWindowFixture() {
  return <DiagnosticsWindow reader={reader} />;
}
