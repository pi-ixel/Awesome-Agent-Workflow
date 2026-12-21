import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { createCodehubHost } from "../../src/plugins/host/adapters/codehub.ts";
import { invoke } from "../../src/plugins/host/adapters/invoke.ts";
import type { CodehubHost } from "../../src/plugins/host/types.ts";
import { createGitService } from "../../src/plugins/git/repository/git.ts";
import { createCodehubCli } from "../../src/plugins/git/codehub/cli.ts";
import { createCodehubReviewService } from "../../src/plugins/git/codehub/service.ts";
import {
  CodeReviewSidebar,
  CodeReviewWorkArea,
  type CodeReviewProjectBinding,
  type CodeReviewSelection,
} from "../../src/plugins/git/ui/CodeReview.tsx";
import "../../src/shared/styles/index.css";

const mock = (window as Window & { runMockCodehub?: CodehubHost["run"] })
  .runMockCodehub;
const host = mock
  ? {
      run: mock,
      authStatus: () =>
        Promise.resolve({ configured: false, masked: null, source: null }),
    }
  : createCodehubHost(invoke);
const noProject = (): never => {
  throw new Error("个人待办不应读取本地项目。");
};
const codehub = createCodehubReviewService(
  sessionStorage,
  noProject,
  createCodehubCli(host),
  new URLSearchParams(location.search).has("ai-inspection"),
);
const props = {
  project: null,
  selection: createStore<CodeReviewSelection>(() => ({ kind: "idle" })),
  binding: createStore<CodeReviewProjectBinding>(() => ({
    // 仅供独立联调页使用。完整客户端通过工作台调用当前 Agent。
    assist: async (prompt, signal, options) => {
      options?.onProgress("thinking");
      if (sessionStorage.getItem("review-pause")) {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
          window.addEventListener("review-continue", () => resolve(), {
            once: true,
          });
        });
      }
      if (sessionStorage.getItem("review-fail")) {
        sessionStorage.removeItem("review-fail");
        throw new Error("模拟超时");
      }
      options?.onProgress("writing");
      signal.throwIfAborted();
      if (!prompt.includes("loadLatest()")) throw new Error("未收到模拟差异");
      return Promise.resolve(
        JSON.stringify([
          {
            path: "src/review.ts",
            side: "RIGHT",
            line: 42,
            title: "模拟建议 · 确认加载失败时的状态",
            body: "如果加载失败，请检查是否需要恢复重置前的状态。",
          },
        ]),
      );
    },
  })),
  git: {
    ...createGitService(
      { status: noProject, diff: noProject, watch: noProject },
      sessionStorage,
    ),
    githubOrigin: noProject,
    codehub,
    githubReview: codehub.workspace,
  },
};
const root = createRoot(document.getElementById("root")!);
function render(isOpen: boolean) {
  root.render(
    <main className="grid h-screen grid-cols-[18rem_minmax(0,1fr)] bg-base text-ink">
      <div className="min-h-0 border-r border-line">
        <CodeReviewSidebar {...props} />
      </div>
      <div className="min-h-0">
        {isOpen ? (
          <CodeReviewWorkArea
            {...props}
            workbench={{
              openExternal: () => Promise.resolve(),
              showToast: () => {},
            }}
          />
        ) : (
          <button onClick={() => render(true)}>进入代码审查</button>
        )}
      </div>
    </main>,
  );
}
render(!new URLSearchParams(location.search).has("sidebar-only"));
