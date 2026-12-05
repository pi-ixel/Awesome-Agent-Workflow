import {
  isAbsolutePath,
  parseRemoteProjectPath,
  pathKey,
} from "./panelPaths.ts";
import { asRecord } from "./valueGuards.ts";

export const WORKSPACE_FILE_MIME = "application/x-aaw-workspace-file";

export interface WorkspaceFileReference {
  readonly type: "file" | "directory";
  readonly path: string;
  readonly name: string;
}

export function readWorkspaceFileReference(
  value: unknown,
): WorkspaceFileReference | null {
  const item = asRecord(value);
  if (
    !item ||
    (item.type !== "file" && item.type !== "directory") ||
    typeof item.path !== "string" ||
    !item.path ||
    /\0/.test(item.path) ||
    (!isAbsolutePath(item.path) && !parseRemoteProjectPath(item.path)) ||
    typeof item.name !== "string" ||
    !item.name ||
    /\0/.test(item.name)
  )
    return null;
  return { type: item.type, path: item.path, name: item.name };
}

export function parseWorkspaceFileReference(
  raw: string,
): WorkspaceFileReference | null {
  try {
    return readWorkspaceFileReference(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function mergeFileReferences(
  items: readonly WorkspaceFileReference[],
): WorkspaceFileReference[] {
  return [...new Map(items.map((item) => [pathKey(item.path), item])).values()];
}

export function canReferencePath(project: string, path: string): boolean {
  return (
    parseRemoteProjectPath(project)?.projectId ===
    parseRemoteProjectPath(path)?.projectId
  );
}
