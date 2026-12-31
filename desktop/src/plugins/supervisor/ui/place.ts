/**
 * Supervisor 页面借用应用共用的外框：右侧边栏、终端、完整视图和会话页是同一套。
 *
 * - 看哪个项目：事项看它自己的；Supervisor 和 Bot 的对话看上次看的。
 *   换过的、面板还开着的，回到这段对话时照旧；
 * - 每段对话记着自己打开的标签，背后换了会话也还在；
 * - 离开页面时把原来的项目和布局还回去。
 */
import { createStore } from "zustand/vanilla";
import {
  insidePath,
  parseRemoteProjectPath,
  pathKey,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import { listProjects } from "../../../shared/projectList.ts";
import type { ProjectService, SessionTarget } from "../../project/service.ts";
import type { ScheduledTasksService } from "../../scheduledTasks/service.ts";
import type { WorkbenchService } from "../../workbench/service.ts";
import type { PanelTab, WorkAreaFrame } from "../../workbench/types.ts";
import { projectsOf } from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import type { Threads } from "../threads/threads.ts";
import type { SupervisorView, ViewStore } from "./view.ts";

export const progressPanel = "supervisor-progress";
export const runPanel = "supervisor-run";
const scopeAgent = "supervisor";

export interface PlaceState {
  /** 右侧边栏正在看的项目；不在 Supervisor 页面上时为空。 */
  readonly project: string | null;
  /** 能换到的项目。 */
  readonly projects: readonly string[];
  /** 展开着的标签；收起时为空。 */
  readonly tab: string | null;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);
/** 记在谁名下：一段对话，或一页。 */
const keyOf = ({ page, threadId }: SupervisorView) =>
  page === "chat" ? threadId : `page:${page}`;

export function createPlace(deps: {
  readonly workbench: Pick<
    WorkbenchService,
    "navigation" | "panels" | "openPath"
  >;
  readonly project: {
    readonly projects: Pick<ProjectService["projects"], "workspace">;
    readonly sessions: Pick<ProjectService["sessions"], "placeForeground">;
  };
  readonly scheduledTasks: Pick<
    ScheduledTasksService,
    "store" | "openRunDetails" | "closeRunDetails"
  >;
  readonly matters: Pick<MatterStore, "store">;
  readonly threads: Pick<Threads, "store"> & {
    readonly targetOf: (threadId: string) => SessionTarget | undefined;
  };
  readonly view: ViewStore;
  readonly home: () => string | null;
}) {
  const { workbench, project, scheduledTasks, matters, threads, view } = deps;
  const { navigation, panels } = workbench;
  const { workspace } = project.projects;
  const store = createStore<PlaceState>(() => ({
    project: null,
    projects: [],
    tab: null,
  }));
  const frame = createStore<WorkAreaFrame>(() => ({
    isConversation: view.getState().page === "chat",
  }));
  let isEntered = false;
  let isSyncing = false;
  /** 面板现在是谁的。 */
  let shownKey = "";
  /** 页面还没打开时要看的，打开后再展开。 */
  let pending: PanelTab | null = null;

  const items = () => matters.store.getState().items;
  const isPrivate = (path: string) =>
    workspace
      .getState()
      .privatePaths?.some((item) => pathKey(item) === pathKey(path)) === true;
  const known = () => listProjects(workspace.getState()).paths;
  /** 能看的项目，第一个是默认的。 */
  function choices(): readonly string[] {
    const { page, threadId } = view.getState();
    const matter =
      page === "chat" ? items().find(({ id }) => id === threadId) : undefined;
    const own = matter ? projectsOf(matter, items()) : [];
    if (own.length) return own;
    const { borrowed, contextPath } = navigation.getState();
    const last = borrowed ? borrowed.contextPath : contextPath;
    const all = known();
    if (last && !isPrivate(last))
      return [last, ...all.filter((path) => pathKey(path) !== pathKey(last))];
    if (all.length) return all;
    // 一个项目都没有：至少能看它自己写的东西。
    const home = deps.home();
    return home ? [home] : [];
  }

  function pick(list: readonly string[]): string | undefined {
    const kept = view.getState().places[keyOf(view.getState())];
    return kept && (kept.isOpen || kept.instead === list[0])
      ? kept.project
      : list[0];
  }

  function remember(at: string, isOpen: boolean, isChosen = false) {
    const { places } = view.getState();
    const key = keyOf(view.getState());
    const instead = choices()[0] ?? at;
    const kept = places[key];
    if (kept?.project === at && kept.isOpen === isOpen && !isChosen) return;
    // 没换过、面板也收着：不用记，下次看那时的默认。
    const isDefault = at === instead && !isOpen;
    if (!kept && isDefault) return;
    const others = Object.fromEntries(
      Object.entries(places).filter(([id]) => id !== key),
    );
    view.setState({
      places: isDefault
        ? others
        : {
            ...others,
            [key]: {
              project: at,
              isOpen,
              instead:
                isChosen || kept?.project !== at ? instead : kept.instead,
            },
          },
    });
  }

  const isOurs = (path: string) =>
    panels.getState().scopes[pathKey(path)]?.agent === scopeAgent;
  const release = (path: string | null) => {
    if (path && isOurs(path)) panels.getState().selectScope(path);
  };
  const panelOf = (path: string) => panels.getState().projects[pathKey(path)];

  function sync(): void {
    if (isSyncing) return;
    isSyncing = true;
    try {
      const state = view.getState();
      const isConversation = state.page === "chat";
      if (frame.getState().isConversation !== isConversation)
        frame.setState({ isConversation });
      if (!isEntered) return;
      const projects = choices();
      const wanted = pick(projects);
      if (!wanted) return;
      navigation.getState().borrowContext(wanted);
      const { borrowed, contextPath: at } = navigation.getState();
      if (!borrowed || !at) return;
      const target = isConversation
        ? threads.targetOf(state.threadId)
        : undefined;
      panels.getState().selectScope(at, {
        agent: scopeAgent,
        owner: keyOf(state),
        session: target?.sessionId ?? null,
        ...(target ? { workspace: target.workspacePath } : {}),
      });
      project.sessions.placeForeground(
        isConversation ? { project: at, draftOwner: state.threadId } : null,
      );
      const previous = store.getState();
      // 挨着看几件事的进展：换到还没开过面板的一件，进展接着开。
      if (
        previous.tab === progressPanel &&
        shownKey !== keyOf(state) &&
        items().some(({ id }) => id === state.threadId) &&
        isConversation &&
        !panelOf(at)?.tabs.length
      )
        pending ??= { id: progressPanel, kind: progressPanel };
      shownKey = keyOf(state);
      if (previous.project !== at) release(previous.project);
      if (previous.project !== at || !sameList(previous.projects, projects))
        store.setState({ project: at, projects });
      if (pending) {
        const tab = pending;
        pending = null;
        panels.getState().openTab(at, tab);
      }
      readTab();
    } finally {
      isSyncing = false;
    }
  }

  function readTab(): void {
    const { project: at, tab: before } = store.getState();
    if (!isEntered || !at || !isOurs(at)) return;
    const panel = panelOf(at);
    const tab = panel?.open ? panel.active : null;
    if (tab !== before) store.setState({ tab });
    remember(at, panel?.open === true);
    if (tab !== runPanel && scheduledTasks.store.getState().openedRun)
      scheduledTasks.closeRunDetails();
  }

  function openTab(tab: PanelTab): void {
    const { project: at } = store.getState();
    if (isEntered && at) panels.getState().openTab(at, tab);
    else pending = tab;
  }

  /** 右侧边栏换到这个项目；开着的时候接着开着，看的是文件、Git 这类就换成那边的。 */
  function show(path: string): void {
    const { project: at } = store.getState();
    if (!isEntered || !at || pathKey(at) === pathKey(path)) return;
    const panel = panelOf(at);
    remember(path, panel?.open === true, true);
    sync();
    if (store.getState().project !== path || !panel?.open) return;
    const active = panel.tabs.find(({ id }) => id === panel.active);
    if (active && active.id === active.kind && active.kind !== "new-tab")
      panels.getState().openTab(path, { id: active.id, kind: active.kind });
    else panels.getState().open(path);
  }

  /** 本机文件在哪个项目里都能打开；远程项目和本机的要分开。 */
  function projectFor(path: string): string {
    const at = store.getState().project ?? deps.home() ?? "";
    if (/^https?:\/\//i.test(path)) return at;
    const host = parseRemoteProjectPath(path)?.projectId;
    const isReachable = (item: string) =>
      parseRemoteProjectPath(item)?.projectId === host;
    if (isReachable(at)) return at;
    const reachable = known().filter(isReachable);
    const found =
      reachable.find((item) => insidePath(projectFolderPath(item), path)) ??
      reachable[0] ??
      (host ? undefined : deps.home());
    if (!found) return at;
    show(found);
    return found;
  }

  async function openPath(
    path: string,
    line?: number,
    anchor?: HTMLElement,
  ): Promise<void> {
    if (!store.getState().project) return;
    await workbench.openPath(projectFor(path), path, line, undefined, {
      ...(anchor ? { anchor } : {}),
    });
  }

  const stops = [
    view.subscribe((next, previous) => {
      if (
        next.page !== previous.page ||
        next.threadId !== previous.threadId ||
        next.places !== previous.places
      )
        sync();
    }),
  ];

  /** 页面打开时调用，返回离开时的收尾。 */
  function enter(): () => void {
    isEntered = true;
    const listeners = [
      matters.store.subscribe(sync),
      threads.store.subscribe(sync),
      workspace.subscribe(sync),
      panels.subscribe(() => {
        if (!isSyncing) readTab();
      }),
      navigation.subscribe(({ borrowed, contextPath }) => {
        // 去了别的页面：布局马上让出来。
        if (!borrowed) release(store.getState().project);
        else if (!contextPath) sync();
      }),
    ];
    sync();
    return () => {
      isEntered = false;
      for (const stop of listeners) stop();
      release(store.getState().project);
      project.sessions.placeForeground(null);
      navigation.getState().returnContext();
      store.setState({ project: null, projects: [], tab: null });
    };
  }

  return {
    store,
    frame,
    enter,
    show,
    projectFor,
    openPath,
    toggleProgress(): void {
      const { project: at, tab } = store.getState();
      if (at && tab === progressPanel) panels.getState().collapse(at);
      else openTab({ id: progressPanel, kind: progressPanel });
    },
    /** 看一份定时任务的结果；再看别的就换成那份。 */
    async openRun(runId: string): Promise<void> {
      await scheduledTasks.openRunDetails(runId);
      openTab({ id: runPanel, kind: runPanel, data: { runId } });
    },
    dispose(): void {
      for (const stop of stops) stop();
    },
  };
}

export type Place = ReturnType<typeof createPlace>;
