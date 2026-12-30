import type { SessionInfo } from "../../../contracts/agent/session.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { HostStorage } from "../../host/types.ts";
import type { SessionSummary } from "./indexTypes.ts";
import { sessionAgentId } from "./sessionDeletion.ts";
import { agentSessionTitle, displayTitleOf } from "./sessionTitles.ts";

type Owner = { workspacePath: string; agentKey: string };
type Source = Owner & { sessionId: string };
type Link = {
  project: string;
  agent: string;
  parentId: string;
} & (
  { state: "pending"; id?: string } | { state: "branch" | "child"; id: string }
);

const key = "aaw-desktop/session-forks.v1";
const agentId = (agent: string) => sessionAgentId(agent) ?? agent;
const scope = (owner: Owner) =>
  JSON.stringify([agentId(owner.agentKey), pathKey(owner.workspacePath)]);
const matches = (owner: Owner, link: Link) =>
  link.agent === agentId(owner.agentKey) &&
  link.project === pathKey(owner.workspacePath);

function isLink(value: unknown): value is Link {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<Link>;
  return (
    typeof item.agent === "string" &&
    !!item.agent &&
    typeof item.project === "string" &&
    !!item.project &&
    typeof item.parentId === "string" &&
    !!item.parentId &&
    (item.state === "pending" ||
      item.state === "branch" ||
      item.state === "child") &&
    ((item.state === "pending" && item.id === undefined) ||
      (typeof item.id === "string" && !!item.id && item.id !== item.parentId))
  );
}

