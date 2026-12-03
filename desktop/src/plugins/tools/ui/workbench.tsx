import type { Context } from "cordis";
import { useStore } from "zustand";
import { ToolboxIcon, WrenchIcon } from "../../../shared/ui/icons.tsx";
import { pathKey } from "../../../shared/panelPaths.ts";
import { accountToolLibraryOwner } from "../../account/service.ts";
import type { PanelViewProps } from "../../workbench/types.ts";
import { ToolsPanel } from "./ToolsPanel.tsx";
import { ToolsPanelSurface } from "./surface.tsx";
import { ToolPreviewTab } from "./ToolPreviewTab.tsx";
import { ToolRuntimePanel } from "./ToolRuntimePanel.tsx";
import { createToolPresentation, runtimeTabKind } from "./presentation.ts";
import { createWorkshop } from "./workshop.ts";
import { createToolAgentSessions } from "../runtime/agentSessions.ts";
import {
  prepareProjectLauncher,
  projectOverviewPageId,
} from "../../project/service.ts";

export const name = "tools-ui";
export const inject = [
  "tools",
  "workbench",
  "host",
  "project",
  "account",
  "configuration",
];

/**
 * 工坊级设置（独立记录，整条独占）：自定义项目根目录 + 每个工具项目
 * 「最后用的那条会话」。
 *
 * - `projectsParent`：用户选的绝对路径；不存在/为空表示用默认位置。
 * - `projectSessions`：`{ [项目目录]: sessionId }`。会话 id 只在"这个工具
 *   停在哪儿"这件事上有意义，和根目录一起放，换账号/换机器都跟着这份配置走。
 *
 * **这里的键必须同时出现在 `host/storage/storage.ts` 的原生配置白名单里**，
 * 否则 `ctx.configuration` 写下去只是 WebView2 的 localStorage：搬资料目录、
 * 换机器、换 WebView2 profile 就全丢了（2026-11-24 实机核对到的差异）。
 * `tests/plugins/tools/storageGuard.test.ts` 盯着这一条。
 */
const workshopSettingsKey = "aaw-desktop.tools-workshop.v1";
const projectsParentField = "projectsParent";
const projectSessionsField = "projectSessions";
const removedProjectPathsField = "removedProjectPaths";
const refinementSkillsField = "refinementSkills";

/** 预览标签的 kind：`tool-preview:<目录>`，同一个项目只开一个标签。 */
const previewKind = "tool-preview";

export function previewTabId(dir: string): string {
  return `${previewKind}:${pathKey(dir)}`;
}

