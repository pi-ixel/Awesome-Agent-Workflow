import {
  formatRemoteProjectPath,
  parseRemoteProjectPath,
} from "../../../shared/panelPaths.ts";
import { asRecord } from "../../../shared/valueGuards.ts";
import {
  mergeFileReferences,
  parseWorkspaceFileReference,
  readWorkspaceFileReference,
  type WorkspaceFileReference,
} from "../../../shared/workspaceFileReference.ts";

const draftPrefix = "\0aaw-file-reference.v1:";
const messageMarker = "[AAW 文件与目录引用：按需访问以下路径。]\n";

export function readFileReferenceDraft(draft: string) {
  if (!draft.includes(draftPrefix)) return { text: draft, files: [] };
  const files: WorkspaceFileReference[] = [];
  const text = draft
    .split("\n")
    .filter((line) => {
      if (!line.startsWith(draftPrefix)) return true;
      const item = parseWorkspaceFileReference(line.slice(draftPrefix.length));
      if (!item) return true;
      files.push(item);
      return false;
    })
    .join("\n");
  return { text, files: mergeFileReferences(files) };
}

export function writeFileReferenceDraft(
  text: string,
  files: readonly WorkspaceFileReference[],
) {
  return [
    ...files.map((file) => draftPrefix + JSON.stringify(file)),
    ...(text ? [text] : []),
  ].join("\n");
}

export function encodeFileReferenceMessage(
  text: string,
  files: readonly WorkspaceFileReference[],
) {
  if (!files.length) return text;
  const items = files.map((file) => {
    const remote = parseRemoteProjectPath(file.path);
    return remote
      ? { ...file, path: remote.remotePath, remoteProject: remote.projectId }
      : file;
  });
  return [
    text,
    messageMarker + JSON.stringify({ id: crypto.randomUUID(), files: items }),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function decodeFileReferenceMessage(raw: string) {
  const at = raw.lastIndexOf(messageMarker);
  if (at < 0 || (at > 0 && raw.slice(at - 2, at) !== "\n\n")) return null;
  try {
    const value = asRecord(JSON.parse(raw.slice(at + messageMarker.length)));
    if (
      !value ||
      typeof value.id !== "string" ||
      !Array.isArray(value.files) ||
      !value.files.length
    )
      return null;
    const items = (value.files as unknown[]).map((raw) => {
      const item = readWorkspaceFileReference(raw);
      if (!item || !raw || typeof raw !== "object" || !("remoteProject" in raw))
        return item;
      if (
        typeof raw.remoteProject !== "string" ||
        !/^[\w-]+$/.test(raw.remoteProject) ||
        !item.path.startsWith("/")
      )
        return null;
      return {
        ...item,
        path: formatRemoteProjectPath(raw.remoteProject, item.path),
      };
    });
    if (!items.every((item) => item !== null)) return null;
    return {
      id: value.id,
      text: at === 0 ? "" : raw.slice(0, at - 2),
      files: mergeFileReferences(items),
    };
  } catch {
    return null;
  }
}