/** 仅保存待核对请求和已打开会话的关系。标题、历史和草稿仍由原会话索引管理。 */
export function createSessionForks(storage: HostStorage) {
  let links: Link[] = [];
  let isDamaged = false;
  try {
    const saved: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    if (Array.isArray(saved) && saved.every(isLink)) links = saved;
    else isDamaged = true;
  } catch {
    isDamaged = true;
  }
  let writes = Promise.resolve();
  const discovered = new Map<
    string,
    Map<string, { parentId: string; info: SessionInfo }>
  >();
  function write(change: (current: Link[]) => Link[]) {
    const task = writes.then(async () => {
      if (isDamaged) throw new Error("分支核对记录无法读取，已暂停创建分支。");
      const next = change(links);
      if (next === links) return;
      const value = JSON.stringify(next);
      if (storage.setConfigurationItem)
        await storage.setConfigurationItem(key, value);
      else storage.setItem(key, value);
      links = next;
    });
    writes = task.catch(() => {});
    return task;
  }
  const pending = (target: Source) =>
    links.find(
      (item) =>
        matches(target, item) &&
        item.parentId === target.sessionId &&
        item.state === "pending",
    );
  const parent = (target: Source) =>
    links.find((item) => matches(target, item) && item.id === target.sessionId)
      ?.parentId ??
    discovered.get(scope(target))?.get(target.sessionId)?.parentId;

  function replace(target: Source, value?: Pick<Link, "state" | "id">) {
    return write((current) => {
      if (value?.state === "pending" && !value.id && pending(target))
        throw new Error("存在待核对的分支请求，请先核对后再创建。");
      const next = current.filter(
        (item) =>
          !matches(target, item) ||
          !(
            (item.parentId === target.sessionId && item.state === "pending") ||
            (value?.id && item.id === value.id)
          ),
      );
      if (value) {
        const owner = {
          agent: agentId(target.agentKey),
          project: pathKey(target.workspacePath),
          parentId: target.sessionId,
        };
        if (value.state === "pending")
          next.push({ ...owner, state: "pending", id: value.id });
        else if (value.id)
          next.push({ ...owner, state: value.state, id: value.id });
      }
      return next;
    });
  }

  return {
    parent,
    pending,
    discoveredIds: (owner: Owner) =>
      new Set(discovered.get(scope(owner))?.keys()),
    isOpenedChild: (target: Source) =>
      links.some(
        (item) =>
          matches(target, item) &&
          item.id === target.sessionId &&
          item.state === "child",
      ),
    reviewParents: (owner: Owner) =>
      links
        .filter(
          (item) =>
            matches(owner, item) && item.state === "pending" && !item.id,
        )
        .map((item) => item.parentId),
    projects: (agent: string) =>
      links
        .filter((item) => item.agent === agentId(agent))
        .map((item) => item.project),
    begin: (target: Source) => replace(target, { state: "pending" }),
    created: (target: Source, id: string) =>
      replace(target, { state: "pending", id }),
    clear: (target: Source) => replace(target),
    confirm: (target: Source, id: string) =>
      replace(target, { state: "branch", id }),
    opened(target: Source) {
      const known = links.find(
        (item) => matches(target, item) && item.id === target.sessionId,
      );
      if (known?.state === "pending")
        return replace(
          { ...target, sessionId: known.parentId },
          { state: "branch", id: target.sessionId },
        );
      if (known) return;
      const parentId = parent(target);
      if (!parentId) return;
      // 打开一个候选项不能解除父会话的待核对状态。
      return write((current) => [
        ...current,
        {
          agent: agentId(target.agentKey),
          project: pathKey(target.workspacePath),
          state: "child",
          id: target.sessionId,
          parentId,
        },
      ]);
    },
    observe(
      owner: Owner,
      sessions: readonly SessionInfo[],
      visible: (id: string) => boolean,
    ) {
      if (!sessions.some((item) => item.children)) return;
      const found = new Map<string, { parentId: string; info: SessionInfo }>();
      const visit = (item: SessionInfo) => {
        for (const info of item.children ?? []) {
          if (!visible(info.sessionId) || found.has(info.sessionId)) continue;
          found.set(info.sessionId, { parentId: item.sessionId, info });
          visit(info);
        }
      };
      for (const item of sessions) visit(item);
      discovered.set(scope(owner), found);
    },
    /** 只有明确回执或人工确认才能将子会话放入根列表。 */
    project(
      owner: Owner,
      entries: readonly SessionSummary[],
      visible: (id: string) => boolean,
    ) {
      const local = links.filter((item) => matches(owner, item));
      const found = discovered.get(scope(owner));
      if (
        !local.length &&
        !found?.size &&
        !entries.some((item) => item.children || item.pendingFork)
      )
        return entries;
      const items = new Map(entries.map((entry) => [entry.id, entry]));
      const nested = new Map<string, string>();
      const pendingByParent = new Map<string, { sessionId?: string }>();
      const add = (id: string, info?: SessionInfo) => {
        if (items.has(id) || !visible(id)) return;
        const nativeTitle = agentSessionTitle(info?.title) ?? "会话";
        items.set(id, {
          id,
          nativeTitle,
          title: displayTitleOf(
            id,
            nativeTitle,
            owner.agentKey,
            owner.workspacePath,
          ),
          updatedAt: info?.updatedAt ?? null,
        });
      };
      for (const [id, { parentId, info }] of found ?? []) {
        add(id, info);
        nested.set(id, parentId);
      }
      for (const link of local) {
        if (link.state === "pending") {
          add(link.parentId);
          pendingByParent.set(
            link.parentId,
            link.id ? { sessionId: link.id } : {},
          );
        }
        if (!link.id) continue;
        add(link.id);
        if (link.state === "child") {
          add(link.parentId);
          nested.set(link.id, link.parentId);
        } else nested.delete(link.id);
      }
      const groups = new Map<string, SessionSummary[]>();
      for (const id of nested.values()) groups.set(id, []);
      const roots: SessionSummary[] = [];
      for (const entry of items.values()) {
        const children = groups.get(entry.id);
        const pendingFork = pendingByParent.get(entry.id);
        const row =
          children || pendingFork || entry.children || entry.pendingFork
            ? { ...entry, children, pendingFork }
            : entry;
        const parentId = nested.get(entry.id);
        if (parentId) groups.get(parentId)?.push(row);
        else roots.push(row);
      }
      return roots;
    },
    relocate(from: string, to: string) {
      if (!links.some((item) => item.project === pathKey(from))) return;
      return write((current) =>
        current.map((item) =>
          item.project === pathKey(from)
            ? { ...item, project: pathKey(to) }
            : item,
        ),
      );
    },
    forget(target: Source) {
      const keep = (item: Link) =>
        !matches(target, item) ||
        (item.id !== target.sessionId && item.parentId !== target.sessionId);
      if (!links.every(keep)) return write((current) => current.filter(keep));
    },
  };
}
