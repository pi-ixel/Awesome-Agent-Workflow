/** 放进应用右侧边栏的内容：进展、定时任务的结果，和标签上面选项目的一行。 */
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { MarkdownPageFiles } from "../../../shared/ui/markdown/systemBrowser.ts";
import { Listbox } from "../../../shared/ui/controls.tsx";
import type { PanelViewProps } from "../../workbench/types.ts";
import { ProgressPanel } from "./ProgressPanel.tsx";
import { RunPanel } from "./RunPanel.tsx";
import { useProjects, useSchedules, useSupervisor } from "./supervisorHooks.ts";

const Empty = ({ children }: { readonly children: ReactNode }) => (
  <p className="p-4 text-ui-sm text-ink-mute">{children}</p>
);

/** 正看着的这件事走到哪了。 */
export function ProgressTab() {
  const { view, matters, fileActions } = useSupervisor();
  const threadId = useStore(view, (state) => state.threadId);
  const matter = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === threadId),
  );
  if (!matter) return <Empty>打开一件事项，这里显示它的进展。</Empty>;
  return (
    <MarkdownPageFiles value={fileActions}>
      <ProgressPanel matter={matter} />
    </MarkdownPageFiles>
  );
}

export function RunTab({ tab }: PanelViewProps) {
  const { fileActions } = useSupervisor();
  const { tasks, runs } = useSchedules();
  const run = runs.find(({ id }) => id === tab?.data?.runId);
  if (!run) return <Empty>这次运行的记录已经删除。</Empty>;
  return (
    <MarkdownPageFiles value={fileActions}>
      <RunPanel
        run={run}
        name={tasks.find(({ id }) => id === run.taskId)?.name ?? "结果"}
      />
    </MarkdownPageFiles>
  );
}

/** 文件、Git、终端这些在看哪个项目；只有一个时不用选。 */
export function ProjectLead() {
  const { place } = useSupervisor();
  const { project, projects: choices } = useStore(place.store);
  const projects = useProjects();
  if (!project) return null;
  const shown = choices.some((path) => pathKey(path) === pathKey(project))
    ? choices
    : [project, ...choices];
  if (shown.length < 2) return null;
  const labels = new Map(
    projects.options().map(({ value, label }) => [pathKey(value), label]),
  );
  return (
    <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line px-3">
      <span className="text-ui-sm text-ink-mute">项目</span>
      <Listbox
        label="右侧边栏的项目"
        value={project}
        options={shown.map((path) => ({
          value: path,
          label: labels.get(pathKey(path)) ?? projects.name(path),
        }))}
        onChange={(path) => place.show(path)}
        className="max-w-64 py-0.5 text-ui-sm"
      />
    </div>
  );
}
