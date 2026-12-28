import { isMapperXml } from "../../../shared/codeOptions.ts";
import { insidePath, pathKey } from "../../../shared/panelPaths.ts";
import { markdownDirty } from "../editor/editor.ts";
import { completeNavigationText, navigationRead, editableSource, inspect, sourceContents } from "../files/textWindow.ts";
import type { DocumentsService } from "../service.ts";
import type { Visit } from "../codeNavigation/navigationHistory.ts";
import type { DefinitionTarget } from "../ui/javaDefinition.ts";
import type { useGrant } from "../codeNavigation/useGrant.ts";

export type Grant = NonNullable<ReturnType<typeof useGrant>>;
export type Hit = Awaited<ReturnType<Grant["textPage"]>>["items"][number] & {
  hitByte?: number;
  endByte?: number;
};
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
  const end =
    row.endColumn === undefined ? character + match.length : row.endColumn - 1;
  if (
    !query ||
    !match ||
    !Number.isSafeInteger(line) ||
    !Number.isSafeInteger(character) ||
    !Number.isSafeInteger(end) ||
    line < 0 ||
    character < 0 ||
    (row.matchedTruncated
      ? !row.proof || !row.matched || end <= character + match.length
      : end !== character + match.length)
  )
    return null;
  // Search presents logical lines; navigation uses the original LF-based
  // document, including the BOM and standalone CR code units.
  let rawLine = 0,
    rawStart = 0;
  let from = !row.dirty && text.startsWith("\uFEFF") ? 1 : 0;
  const breaks = /\r\n?|\n/g;
  for (let i = 0; i < line; i++) {
    const br = breaks.exec(text);
    if (!br) return null;
    from = breaks.lastIndex;
    if (br[0] !== "\r") {
      rawLine++;
      rawStart = from;
    }
  }
  const length = (breaks.exec(text)?.index ?? text.length) - from;
  const shift = from - rawStart;
  if (end > length || !text.startsWith(match, from + character)) return null;
  // 展示前缀可以很短，完整范围由宿主复验过的结束列确定，不能截断代理对。
  const last = text.charCodeAt(from + end);
  if (last >= 0xdc00 && last <= 0xdfff) return null;
  return {
    path: row.path,
    text,
    range: {
      start: { line: rawLine, character: character + shift },
      end: { line: rawLine, character: end + shift },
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
  return verifiedHit(documents, grant, id, row, active, async (draft, valid) => {
    const text = draft ?? await readSmallText(documents, row.path, valid);
    return text == null ? null : location(row, query, text);
  });
}

export async function verifiedHit<T>(
  documents: DocumentsService,
  grant: Grant,
  id: string,
  row: Hit,
  active: () => boolean,
  read: (draft: string | undefined, valid: () => boolean) => Promise<T | null>,
) {
  const valid = () =>
    active() && grant.current() && insidePath(grant.root, row.path);
  const confirm = async () =>
    valid() && (await grant.textConfirm(id, row)) && valid();
  if (!valid()) return null;
  const draft = () => documents.editor?.snapshot?.(row.path);
  const before = draft();
  if (row.dirty !== !!(before && markdownDirty(before))) return null;
  // 分段窗口没有普通文档快照，不能以磁盘正文替代未保存的命中。
  if (row.dirty && (!row.proof || before?.conflict)) return null;
  if (!(await confirm())) return null;
  if (row.dirty && !before) return null;
  const result = await read(row.dirty ? before?.text : undefined, valid);
  if (result == null || !(await confirm())) return null;
  const after = draft();
  if (
    after?.conflict ||
    before?.docId !== after?.docId ||
    before?.bufferVersion !== after?.bufferVersion ||
    row.dirty !== !!(after && markdownDirty(after))
  )
    return null;
  return result;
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
  const action = navigationRead(path);
  const chunk = await documents.textWindow?.(path, action);
  if (!valid()) return null;
  const content = action.navigation && chunk ? completeNavigationText(chunk) : undefined;
  const info = content === undefined && chunk ? inspect(path, chunk) : null;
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
  const data = content === undefined ? await documents.preview(path) : { kind: "text", content };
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
  if (!grant?.current() || (!/\.(java|rs|[jt]sx?|vue)$/i.test(path) && !isMapperXml(grant.root, path))) return;
  const target = channels.get(grant)?.target;
  // 原生 Windows 路径与标签的分隔符可能不同，需与 receiveLocation 的接收方一致。
  return target && pathKey(target.path) === pathKey(path) ? target : undefined;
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
