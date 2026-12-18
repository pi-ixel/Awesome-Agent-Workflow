/** Supervisor 侧栏：新建跟进项，看简报、全部或某个项目的跟进项。 */
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { SidebarCreateButton } from "../../../shared/ui/SidebarCreateButton.tsx";
import { SidebarItemTitle } from "../../../shared/ui/SidebarItemTitle.tsx";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGlyph,
  PlusIcon,
} from "../../../shared/ui/icons.tsx";
import {
  needsYou,
  sameProject,
  type FollowUpFilter,
} from "../followUps/state.ts";
import { useProjects, useSchedules, useSupervisor } from "./supervisorHooks.ts";

const sameFilter = (a: FollowUpFilter, b: FollowUpFilter) =>
  a.kind === "project"
    ? b.kind === "project" && sameProject(a.path, b.path)
    : a.kind === b.kind;

export function SupervisorSidebar() {
  const { store } = useSupervisor();
  const items = useStore(store, (state) => state.items);
  const filter = useStore(store, (state) => state.filter);
  // 右侧面板收起时没有哪一项是当前的。
  const page = useStore(store, (state) =>
    state.isPanelOpen ? state.page : null,
  );
  const projects = useProjects();
  const unread = useSchedules().runs.filter((run) => run.unread).length;
  const [isProjectsOpen, setProjectsOpen] = useState(true);
  const needed = items.filter(needsYou).length;
  const groups = useMemo(() => {
    const counts = new Map<string, { path: string; count: number }>();
    for (const item of items) {
      if (!item.project) continue;
      const key = pathKey(item.project);
      const entry = counts.get(key) ?? { path: item.project, count: 0 };
      if (item.status !== "done") entry.count += 1;
      counts.set(key, entry);
    }
    return [...counts.values()].sort((a, b) =>
      projects.name(a.path).localeCompare(projects.name(b.path), "zh-CN"),
    );
  }, [items, projects]);
  const row = (
    next: FollowUpFilter,
    label: string,
    total: number,
    hint?: string,
  ) => (
    <li key={next.kind === "project" ? next.path : next.kind}>
      <NavigationRow
        aria-current={
          (page === "followUps" && sameFilter(next, filter)) || undefined
        }
        onClick={() =>
          store.setState({ filter: next, page: "followUps", isPanelOpen: true })
        }
      >
        {next.kind === "project" && <FolderGlyph isExpanded={false} />}
        <SidebarItemTitle hint={hint}>{label}</SidebarItemTitle>
        {total > 0 && (
          <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
            {total}
          </span>
        )}
      </NavigationRow>
    </li>
  );
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-2"
      aria-label="跟进项筛选"
    >
      <SidebarCreateButton
        label="新建跟进项"
        Icon={PlusIcon}
        onClick={() => store.setState({ detail: "new" })}
      />
      <nav aria-label="筛选跟进项" className="min-h-0 overflow-y-auto">
        <ul>
          <li>
            <NavigationRow
              aria-current={page === "brief" || undefined}
              onClick={() =>
                store.setState({ page: "brief", isPanelOpen: true, error: "" })
              }
            >
              <SidebarItemTitle>简报</SidebarItemTitle>
              {needed > 0 && (
                <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
                  {needed}
                </span>
              )}
            </NavigationRow>
          </li>
          {row(
            { kind: "all" },
            "全部跟进项",
            items.filter((item) => item.status !== "done").length,
          )}
        </ul>
        <ul className="mt-3">
          <li>
            <NavigationRow
              aria-current={page === "schedules" || undefined}
              onClick={() =>
                store.setState({
                  page: "schedules",
                  isPanelOpen: true,
                  error: "",
                })
              }
            >
              <SidebarItemTitle>定时任务</SidebarItemTitle>
              {unread > 0 && (
                <span
                  role="img"
                  aria-label={`${unread} 个新结果`}
                  data-hint={`${unread} 个新结果`}
                  className="size-1.5 shrink-0 rounded-pill bg-brand"
                />
              )}
            </NavigationRow>
          </li>
          <li>
            <NavigationRow
              aria-current={page === "ledger" || undefined}
              onClick={() =>
                store.setState({ page: "ledger", isPanelOpen: true, error: "" })
              }
            >
              <SidebarItemTitle>账本</SidebarItemTitle>
            </NavigationRow>
          </li>
        </ul>
        {groups.length > 0 && (
          <section aria-label="项目" className="mt-3">
            <NavigationRow
              aria-expanded={isProjectsOpen}
              onClick={() => setProjectsOpen(!isProjectsOpen)}
            >
              <SidebarItemTitle>项目</SidebarItemTitle>
              {isProjectsOpen ? (
                <ChevronDownIcon className="ui-icon-14 shrink-0 text-ink-mute" />
              ) : (
                <ChevronRightIcon className="ui-icon-14 shrink-0 text-ink-mute" />
              )}
            </NavigationRow>
            <ul
              hidden={!isProjectsOpen}
              className="ml-2 border-l border-line pl-1.5"
            >
              {groups.map((group) =>
                row(
                  { kind: "project", path: group.path },
                  projects.name(group.path),
                  group.count,
                  group.path,
                ),
              )}
            </ul>
          </section>
        )}
      </nav>
    </section>
  );
}
