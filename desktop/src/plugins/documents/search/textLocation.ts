import { insidePath } from "../../../shared/panelPaths.ts";
import { markdownDirty } from "../editor/editor.ts";
import { editableSource, inspect, sourceContents } from "../files/textWindow.ts";
import type { DocumentsService } from "../service.ts";
import type { Visit } from "../codeNavigation/navigationHistory.ts";
import type { DefinitionTarget } from "../ui/javaDefinition.ts";
import type { useGrant } from "../codeNavigation/useGrant.ts";

export type Grant = NonNullable<ReturnType<typeof useGrant>>;
export type Hit = Awaited<ReturnType<Grant["textPage"]>>["items"][number];
export const hitKey = (row: Hit) =>
  JSON.stringify([row.path, row.line, row.column]);

export function groupHits(items: Hit[]) {
  const groups = new Map<string, Hit[]>();
  for (const row of items) {
    const group = groups.get(row.path);
    if (group) group.push(row);
    else groups.set(row.path, [row]);
  }
  return groups;
}

// 全文命中行列从 1 开始，列和 DOM 偏移都以 UTF-16 计。
export function location(
  row: Hit,
  query: string,
  text: string,
): DefinitionTarget | null {
  const line = row.line - 1,
    character = row.column - 1;
  const match = row.matched ?? query;
  if (
    !query ||
    !match ||
    (row.endColumn !== undefined &&
      row.endColumn !== row.column + match.length) ||
    line < 0 ||
    character < 0 ||
    !text.split("\n")[line]?.startsWith(match, character)
  )
    return null;
  return {
    path: row.path,
    text,
    range: {
      start: { line, character },
      end: { line, character: character + match.length },
    },
  };
}

export async function readHit(
  documents: DocumentsService,
  grant: Grant,
  id: string,
  row: Hit,
  query: string,
  active: () => boolean,
) {
  const valid = () =>
    active() && grant.current() && insidePath(grant.root, row.path);
  const confirm = async () =>
    valid() && (await grant.textConfirm(id, row)) && valid();
  if (row.dirty || !(await confirm())) return null;
  const text = await readSmallText(documents, row.path, valid);
  if (text === null || !(await confirm())) return null;
  return location(row, query, text);
}

export async function readSmallText(
  documents: DocumentsService,
  path: string,
  valid: () => boolean,
  requireVersion = false,
) {
  return (
    (await readSmallSnapshot(documents, path, valid, requireVersion))?.text ??
    null
  );
}

export function draftSnapshot(documents: DocumentsService,path:string) {
  const doc=documents.editor?.snapshot?.(path);
  if (!doc || !markdownDirty(doc)) return undefined;
  return doc.conflict ? null : {text:doc.text,version:"draft/"+doc.docId+"/"+doc.bufferVersion};
}

export async function readSmallSnapshot(
  documents: DocumentsService,
  path: string,
  valid: () => boolean,
  requireVersion = false,
) {
  if (!valid()) return null;
  const draft=draftSnapshot(documents,path);
  if(draft!==undefined)return draft;
  const chunk = await documents.textWindow?.(path, { op: "read", offset: 0 });
  const info=chunk && inspect(path,chunk);
  if (
    !valid() ||
    (requireVersion && !chunk?.version) ||
    (info && !editableSource(path,info))
  )
    return null;
  const read=documents.textWindow;
  if (chunk && info && read) {
    const text=await sourceContents(chunk,offset=>read(path,{op:"read",offset}),valid);
    if(!valid() || draftSnapshot(documents,path)!==undefined) return null;
    return {text,version:chunk.version};
  }
  const data = await documents.preview(path);
  if (data.kind !== "text" || !valid()) return null;
  if (chunk) {
    const after = await documents.textWindow?.(path, { op: "read", offset: 0 });
    if (!valid() || !after || after.dirty || chunk.version !== after.version)
      return null;
  }
  return draftSnapshot(documents,path)===undefined ? { text: data.content, version: chunk?.version } : null;
}

// 短暂交接给同一授权下的正式文件视图，兼容目标标签已经挂载的情况。
type Receiver = (target: Visit) => boolean;
const channels = new WeakMap<
  Grant,
  { receivers: Set<Receiver>; target?: Visit }
>();
function channel(grant: Grant) {
  let entry = channels.get(grant);
  if (!entry) {
    entry = { receivers: new Set() };
    channels.set(grant, entry);
  }
  return entry;
}
// Use the existing short-lived, authorized handoff only; never cache the file in history.
export function pendingCodeVisit(grant: Grant | undefined, path: string) {
  if (!grant?.current() || !/\.(java|rs|[jt]sx?|vue)$/i.test(path)) return;
  const target = channels.get(grant)?.target;
  return target?.path === path ? target : undefined;
}
export function receiveLocation(grant: Grant, receive: Receiver) {
  const entry = channel(grant);
  entry.receivers.add(receive);
  if (entry.target && grant.current() && receive(entry.target))
    delete entry.target;
  return () => {
    entry.receivers.delete(receive);
  };
}
export function revealLocation(grant: Grant, target: Visit) {
  if (
    !grant.current() ||
    ![grant.root, ...(grant.related ?? [])].some((root) =>
      insidePath(root, target.path),
    )
  )
    return;
  const entry = channel(grant);
  delete entry.target;
  for (const receive of entry.receivers) if (receive(target)) return;
  entry.target = target;
  window.setTimeout(() => {
    if (entry.target === target) delete entry.target;
  }, 3000);
}
