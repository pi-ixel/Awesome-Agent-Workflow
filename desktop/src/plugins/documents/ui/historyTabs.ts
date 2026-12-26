import { pathKey } from "../../../shared/panelPaths.ts";
import type { WorkbenchService } from "../../workbench/service.ts";
import { retainHistory } from "../editor/history.ts";
import type { DocumentEditor } from "../types.ts";
import { readDocumentTab } from "./documentTabs.tsx";

// 文件面板只挂载活动标签。仅在有历史的视图卸载时增加持有者，不预读后台文件。
export function historyTabs(
  editor: DocumentEditor,
  panels: WorkbenchService["panels"],
) {
  const held = new Map<string, { project: string; release: () => void }>();
  // 项目关闭回调可能先于活动编辑器卸载，旧视图不得重新持有已关闭项目。
  const closed = new WeakSet<object>();
  function release(key: string) {
    const owner = held.get(key);
    held.delete(key);
    owner?.release();
  }
  function open(key: string, project: string) {
    const tabs = panels.getState().projects[project]?.tabs;
    return tabs?.some((tab) => {
      const file = readDocumentTab(tab, "file");
      return file && pathKey(file.path) === key;
    });
  }
  function retain(path: string) {
    const key = pathKey(path);
    const doc = editor.snapshot(path);
    if (!doc || closed.has(doc) || held.has(key)) return;
    const project = Object.keys(panels.getState().projects).find((id) =>
      open(key, id),
    );
    if (project) held.set(key, { project, release: editor.retain(path) });
  }
  return {
    close(project: string) {
      for (const tab of panels.getState().projects[pathKey(project)]?.tabs ??
        []) {
        const file = readDocumentTab(tab, "file");
        const doc = file && editor.snapshot(file.path);
        if (doc) closed.add(doc);
      }
      for (const [key, owner] of held)
        if (owner.project === pathKey(project)) release(key);
    },
    attach() {
      retainHistory.set(editor, retain);
      const unsubscribe = panels.subscribe(({ projects }, previous) => {
        if (projects === previous.projects) return;
        const remaining = new Map<string, Set<string>>();
        for (const [key, { project }] of held) {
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
          if (!files.has(key)) release(key);
        }
      });
      return () => {
        unsubscribe();
        retainHistory.delete(editor);
        for (const key of held.keys()) release(key);
      };
    },
  };
}
