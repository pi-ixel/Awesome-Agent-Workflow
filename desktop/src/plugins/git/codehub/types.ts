export type CodehubKind = "mr" | "cr";
export type CodehubScope =
  | "assigned_to_me"
  | "need_my_review"
  | "created_by_me"
  | "need_my_approve"
  | "all";
export interface CodehubUser {
  id?: number;
  username?: string;
  name?: string;
}
export interface CodehubProjectInfo {
  id?: number;
  pathWithNamespace?: string;
  developMode?: string;
}
export interface CodehubRequestSummary {
  iid: number;
  title: string;
  state: string;
  author?: string;
  sourceBranch?: string;
  targetBranch?: string;
  updatedAt?: string;
  createdAt?: string;
  webUrl?: string;
  addedLines?: number;
  removedLines?: number;
  projectPath?: string;
  host?: string;
  pipelineStatus?: string;
  notesCount?: number;
  approvedCount?: number;
  headSha?: string;
  draft?: boolean;
}
export interface CodehubRequestDetail extends CodehubRequestSummary {
  description: string;
  baseSha?: string;
  changedFiles?: number;
  isOpen: boolean;
}
export interface CodehubFileChange {
  oldPath: string;
  newPath: string;
  path: string;
  diff: string;
  isNew: boolean;
  isDeleted: boolean;
  isRenamed: boolean;
  isBinary: boolean;
  isTooLarge: boolean;
  addedLines: number;
  removedLines: number;
}
export interface CodehubNote {
  id: string;
  body: string;
  author?: string;
  createdAt?: string;
  isSystem: boolean;
}
export interface CodehubThread {
  id: string;
  resolved: boolean;
  resolvable: boolean;
  path?: string;
  line?: number;
  side: "new" | "old";
  notes: readonly CodehubNote[];
}
export interface CodehubReviewInput {
  body: string;
  path?: string;
  line?: string;
  side?: "new" | "old";
  severity?: "suggestion" | "minor" | "major" | "fatal";
}
