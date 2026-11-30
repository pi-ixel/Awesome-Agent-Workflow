import { createRoot } from "react-dom/client";
import "../../src/shared/styles/index.css";
import { TracePanel } from "../../src/plugins/trace/ui/TracePanel.tsx";
import { openTrace } from "../../src/plugins/trace/service.ts";
import type { TraceHost } from "../../src/contracts/trace/types.ts";
import fixture from "../plugins/trace/native-contract.json";
import { inspectorDesignFixture } from "./traceDesignFixture.ts";
import { chrysFixture } from "../plugins/trace/chrysFixture.ts";
import { openChrysTrace } from "../../src/plugins/trace/chrys/reader.ts";
// The Rust reader test verifies these responses against isolated, synthetic JSONL files.
const pages = fixture.pages as unknown as Record<
  string,
  Awaited<ReturnType<TraceHost["page"]>>
>;
const details: Record<string, { text: string; truncated: boolean }> =
  fixture.details;
const params = new URLSearchParams(location.search);
const design = params.has("design") || !params.size;
const isChrys = design || params.has("chrys");
document.documentElement.classList.toggle(
  "theme-warm",
  params.get("theme") !== "dark",
);
const retryFixture = params.get("retryDetail");
if (params.has("orphan")) {
  pages.main!.rows = pages.main!.rows.filter((row) => !row.isUserPrompt);
}
if (params.has("rounds")) {
  const main = pages.main!;
  const user = main.rows.find((row) => row.isUserPrompt)!;
  const call = main.rows.find((row) => row.type === "assistant")!;
  main.rows.splice(main.rows.indexOf(call), 0, {
    ...user,
    at: user.at + 1,
    uuid: "skill",
    parentUuid: user.uuid,
    title: "技能注入",
  });
  call.parentUuid = "skill";
  call.usage = { input_tokens: 7, output_tokens: 2 };
  const count = params.get("rounds") === "long" ? 105 : 5;
  for (let i = 2; i <= count; i++) {
    const at = main.next++;
    const title = "请求 " + i;
    main.rows.push({
      ...user,
      at,
      title,
      promptId: "p" + i,
      uuid: "u" + i,
      fingerprint: "h" + i,
    });
    details["main:" + at + ":"] = { text: title, truncated: false };
  }
  main.rows.push({
    at: main.next++,
    type: "assistant",
    fingerprint: "lost",
    parentUuid: "missing",
  });
  fixture.manifest.sources.find((s) => s.name === "main")!.size = main.next;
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
      agentId: isChrys ? "chrys" : "codeagent",
      agentKey: isChrys ? "chrys" : "codeagent",
    }}
    service={{
      open: (t) =>
        t.agentId === "chrys"
          ? openChrysTrace(
              () =>
                Promise.resolve(
                  design ? inspectorDesignFixture() : chrysFixture(),
                ),
              t,
            )
          : openTrace(host, t),
    }}
    watch={() => () => {}}
  />,
);
