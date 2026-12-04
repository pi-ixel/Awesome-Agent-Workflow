import { createRoot } from "react-dom/client";
import "../../src/shared/styles/index.css";
import { TracePanel } from "../../src/plugins/trace/ui/TracePanel.tsx";
import { openTrace } from "../../src/plugins/trace/service.ts";
import type { TraceHost } from "../../src/contracts/trace/types.ts";
import fixture from "../plugins/trace/native-contract.json";
import { inspectorDesignFixture } from "./traceDesignFixture.ts";
import { chrysFixture } from "../plugins/trace/chrysFixture.ts";
import { openChrysTrace } from "../../src/plugins/trace/chrys/reader.ts";
import type { ProjectService } from "../../src/plugins/project/service.ts";
import type { TraceService } from "../../src/plugins/trace/service.ts";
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
let refreshCount = 0;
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
const target = {
  cwd: "work",
  sessionId: "s",
  workspacePath: "work",
  agentId: isChrys ? "chrys" : "codeagent",
  agentKey: isChrys ? "chrys" : "codeagent",
};
const service: TraceService = {
  open: (t) =>
    t.agentId === "chrys"
      ? openChrysTrace(
          () =>
            Promise.resolve(
              design && t.sessionId === target.sessionId
                ? inspectorDesignFixture(
                    params.has("refresh") && refreshCount++ > 0,
                  )
                : chrysFixture(),
            ),
          t,
        )
      : openTrace(host, t),
};
const root = createRoot(document.getElementById("root")!);
if (params.has("workbench")) {
  const { Context } = await import("cordis");
  const { createStore } = await import("zustand");
  const { createGitWorkbench } = await import("../helpers/gitWorkbench.tsx");
  const { PanelWorkspace } =
    await import("../../src/plugins/workbench/ui/right-panel/RightPanel.tsx");
  const traceWorkbench =
    await import("../../src/plugins/trace/ui/workbench.tsx");
  const { Wrapper, workbench } = createGitWorkbench();
  const foreground = createStore(() => ({
    activeSessionId: target.sessionId,
    isAgentRunning: false,
  }));
  const ctx = new Context();
  ctx.provide("workbench", workbench);
  ctx.provide("trace", service);
  ctx.provide("project", {
    conversation: { foreground: { session: foreground } },
    sessions: {
      foregroundSessionSource: () => ({
        ...target,
        sessionId: foreground.getState().activeSessionId,
      }),
      watchEvents: () => () => {},
    },
  } as unknown as ProjectService);
  await ctx.plugin(traceWorkbench);
  workbench.panels.getState().openNewTab(target.workspacePath);
  root.render(
    <Wrapper>
      <div className="h-dvh">
        <PanelWorkspace project={target.workspacePath} enabled>
          <div className="flex items-start p-4">
            <button
              type="button"
              onClick={() => foreground.setState({ activeSessionId: "s2" })}
            >
              切换示例会话
            </button>
          </div>
        </PanelWorkspace>
      </div>
    </Wrapper>,
  );
} else {
  root.render(
    <TracePanel
      visible
      target={target}
      service={service}
      watch={() => () => {}}
    />,
  );
}
