import type { GitInspect,GitHistoryQuery,GitHistoryPage,GitAction, GitReply, GitBranch, GitSnapshot } from "../host/types.ts";
import type { ReactNode } from "react";
import type { DocumentAnnotation } from "../../shared/annotations/types.ts";

export interface ProjectGitState {
 readonly log?:readonly {command:string;exitCode?:number|null;ok:boolean;ms:number;detail:string}[];
  readonly data?: GitSnapshot;
  readonly loading: boolean;
  readonly error?: string;
  readonly watchError?: string;
}

export type BranchIntent={mode:"switch"|"compare"|"merge"|"rebase"|"rename"|"delete"|"upstream"|"create"|"worktree";branch:string;source?:"local"|"remote"}
export type HistoryCommand={mode:"branch"|"worktree"|"tag"|"detach"|"rebase"|"cherry-pick"|"revert"|"reset";target:string};
export type GitOperation = "reset"|"stash"|"resume"|"conflicts"| "commit"|"push"|"pull"|"fetch"|"branch"|"remote"|"init";
export interface ProjectGitQuery {
 readonly branchGroups?:()=>{favorites:string[];recent:string[]}
 readonly favoriteBranch?:(branch:string,add:boolean)=>void
 readonly visitBranch?:(branch:string)=>void
 readonly draft?:(branch:string)=>string;
 readonly saveDraft?:(branch:string,value:string)=>void;
 readonly treeSettings?:()=>{root:string;script:string};
 readonly saveTreeSettings?:(settings:{root:string;script:string})=>void;
 readonly inlineBlame?:(path:string)=>Promise<{id:string;author:string;text:string}[]>;
 readonly inspect?:(request:GitInspect)=>Promise<string>;
 readonly history?:(query:GitHistoryQuery)=>Promise<GitHistoryPage>;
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

export interface CloneLocations {
  heads(parent:string,url:string):Promise<string[]>;
  host(parent:string): string | undefined;
  recall(host:string):string;
  remember(host:string,parent:string):void;
}
export type CloneRepository=(parent:string,url:string,name:string,branch:string,signal:AbortSignal,progress:(value:string)=>void)=>Promise<string>;
export interface GitReviewNavigation {
 readonly cloneRepository?:CloneRepository;
 readonly cloneLocations?:CloneLocations;
  readonly query?: (project:string)=>ProjectGitQuery;
  readonly openWorktree?: (path:string)=>void;
  readonly open: (project: string, source: "changes" | "untracked" | "branches" | "history" | GitOperation, file?:string,blame?:boolean,hash?:string,intent?:BranchIntent,fileAction?:"head"|"branch"|"commit"|"discard") => void;
  readonly annotationView?: (
    annotation: DocumentAnnotation,
  ) => Promise<ReactNode | null>;
}
