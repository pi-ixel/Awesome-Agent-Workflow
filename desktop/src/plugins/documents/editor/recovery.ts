import { isRemoteProjectPath, pathKey } from "../../../shared/panelPaths.ts";
import type { DocumentSnapshot } from "../types.ts";
import { normalizedText, restoreLineBreaks } from "./textChanges.ts";

export interface RecoveryPort {
  read(
    workspace: string,
    name: string,
  ): Promise<{ token: string; payload: string } | null>;
  write(
    workspace: string,
    name: string,
    expectedToken: string | null,
    payload: string | null,
  ): Promise<string | null>;
}
interface Draft {
  version: 1;
  encoding: "utf-8";
  base: string;
  text: string;
  bufferVersion: number;
  savedVersion: number;
  pendingBase?: string;
}

function decode(payload: string): Draft | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object") return;
  const value = parsed as Partial<Draft>;
  if (
    value.version !== 1 ||
    value.encoding !== "utf-8" ||
    typeof value.base !== "string" ||
    value.base.includes("\0") ||
    (value.pendingBase !== undefined &&
      typeof value.pendingBase !== "string") ||
    typeof value.text !== "string" ||
    /[\r\0]/.test(value.text) ||
    !Number.isSafeInteger(value.bufferVersion) ||
    !Number.isSafeInteger(value.savedVersion) ||
    value.savedVersion! < 1 ||
    value.bufferVersion! < value.savedVersion!
  )
    return;
  return value as Draft;
}

type Session = {
  workspace: string;
  path: string;
  docId: string;
  token: string | null;
  pending?: DocumentSnapshot | null;
  blocked?: boolean;
};

// 每一条路径按读取的版本条件写入。慢磁盘时合并队列中间版本，保留最后一次写入或清除。
export function createRecovery(
  port: RecoveryPort | undefined,
  warn: (session: Session, message: string) => void,
) {
  const pending = new Map<string, Promise<void>>();
  const sessions = new Map<string, Session>();
  async function flush(path: string) {
    const key = pathKey(path);
    while (pending.has(key)) await pending.get(key);
  }
  function schedule(
    key: string,
    session: Session,
    doc: DocumentSnapshot | null,
  ) {
    if (!port || session.blocked) return;
    session.pending = doc;
    if (pending.has(key)) return;
    async function run() {
      while (session.pending !== undefined) {
        const value = session.pending;
        session.pending = undefined;
        if (!value && session.token === null) continue;
        const draft: Draft | null = value && {
          version: 1,
          encoding: "utf-8",
          base: value.base,
          text: value.text,
          bufferVersion: value.bufferVersion,
          savedVersion: value.savedVersion,
          pendingBase: value.pendingSave?.contents,
        };
        const result = await port!.write(
          session.workspace,
          session.path,
          session.token,
          draft ? JSON.stringify(draft) : null,
        );
        if (draft ? !result : result !== null)
          throw new Error("恢复记录回执无效");
        session.token = result;
      }
    }
    // 先登记，再开始异步写入，避免同步订阅者导致重入。
    const writing = Promise.resolve()
      .then(run)
      .catch(() => {
        session.blocked = true;
        session.pending = undefined;
        warn(
          session,
          "恢复记录保存失败，当前内容仅在内存中。请确认保存后再退出。",
        );
      })
      .finally(() => {
        pending.delete(key);
        if (session.pending !== undefined)
          schedule(key, session, session.pending);
      });
    pending.set(key, writing);
  }
  async function open(
    workspace: string,
    doc: DocumentSnapshot,
    valid: () => boolean,
  ): Promise<DocumentSnapshot | undefined> {
    if (!port || isRemoteProjectPath(doc.path)) return doc;
    const key = pathKey(doc.path);
    await flush(doc.path);
    if (!valid()) return;
    let record;
    try {
      record = await port.read(workspace, doc.path);
    } catch {
      return {
        ...doc,
        recoveryError: "无法读取恢复记录，仍可编辑。未保存内容只保留在内存中。",
      };
    }
    if (!valid()) return;
    const session: Session = {
      workspace,
      path: doc.path,
      token: record?.token ?? null,
      docId: doc.docId,
    };
    if (!record) {
      sessions.set(key, session);
      return doc;
    }
    const draft = decode(record.payload);
    if (!draft || !record.token)
      return {
        ...doc,
        recoveryError:
          "恢复记录不兼容或损坏，已保留原记录。当前草稿仅在内存中。",
      };
    sessions.set(key, session);
    const base = draft.pendingBase === doc.base ? doc.base : draft.base;
    if (restoreLineBreaks(base, draft.text) === doc.base) {
      // 上次可能已经写回，清理回执丢失；仅清理此次读到的 token。
      schedule(key, session, null);
      return doc;
    }
    return {
      ...doc,
      base,
      text: draft.text,
      bufferVersion: draft.bufferVersion,
      savedVersion: draft.savedVersion,
      recovered: true,
      conflict: base !== doc.base,
      externalBase: base !== doc.base ? doc.base : undefined,
    };
  }
  function observe(
    doc: DocumentSnapshot | undefined,
    old: DocumentSnapshot | undefined,
  ) {
    if (!old) return;
    const key = pathKey(old.path);
    const session = sessions.get(key);
    if (!session || session.docId !== old.docId) return;
    if (!doc) {
      sessions.delete(key);
      return;
    }
    if (
      doc.base === old.base &&
      doc.text === old.text &&
      doc.savedVersion === old.savedVersion &&
      doc.recovered === old.recovered &&
      doc.saving === old.saving
    )
      return;
    if (doc.saving && doc.text === old.text) return;
    // 保存 V 期间撤销至旧基线，V 落盘后旧基线仍是一份待保存的内容。
    schedule(
      key,
      session,
      doc.saving || doc.conflict || doc.text !== normalizedText(doc.base)
        ? doc
        : null,
    );
  }
  return { open, observe, flush };
}
