import type { ProjectTools } from "./nativeEditorTools.ts";
import type { NavigationGrant, navigationScope } from "./codeNavigation.ts";
import type { EditorRecovery } from "./editorRecovery.ts";
export interface FileEntry {
  path: string;
  name: string;
  directory: boolean;
  symlink: boolean;
}

export interface DirectoryResult {
  entries: FileEntry[];
  truncated: boolean;
}

export interface FileSearchMatch {
  path: string;
  relativePath: string;
  directory: boolean;
}

export interface FileSearchPage {
  entries: FileSearchMatch[];
  next: number;
  more: boolean;
  done: boolean;
  notice: string | null;
}

export interface FileSearchSession {
  page(query: string, cursor: number): Promise<FileSearchPage>;
  close(): Promise<void>;
}

export interface FilePreview {
  kind: "image" | "text";
  content: string;
  mime: string;
  bytes: number;
}

export interface WatchPath {
  path: string;
  recursive: boolean;
}

export interface RemoteDocumentFileProvider {
  stat(path: string): Promise<FileEntry>;
  directory(path: string): Promise<DirectoryResult>;
  preview(path: string): Promise<FilePreview>;
  resolveBinarySource?(path: string): Promise<{
    readonly generation: number;
    readonly connectionId: string;
    readonly remotePath: string;
  }>;
  listWorkspaceFiles(path: string): Promise<readonly string[] | null>;
  saveMarkdown?(
    path: string,
    expected: string,
    contents: string,
    force: boolean,
  ): Promise<void>;
}

export interface GitBranch {
  readonly tracking?: readonly [number, number] | null;
  readonly occupied?: boolean;
  readonly worktree?: string | null;
  readonly name: string;
  readonly current: boolean;
  readonly remote: boolean;
  readonly upstream: string | null;
}

export interface RemoteGitProvider {
  cloneHost?(project:string):string | undefined;
  historyLog?(project: string, query: GitHistoryQuery): Promise<string>;
  inspect?: GitHost["inspect"];
  action?: GitHost["action"];
  branches?(project: string): Promise<readonly GitBranch[]>;
  status(project: string): Promise<GitSnapshot>;
  diff(project: string, change: GitChange): Promise<GitDiff>;
}

export interface TextChunk {
  offset: number;
  bytes: number;
  version: string;
  content: string;
  dirty: boolean;
  edits: [number, number, string][];
}

export type WindowAction =
  | { op: "read"; offset: number; navigation?: boolean }
  | { op: "begin"; version: string }
  | { op: "edit"; start: number; end: number; text: string }
  | { op: "undo" | "discard" }
  | { op: "save"; destination?: string | null };

export interface DocumentFileHost {
  readonly recovery?: EditorRecovery;
  readonly editorTools?: ProjectTools;
  readonly codeNavigation?: NavigationGrant;
  readonly navigationScope?: ReturnType<typeof navigationScope>;
  textWindow?(path: string, action: WindowAction): Promise<TextChunk | null>;
  saveWindowCopy?(path: string): Promise<boolean>;
  readonly fileClipboard?: {
    read(): Promise<{
      readonly reference: string | null;
      readonly paths: readonly string[];
    }>;
    write(reference: string, path: string): Promise<void>;
    listenDrop(
      receive: (event: {
        readonly paths: readonly string[];
        readonly x: number;
        readonly y: number;
      }) => void,
    ): Promise<() => void>;
  };
  openInFileManager(
    path: string,
    action: "open-directory" | "reveal" | "open-document",
  ): Promise<void>;
  assetUrl(this: void, path: string): string | undefined;
  stat(path: string): Promise<FileEntry>;
  directory(path: string, isCurrent?: () => boolean): Promise<DirectoryResult>;
  openFileSearch?(path: string): Promise<FileSearchSession>;
  preview(path: string): Promise<FilePreview>;
  listWorkspaceFiles(path: string): Promise<readonly string[] | null>;
  editorConfig?(project: string, path: string): Promise<readonly {
    directory: string;
    content: string;
  }[]>;
  editorExclusions?(project: string, path: string): Promise<readonly {
    directory: string;
    content: string;
    file: ".gitignore" | ".aiignore";
  }[]>;
  saveText?(
    root: string,
    path: string,
    expected: string,
    contents: string,
  ): Promise<void>;
  saveMarkdown(
    path: string,
    expected: string,
    contents: string,
    force: boolean,
  ): Promise<void>;
  watch(
    paths: WatchPath[],
    changed: () => void,
    failed: (error: string) => void,
  ): Promise<() => void>;
}

export type GitSource =
  "staged" | "unstaged" | "untracked" | "conflict" | "branch";

export interface GitChange {
  cursor?: [number, string];
  path: string;
  oldPath: string | null;
  source: GitSource;
  status: string;
  added?: number;
  removed?: number;
  statsUnavailable?: boolean;
}

export type GitProgress = "merge" | "rebase" | "cherry-pick" | "revert";
export interface GitSnapshot {
  operation?: GitProgress | null;
  repoRoot: string | null;
  branch: string;
  changes: GitChange[];
  watchPaths: string[];
  watchWarning?: string | null;
  upstream?: string | null;
  branchChanges?: GitChange[];
  branchError?: string | null;
  statsWarning?: string | null;
}

export interface GitDiff {
  next?: [number, string];
  untrackedLines?: number;
  patch: string;
  notice: string | null;
  beforeImage?: string | null;
  afterImage?: string | null;
  beforeContent?: string | null;
  afterContent?: string | null;
}

