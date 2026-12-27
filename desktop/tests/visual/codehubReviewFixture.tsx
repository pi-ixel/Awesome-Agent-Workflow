import { StrictMode } from "react";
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

const { runMockCodehub, installMockCodehub } = window as Window & {
  runMockCodehub?: CodehubHost["run"];
  installMockCodehub?: CodehubHost["install"];
};
const host = runMockCodehub
  ? {
      run: runMockCodehub,
      install: installMockCodehub,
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
);
const props = {
  project: null,
  selection: createStore<CodeReviewSelection>(() => ({ kind: "idle" })),
  binding: createStore<CodeReviewProjectBinding>(() => ({})),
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
  const content = (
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
    </main>
  );
  root.render(
    installMockCodehub ? <StrictMode>{content}</StrictMode> : content,
  );
}
render(!new URLSearchParams(location.search).has("sidebar-only"));
