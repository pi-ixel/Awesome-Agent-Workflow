import type { DocumentsService } from "../service.ts";
type Owner = Pick<DocumentsService, "watch" | "navigationScope">;
type Group = {
  resume?: () => void;
  listeners: Set<(failed: boolean) => void>;
  ready: Promise<() => void>;
};
const guards = new WeakMap<Owner, Map<string, Group>>();
export async function watchScope(
  documents: Owner,
  root: string,
  notify: (failed: boolean) => void,
) {
  let roots = guards.get(documents);
  if (!roots) {
    roots = new Map();
    guards.set(documents, roots);
  }
  let group = roots.get(root);
  if (!group) {
    const listeners = new Set<(failed: boolean) => void>();
    const invalidate = (failed: boolean) => {
      if (failed) roots.delete(root);
      for (const listener of listeners) listener(failed);
    };
    group = {
      listeners,
      ready: documents.watch(
        root,
        [{ path: root, recursive: true }],
        () => invalidate(false),
        () => invalidate(true),
      ),
    };
    roots.set(root, group);
  }
  const current = group;
  current.resume?.();
  const listener = (failed: boolean) => notify(failed);
  current.listeners.add(listener);
  try {
    const stop = await current.ready;
    return () => {
      if (current.listeners.delete(listener) && !current.listeners.size) {
        const scope = documents.navigationScope;
        const grant = scope?.getSnapshot();
        const release = () => {
          current.resume?.();
          if (roots.get(root) === current) roots.delete(root);
          stop();
          if (grant?.root === root && grant.current()) grant.invalidate();
        };
        // Keep the recursive watcher live across the gap between two tabs.
        // A failed watcher or a grant change must never bridge that gap.
        if (!scope || !grant?.current() || roots.get(root) !== current) {
          release();
          return;
        }
        const timer = window.setTimeout(release, 1200);
        const off = scope.subscribe(() => {
          if (scope.getSnapshot() !== grant) release();
        });
        current.resume = () => {
          current.resume = undefined;
          window.clearTimeout(timer);
          off();
        };
      }
    };
  } catch (e) {
    if (roots.get(root) === current) roots.delete(root);
    throw e;
  }
}
