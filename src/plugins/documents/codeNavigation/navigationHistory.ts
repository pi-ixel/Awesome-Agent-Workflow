import { navigationDigest } from "../../../shared/navigationDigest.ts";
import { restoreTrail, saveTrail } from "./historyStorage.ts";
import { insidePath, pathKey } from "../../../shared/panelPaths.ts";
import type { DocumentsService } from "../service.ts";
import type { DefinitionTarget } from "../ui/javaDefinition.ts";
import { draftSnapshot, readSmallSnapshot, type Grant } from "../search/textLocation.ts";

export type CodeOpener = (
  path: string,
  line: number,
  temporary: symbol,
  valid: () => boolean,
  accepted: () => void,
) => Promise<boolean>;
export type Place = Pick<DefinitionTarget, "path" | "range"> & {
  version?: string;
  proof?: string;
  scroll?: { top: number; left: number };
};
export type Visit = DefinitionTarget & Pick<Place, "scroll"> & { partialJump?: boolean };
export function allowed(grant: Grant, path: string) {
  return [grant.root, ...(grant.related ?? [])].some((root) =>
    insidePath(root, path),
  );
}
export function viewport(el: HTMLElement) {
  const body = el.querySelector<HTMLElement>("[data-code-scroll]");
  return { top: body?.scrollTop ?? 0, left: body?.scrollLeft ?? 0 };
}
export async function versionOf(documents: DocumentsService, path: string) {
  const draft=draftSnapshot(documents,path);
  if(draft!==undefined)return draft?.version;
  const chunk = await documents.textWindow?.(path, { op: "read", offset: 0 });
  return chunk && !chunk.dirty && draftSnapshot(documents,path)===undefined ? chunk.version : undefined;
}
// 只恢复位置元数据。实际跳转必须经当前授权和快照复核。
export class Trail {
  readonly temporary = Symbol("代码跳转");
  private entries: Place[] = [];
  private index = -1;
  private grant?: Grant;
  constructor(grant?: Grant) {
    this.grant = grant;
    const restored = grant && restoreTrail(grant);
    if (restored) {
      this.entries = restored.entries;
      this.index = restored.index;
    }
  }
  get current() {
    return this.entries[this.index];
  }
  at(path: string) {
    return !!this.current && pathKey(this.current.path) === pathKey(path);
  }
  can(path: string, delta: number) {
    return this.at(path) && !!this.entries[this.index + delta];
  }
  destination(path: string, delta: -1 | 1) {
    return this.can(path, delta) ? this.entries[this.index + delta] : undefined;
  }
  visit(from: Place, to: Place) {
    this.entries.length = this.index + 1;
    if (this.at(from.path)) this.entries[this.index] = from;
    else this.entries.push(from);
    this.entries.push(to);
    this.entries = this.entries.slice(-200);
    this.index = this.entries.length - 1;
    saveTrail(this.grant, this.entries, this.index);
  }
  async seek(
    delta: 1 | -1,
    documents: DocumentsService,
    grant: Grant,
    valid: () => boolean,
  ) {
    const start = this.index;
    const anchor = this.current;
    if (anchor?.proof) {
      const active = () => this.index === start && grant.current() && valid();
      try {
        if (!active() || !allowed(grant, anchor.path)) return;
        const resolved = await grant.location(anchor.path);
        if (
          !active() ||
          !resolved ||
          pathKey(resolved) !== pathKey(anchor.path)
        )
          return;
        const snapshot = await readSmallSnapshot(
          documents,
          resolved,
          active,
          true,
        );
        if (
          !snapshot ||
          snapshot.version !== anchor.version ||
          (await navigationDigest(snapshot.text)) !== anchor.proof ||
          !active()
        )
          return;
      } catch {
        return;
      }
    }
    for (let i = start + delta; i >= 0 && i < this.entries.length; i += delta) {
      const dest = this.entries[i];
      if (!dest?.version || !allowed(grant, dest.path)) continue;
      const active = () => this.index === start && grant.current() && valid();
      if (!active()) return;
      try {
        const path = await grant.location(dest.path);
        if (!active()) return;
        if (!path || pathKey(path) !== pathKey(dest.path)) continue;
        const snapshot = await readSmallSnapshot(documents, path, active, true);
        if (!snapshot || snapshot.version !== dest.version) continue;
        const { text } = snapshot;
        if (dest.proof && (await navigationDigest(text)) !== dest.proof)
          continue;
        const lines = text.split("\n");
        if (
          [dest.range.start, dest.range.end].some(
            (p) =>
              p.character > (lines[p.line]?.replace(/\r$/, "").length ?? -1),
          )
        )
          continue;
        if (!active()) return;
        return {
          target: { path, text, range: dest.range, scroll: dest.scroll },
          commit: (scroll: Place["scroll"]) => {
            if (this.index !== start || !grant.current() || !valid()) return;
            const here = this.current;
            if (here) here.scroll = scroll;
            this.index = i;
            saveTrail(this.grant, this.entries, this.index);
          },
        };
      } catch {
        if (!active()) return;
      }
    }
  }
}
const histories = new WeakMap<Grant, Trail>();
export function trailFor(grant: Grant) {
  let trail = histories.get(grant);
  if (!trail) {
    trail = new Trail(grant);
    histories.set(grant, trail);
  }
  return trail;
}