export interface GitCommit {
  readonly hash: string;
  readonly subject: string;
  readonly files: readonly string[];
}

export interface GitSelection {
  path: string;
  staged: boolean;
  lines?: number[];
}
export type GitAction =
  | {
      kind: "fileChange";
      path: string;
      mode: "head" | "branch" | "commit" | "discard";
      reference: string;
      token: string;
    }
  | {
      kind: "fromCommit";
      mode: "branch" | "tag" | "detach" | "worktree";
      target: string;
      name: string;
      root: string;
    }
  | { kind: "pushUrl"; remote: string; url: string }
  | { kind: "assistWorkspace"; release?: string }
  | { kind: "cloneBranches"; url: string }
  | { kind: "cloneStatus"; job: string; cancel: boolean }
  | {
      kind: "cloneRepo";
      job: string;
      url: string;
      branch: string;
      name: string;
    }
  | {
      kind: "remoteAddress";
      remote: string;
      push: boolean;
      url: string;
      step: "list" | "add" | "remove" | "test";
    }
  | { kind: "worktreeOpen"; path: string }
  | { kind: "worktrees" }
  | { kind: "worktreeSetup"; path: string; script: string; token: string }
  | { kind: "worktreeInfo"; path: string; size: boolean }
  | { kind: "worktreeTarget"; root: string; branch: string }
  | { kind: "worktreeAdd"; root: string; branch: string; start?: string }
  | { kind: "worktreeRemove"; path: string }
  | { kind: "integrate"; mode: GitProgress; target: string }
  | {
      kind: "reset";
      target: string;
      mode: "mixed" | "soft" | "hard";
      backup: boolean;
      token: string;
    }
  | { kind: "stashes" }
  | { kind: "stashSave"; message: string; untracked: boolean }
  | { kind: "stash"; step: "preview" | "apply" | "pop" | "drop"; id: string }
  | { kind: "conflict"; path: string }
  | { kind:"unresolve"; path:string; token:string }
  | { kind: "resolve"; path: string; content: string; token: string }
  | {
      kind: "resume";
      operation: GitProgress;
      step: "continue" | "abort" | "skip";
    }
  | { kind: "init" | "remotes" }
  | { kind: "saveRemote"; remote: string; url: string; edit: boolean }
  | { kind: "removeRemote"; remote: string }
  | { kind: "fetch"; remote: string; prune: boolean }
  | {
      kind: "pull";
      remote: string;
      branch: string;
      strategy: "default" | "merge" | "rebase" | "ff-only" | "no-ff" | "squash";
      noCommit?: boolean;
      noVerify?: boolean;
    }
  | { kind: "previewPush"; remote: string; branch: string }
  | {
      kind: "push";
      remote: string;
      branch: string;
      token: string;
      force: boolean;
    }
  | { kind: "create"; branch: string; start?: string }
  | { kind: "compare"; branch: string }
  | { kind: "delete"; branch: string; token?: string }
  | { kind: "switch"; branch: string; source?: "local" | "remote"; carry: "safe" | "stash" | "smart" }
  | { kind: "rename"; branch: string; name: string }
  | { kind: "upstream"; branch: string; upstream: string }
  | { kind: "preview"; files: GitSelection[] }
  | {
      kind: "commit";
      files: GitSelection[];
      message: string;
      token: string;
      amend: boolean;
    };

export interface GitReply {
  partialRemotes?: readonly string[];
  treeProjects?: Readonly<Record<string, string>>;
  commands?: readonly {
    command: string;
    ms: number;
    exitCode: number;
    detail: string;
  }[];
  text: string;
  token: string;
  head: string;
  remoteOid: string;
  setUpstream?: boolean;
  paths?: string[];
}

export type GitHistoryQuery = {
  lanes?: [string, number][];
  offset?: number;
  search?: string;
  path?: string;
  author?: string;
  since?: string;
  branch?: string;
};
export type GitHistoryPage = {
  lanes?: [string, number][];
  rows: {
    graph?: {
      col: number;
      width: number;
      color: number;
      edges: [number, number, number][];
    };
    hash: string;
    parents: string[];
    subject: string;
    author: string;
    time: number;
    refs: string;
  }[];
  more: boolean;
};
export type GitInspect =
  | { kind: "fileImage"; hash: string; path: string; parent: boolean }
  | { kind: "filePatch"; hash: string; path: string }
  | { kind: "detail"; hash: string }
  | { kind: "blame"; path: string; hash: string }
  | { kind: "compare"; base: string; target: string | null; path: string };
export interface GitHost {
  cloneHost?(project:string):string | undefined;
  inspect?(project: string, request: GitInspect): Promise<string>;
  history?(project: string, query: GitHistoryQuery): Promise<GitHistoryPage>;
  action?(project: string, action: GitAction): Promise<GitReply>;
  branches?(project: string): Promise<readonly GitBranch[]>;
  status: (project: string) => Promise<GitSnapshot>;
  /** 某个时间（ISO）之后当前分支上的提交，新的在前；不是仓库或远程项目时为空。 */
  commitsSince?(
    project: string,
    since: string,
    limit: number,
  ): Promise<readonly GitCommit[]>;
  diff(project: string, change: GitChange): Promise<GitDiff>;
  watch(
    paths: WatchPath[],
    changed: () => void,
    failed: (error: string) => void,
  ): Promise<() => void>;
}
