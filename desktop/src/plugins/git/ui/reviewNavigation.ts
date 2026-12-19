import { createStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import type { WorkbenchLayout } from "../../workbench/types.ts";
import type { BranchIntent, GitOperation, GitReviewNavigation } from "../types.ts";

export interface GitReviewReveal {
  readonly source: "changes" | "untracked" | "branches" | "history" | GitOperation;
  readonly revision: number;
 readonly file?:string;
 readonly blame?:boolean;
 readonly hash?:string; readonly intent?:BranchIntent;readonly fileAction?:"head"|"branch"|"commit"|"discard";
}

export function createGitReviewNavigation(layout: Pick<WorkbenchLayout, "panels">) {
  const requests = createStore<Readonly<Record<string, GitReviewReveal>>>(() => ({}));
  const view = createSnapshotView(requests, (state) => state);
  let sequence = 0;
  let disposed = false;
  const navigation: GitReviewNavigation = {
    open(project, source,file,blame,hash,intent,fileAction) {
      if (disposed) return;
      requests.setState({ [pathKey(project)]: { source,...(intent?{intent}:{}), ...(file?{file,blame,hash,...(fileAction?{fileAction}:{})}:{}),revision: ++sequence } });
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
