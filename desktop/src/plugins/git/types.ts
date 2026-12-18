import type { GitInspect,GitHistoryQuery,GitHistoryPage,GitAction, GitReply, GitBranch, GitSnapshot } from "../host/types.ts";
import type { ReactNode } from "react";
import type { DocumentAnnotation } from "../../shared/annotations/types.ts";

export interface ProjectGitState {
 readonly log?:readonly {command:string;ok:boolean;ms:number;detail:string}[];
  readonly data?: GitSnapshot;
  readonly loading: boolean;
  readonly error?: string;
  readonly watchError?: string;
}

export type HistoryCommand={mode:"cherry-pick"|"revert"|"reset";target:string};
export type GitOperation = "reset"|"stash"|"resume"|"conflicts"| "commit"|"push"|"pull"|"fetch"|"branch"|"remote"|"init";
export interface ProjectGitQuery {
 readonly treeSettings?:()=>{root:string;script:string};
 readonly saveTreeSettings?:(settings:{root:string;script:string})=>void;
 readonly inlineBlame?:(path:string)=>Promise<{id:string;author:string;text:string}[]>;
 readonly inspect?:(request:GitInspect)=>Promise<string>;
 readonly history?:(query:GitHistoryQuery)=>Promise<GitHistoryPage>;
  readonly authorize?: () => void;
  readonly isTrusted?: () => boolean;
  readonly autoFetch?: () => boolean;
  readonly setAutoFetch?: (enabled:boolean)=>void;
  readonly execute?: (action:GitAction)=>Promise<GitReply>;
  readonly branches?: () => Promise<readonly GitBranch[]>;
  getSnapshot(this: void): ProjectGitState;
  refresh(): Promise<void>;
  invalidate(): void;
  subscribe(this: void, listener: () => void): () => void;
}

export type ReviewSource =
  "unstaged" | "staged" | "branch" | "last-turn" | "changes" | "untracked";

export type CloneRepository=(parent:string,url:string,name:string,branch:string,signal:AbortSignal,progress:(value:string)=>void)=>Promise<string>;
export interface GitReviewNavigation {
 readonly cloneRepository?:CloneRepository;
  readonly query?: (project:string)=>ProjectGitQuery;
  readonly open: (project: string, source: "changes" | "untracked" | "branches" | "history" | GitOperation, file?:string,blame?:boolean,hash?:string) => void;
  readonly annotationView?: (
    annotation: DocumentAnnotation,
  ) => Promise<ReactNode | null>;
}
