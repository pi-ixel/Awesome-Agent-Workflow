import { createRoot } from "react-dom/client";
import "../../src/shared/styles/index.css";
import { TracePanel } from "../../src/plugins/trace/ui/TracePanel.tsx";
import { openTrace } from "../../src/plugins/trace/service.ts";
import type { TraceHost } from "../../src/contracts/trace/types.ts";
import fixture from "../plugins/trace/native-contract.json";
// The Rust reader test verifies these responses against isolated, synthetic JSONL files.
const pages = fixture.pages as unknown as Record<
  string,
  Awaited<ReturnType<TraceHost["page"]>>
>;
const details: Record<string, { text: string; truncated: boolean }> =
  fixture.details;
const retryFixture = new URLSearchParams(location.search).get("retryDetail");
if (new URLSearchParams(location.search).has("orphan")) {
  pages.main!.rows = pages.main!.rows.filter((row) => !row.isUserPrompt);
}
let failedOnce = false;
const host: TraceHost = {
  verify: (_target, name, ranges) =>
    Promise.resolve(
      ranges.length === 1 && ranges[0]?.fingerprint === pages[name]?.fingerprint
        ? pages[name]!.fingerprint
        : null,
    ),
  sources: () => Promise.resolve(fixture.manifest),
  page: (_target, source, offset) => {
    const page = pages[source];
    if (offset !== 0 || !page) return Promise.reject(new Error("未知索引位置"));
    return Promise.resolve(page);
  },
  detail: (_target, source, offset, hash, block) => {
    if (
      retryFixture !== null &&
      source === "main" &&
      block === undefined &&
      (!failedOnce || retryFixture === "always")
    ) {
      failedOnce = true;
      return Promise.reject(new Error("临时读取失败"));
    }
    const value = details[[source, offset, block ?? ""].join(":")];
    if (
      !value ||
      !pages[source]?.rows.some(
        (row) => row.at === offset && row.fingerprint === hash,
      )
    )
      return Promise.reject(new Error("详情定位无效"));
    return Promise.resolve(value);
  },
};
createRoot(document.getElementById("root")!).render(
  <TracePanel
    visible
    target={{
      cwd: "work",
      sessionId: "s",
      workspacePath: "work",
      agentKey: "codeagent",
    }}
    service={{ open: (t) => openTrace(host, t) }}
    watch={() => () => {}}
  />,
);