export function apply(ctx: Context): void {
  const { workbench, tools, host, project, account } = ctx;

  const agentHost = host.toolAgent;
  if (agentHost) {
    ctx.effect(() => {
      const store = ctx.configuration.register(
        "aaw-desktop.tool-agent-sessions.v1",
      );
      const agent = createToolAgentSessions(
        project,
        store,
        () => account.state.getState().currentUser?.id,
      );
      const offAccount = account.state.subscribe(() => agent.accountChanged());
      let disposed = false;
      const listeners: (() => void)[] = [];
      for (const listening of [
        agentHost.listenDetach((instance) => agent.detach(instance)),
        agentHost.listenRequest((request) => {
          void agent.receive(agentHost, request);
        }),
      ]) {
        void listening
          .then((off) => {
            if (disposed) off();
            else listeners.push(off);
          })
          .catch((error: unknown) =>
            console.warn("工具 Agent 服务监听失败", error),
          );
      }
      return () => {
        disposed = true;
        for (const off of listeners) off();
        offAccount();
        agent.dispose();
        store.dispose();
      };
    }, "tools:agent");
  }

  /**
   * 自定义项目根目录的持久化：读出来是合法路径才算设置过；写入 undefined
   * 会把字段从记录里清掉（JSON 序列化丢弃 undefined），回到默认位置。
   */
  const settingsScope = ctx.configuration.register(workshopSettingsKey);
  const rootSettings = {
    read: () => {
      try {
        const value = settingsScope.read()?.[projectsParentField];
        return typeof value === "string" && value.trim() ? value : undefined;
      } catch {
        return undefined;
      }
    },
    write: (value: string | undefined) => {
      try {
        settingsScope.update({ [projectsParentField]: value });
      } catch {
        /* 写不进去只是本次不记住，不影响本次会话内的行为 */
      }
    },
    /**
     * 「每个工具项目最后用的那条会话」。读的时候整份校验一遍：这份记录是
     * 长期躺在配置里的，坏掉一个值不该让「继续开发」在每次点击时抛错。
     */
    sessions: {
      read: () => {
        try {
          const value = settingsScope.read()?.[projectSessionsField];
          if (!value || typeof value !== "object" || Array.isArray(value))
            return undefined;
          const entries = Object.entries(value).filter(
            (entry): entry is [string, string] =>
              typeof entry[0] === "string" && typeof entry[1] === "string",
          );
          return entries.length ? Object.fromEntries(entries) : undefined;
        } catch {
          return undefined;
        }
      },
      readRemovedPaths: () => {
        try {
          const value = settingsScope.read()?.[removedProjectPathsField];
          return Array.isArray(value)
            ? value.filter((path): path is string => typeof path === "string")
            : undefined;
        } catch {
          return undefined;
        }
      },
      write: (
        sessions: Readonly<Record<string, string>>,
        removedPaths: readonly string[],
      ) => {
        try {
          settingsScope.update({
            [projectSessionsField]: sessions,
            [removedProjectPathsField]: removedPaths.length
              ? removedPaths
              : undefined,
          });
        } catch {
          /* 同上：记不住只是下次退回"按最后活动时间猜" */
        }
      },
    },
    /** 专项优化按钮绑定到用户个人 Skill（未设置时默认走内置 tool-dev 参考卡）。 */
    refinementSkills: {
      read: () => {
        try {
          const value = settingsScope.read()?.[refinementSkillsField];
          if (!value || typeof value !== "object" || Array.isArray(value))
            return undefined;
          const entries = Object.entries(value).filter(
            (entry): entry is [string, string] =>
              typeof entry[0] === "string" &&
              typeof entry[1] === "string" &&
              entry[1].trim().length > 0,
          );
          return entries.length ? Object.fromEntries(entries) : undefined;
        } catch {
          return undefined;
        }
      },
      write: (skills: Readonly<Record<string, string>>) => {
        try {
          settingsScope.update({
            [refinementSkillsField]: Object.keys(skills).length
              ? skills
              : undefined,
          });
        } catch {
          /* 写不进去不影响本次会话内绑定 */
        }
      },
    },
  };

  /**
   * 工坊状态挂在插件上而不是面板上。
   *
   * 新建工具会把主内容区切到会话页（`startNewSession` 里的 `openView`），
   * 面板随即卸载；状态若留在组件里，AI 写完后既没人校验也没有回灌，用户
   * 回到面板只看到空卡片。放在 `apply()` 这一刻创建，生命周期跟插件走。
   */
  const workshop = createWorkshop({
    tools,
    project,
    host,
    owner: () => accountToolLibraryOwner(account.state.getState()),
    settings: rootSettings,
  });
  const presentation = createToolPresentation({
    host,
    panels: workbench.panels,
    tools,
    workshop,
    showProject(path) {
      const navigation = workbench.navigation.getState();
      navigation.closeOverlay();
      if (pathKey(navigation.contextPath ?? "") !== path) {
        project.projects.selectWorkspace(path);
        navigation.openView(projectOverviewPageId, path);
      }
    },
  });
  ctx.provide("toolPresentation", presentation.service);
  ctx.effect(() => presentation.watch(), "tools:presentation");
  ctx.effect(
    () => () => {
      workshop.dispose();
      settingsScope.dispose();
    },
    "tools:workshop",
  );

  /** 登录或退出时刷新工具入口，静默切换 W3 身份不影响本机工具库。 */
  ctx.effect(
    () =>
      account.state.subscribe((next, previous) => {
        if (accountToolLibraryOwner(next) === accountToolLibraryOwner(previous))
          return;
        if (previous.currentUser) presentation.resetTabs();
        workshop.dismiss();
        void workshop.refreshProjects();
      }),
    "tools:account",
  );

  /**
   * 常驻挂载（keepMounted）+ hidden 切换可见性。
   *
   * 面板内部的页签状态（「已安装」/「开发工具」）存在组件 useState 里：
   * 以前失活即卸载——切到别的 session、开一个预览标签再回来，页签都会
   * 悄悄重置回「已安装」，用户正在看的开发列表直接消失。和工作流面板
   * 同一策略：留在 DOM 里只切 hidden，状态就不会丢。
   */
  function ToolsView({ visible, project: panelProject }: PanelViewProps) {
    const library = useStore(account.state, accountToolLibraryOwner);
    return (
      <ToolsPanelSurface visible={visible}>
        <ToolsPanel
          key={library ?? "anonymous"}
          service={tools}
          host={host}
          project={project}
          workshop={workshop}
          visible={visible}
          onPreviewProject={(dir, name) => {
            // 预览开成右栏的另一个标签：会话留在中间，工具在右边，来回切都不用
            // 离开当前项目。
            workbench.panels.getState().openTab(panelProject, {
              id: previewTabId(dir),
              kind: previewKind,
              data: { dir, ...(name ? { name } : {}) },
            });
          }}
          onOpenInstalled={(toolId, target) =>
            presentation.service.openTool(
              target === "tab"
                ? { toolId, target, project: panelProject }
                : { toolId, target },
            )
          }
        />
      </ToolsPanelSurface>
    );
  }

  ctx.effect(
    () =>
      workbench.register("panels", {
        id: "tools",
        keepMounted: true,
        launcher: {
          label: "工具",
          description: "打开和管理个人工具",
          searchHint: "tools plugins",
          Icon: ToolboxIcon,
          order: 30,
          prepareGlobalOpen: () =>
            prepareProjectLauncher(ctx.project, workbench, host, false),
        },
        View: ToolsView,
      }),
    "tools:panel",
  );

  function RuntimeView({ project: panelProject, tab }: PanelViewProps) {
    const entries = useStore(tools.state);
    const tool = entries.find(
      (entry) => entry.package.id === tab?.data?.toolId,
    )?.package;
    if (!tool)
      return <p className="p-4 text-sm text-ink-subtle">这个工具已卸载。</p>;
    if (!presentation.supportsTabs) {
      return (
        <p className="p-4 text-sm text-ink-subtle">
          当前环境请从工具中心在独立窗口打开。
        </p>
      );
    }
    return (
      <ToolRuntimePanel
        tool={tool}
        project={panelProject}
        presentation={presentation}
        openRequest={
          typeof tab?.data?.openRequest === "number"
            ? tab.data.openRequest
            : undefined
        }
      />
    );
  }

  ctx.effect(
    () =>
      workbench.register("panels", {
        id: runtimeTabKind,
        present(tab) {
          const name = tab.data?.name;
          return {
            title: typeof name === "string" ? name : "工具",
            typeLabel: "已安装的工具",
            searchHint: "tool 工具",
            icon: <ToolboxIcon className="ui-icon-14 shrink-0" />,
          };
        },
        View: RuntimeView,
      }),
    "tools:runtime-panel",
  );

  /**
   * 工具预览标签：可以和工具列表、文件、终端并排存在。
   *
   * `data.dir` 会跟着布局一起落盘，所以重启后标签还在，内容重新从磁盘读
   * ——项目可能已经被改过了，读快照反而会骗人。
   */
  ctx.effect(
    () =>
      workbench.register("panels", {
        id: previewKind,
        present(tab) {
          const name =
            typeof tab.data?.name === "string" ? tab.data.name : undefined;
          const dir = typeof tab.data?.dir === "string" ? tab.data.dir : tab.id;
          return {
            title:
              name ?? dir.split(/[\\/]/).filter(Boolean).pop() ?? "工具预览",
            typeLabel: "工具预览",
            searchHint: "tool preview 预览",
            icon: <WrenchIcon className="ui-icon-14 shrink-0" />,
          };
        },
        key: ({ tab }) =>
          typeof tab?.data?.dir === "string" ? tab.data.dir : (tab?.id ?? ""),
        View: ({ tab }) => {
          const dir =
            typeof tab?.data?.dir === "string" ? tab.data.dir : undefined;
          return dir ? (
            <ToolPreviewTab
              dir={dir}
              host={host}
              project={project}
              tools={tools}
            />
          ) : (
            <p className="build-hint p-3">
              这个预览标签缺少项目路径，关掉重新打开。
            </p>
          );
        },
      }),
    "tools:preview",
  );
}
