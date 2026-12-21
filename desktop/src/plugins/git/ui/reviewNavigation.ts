import { createStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import type { WorkbenchLayout } from "../../workbench/types.ts";
import type {
  BranchIntent,
  GitOperation,
  GitReviewNavigation,
} from "../types.ts";

export interface GitReviewReveal {
  readonly source:
    "changes" | "untracked" | "branches" | "history" | GitOperation;
  readonly revision: number;
  readonly worktree?: string;
  readonly take?: () => boolean;
  readonly file?: string;
  readonly blame?: boolean;
  readonly historyBranch?: string;
  readonly hash?: string;
  readonly intent?: BranchIntent;
  readonly fileAction?: "head" | "branch" | "commit" | "discard";
}

export function createGitReviewNavigation(
  layout: Pick<WorkbenchLayout, "panels"> &
    Partial<Pick<WorkbenchLayout, "navigation">>,
) {
  const requests = createStore<Readonly<Record<string, GitReviewReveal>>>(
    () => ({}),
  );
  const view = createSnapshotView(requests, (state) => state);
  // 页面尚未挂载便被关闭、切走时，未领取的旧指令也必须撤销。
  const release = layout.panels.subscribe(({ projects }) => {
    for (const [key, request] of Object.entries(requests.getState())) {
      const panel = projects[key];
      if (!panel?.open || panel.active !== "git") request.take?.();
    }
  });
  let sequence = 0;
  let disposed = false;
  function reveal(
    project: string,
    data: Omit<GitReviewReveal, "revision" | "take">,
  ) {
    if (disposed) return;
    const key = pathKey(project);
    const revision = ++sequence;
    // 导航被取消时不发布。领取后立即移出队列，挂载和严格模式均不能重放。
    layout.panels.getState().openTab(
      project,
      { id: "git", kind: "git" },
      () => !disposed && sequence === revision,
      () => {
        const request: GitReviewReveal = {
          ...data,
          revision,
          take() {
            if (disposed || requests.getState()[key] !== request) return false;
            const next = { ...requests.getState() };
            delete next[key];
            requests.setState(next, true);
            return true;
          },
        };
        requests.setState({ [key]: request });
      },
    );
  }
  const navigation: GitReviewNavigation = {
    open(project, source, file, blame, hash, intent, fileAction) {
      reveal(project, { source, file, blame, hash, intent, fileAction });
    },
    openWorktree(worktree) {
      reveal(layout.navigation?.getState().contextPath || worktree, {
        source: "changes",
        worktree,
      });
    },
  };
  return {
    navigation,
    requests: view.snapshot,
    dispose() {
      disposed = true;
      release();
      view.dispose();
      requests.setState({}, true);
    },
  };
}
