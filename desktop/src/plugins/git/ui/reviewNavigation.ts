import { createStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import type { WorkbenchLayout } from "../../workbench/types.ts";
import type { GitOperation, GitReviewNavigation } from "../types.ts";

export interface GitReviewReveal {
  readonly source: "changes" | "untracked" | "branches" | "history" | GitOperation;
  readonly revision: number;
 readonly file?:string;
 readonly blame?:boolean;
 readonly hash?:string;
}

export function createGitReviewNavigation(layout: Pick<WorkbenchLayout, "panels">) {
  const requests = createStore<Readonly<Record<string, GitReviewReveal>>>(() => ({}));
  const view = createSnapshotView(requests, (state) => state);
  let sequence = 0;
  let disposed = false;
  const navigation: GitReviewNavigation = {
    open(project, source,file,blame,hash) {
      if (disposed) return;
      requests.setState({ [pathKey(project)]: { source, ...(file?{file,blame,hash}:{}),revision: ++sequence } });
      layout.panels.getState().openTab(project, { id: "git", kind: "git" }, () => !disposed);
    },
  };
  return {
    navigation,
    requests: view.snapshot,
    dispose() {
      disposed = true;
      view.dispose();
      requests.setState({}, true);
    },
  };
}
