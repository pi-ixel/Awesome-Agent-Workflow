import { pathKey } from "../../../shared/panelPaths.ts";
import type { WorkbenchService } from "../../workbench/service.ts";
import { historyOwners } from "../editor/history.ts";
import type { DocumentEditor, DocumentSnapshot } from "../types.ts";
import { readDocumentTab } from "./documentTabs.tsx";

interface Owner {
  project: string;
  path: string;
  docId: string;
  release?: () => void;
}

// 只跟踪实际挂载过的文件。关闭后注销所有权，使延迟卸载的旧视图不能写回。
export function historyTabs(
  editor: DocumentEditor,
  panels: WorkbenchService["panels"],
) {
  const held = new Map<string, Owner>();
  function release(key: string, owner: Owner) {
    held.delete(key);
    owner.release?.();
  }
  function acquire(project: string, { path, docId }: DocumentSnapshot) {
    const fileKey = pathKey(path);
    const key = JSON.stringify([project, fileKey]);
    const previous = held.get(key);
    if (previous && previous.docId !== docId) release(key, previous);
    if (
      !panels.getState().projects[project]?.tabs.some((tab) => {
        const file = readDocumentTab(tab, "file");
        return file && pathKey(file.path) === fileKey;
      })
    )
      return;
    const owner: Owner = held.get(key) ?? { project, path, docId };
    held.set(key, owner);
    return {
      token: owner,
      retain() {
        if (held.get(key) !== owner || editor.snapshot(path)?.docId !== docId)
          return false;
        owner.release ??= editor.retain(path);
        return true;
      },
    };
  }
  return {
    close(project: string) {
      for (const [key, owner] of held)
        if (owner.project === pathKey(project)) release(key, owner);
    },
    attach() {
      historyOwners.set(editor, acquire);
      const unsubscribe = panels.subscribe(({ projects }, previous) => {
        if (projects === previous.projects) return;
        const remaining = new Map<string, Set<string>>();
        for (const [key, owner] of held) {
          const { project, path } = owner;
          const tabs = projects[project]?.tabs;
          if (tabs === previous.projects[project]?.tabs) continue;
          let files = remaining.get(project);
          if (!files) {
            files = new Set();
            for (const tab of tabs ?? []) {
              const file = readDocumentTab(tab, "file");
              if (file) files.add(pathKey(file.path));
            }
            remaining.set(project, files);
          }
          if (!files.has(pathKey(path))) release(key, owner);
        }
      });
      return () => {
        unsubscribe();
        historyOwners.delete(editor);
        for (const [key, owner] of held) release(key, owner);
      };
    },
  };
}
