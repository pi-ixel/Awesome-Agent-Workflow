import {useNavigationOnce} from "../../../shared/state/navigationOnce.ts";
import type { Context } from "cordis";
import type { ComponentType } from "react";
import { SessionInventory } from "../../../shared/ui/SessionInventory.tsx";
import { SkillLibrary } from "./SkillLibrary.tsx";
import { createStore, useStore } from "zustand";
import { PlugIcon, PuzzleIcon, SkillIcon } from "../../../shared/ui/icons.tsx";
import activePluginManagementIcon from "../../../shared/assets/activity-rail/plugin-management.webp";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  CapabilityPage,
  type CapabilityPageTabs,
  type CapabilityView,
} from "../../../shared/ui/CapabilityPage.tsx";
import type {
  MarketplaceKind,
  MarketplaceMcpConfiguration,
} from "../../../contracts/marketplace/types.ts";
import { knownWorkspacePaths } from "../../project/service.ts";
import type { SkillsSettingsView } from "../types.ts";
import type { McpService } from "../../mcp/service.ts";
import type { MarketplaceService } from "../../marketplace/service.ts";
import SkillsInstallerSection from "./SkillsInstallerSection.tsx";
import { SkillsSourceSettings } from "./SkillsSourceSettings.tsx";

export const name = "skills-workbench";
export const inject = ["skills", "workbench"];

interface MarketNavigation {
  readonly view: CapabilityView;
  readonly keyword: string;
  readonly page: number;
  readonly localRevision: number;
  readonly selection?: { name: string; revision: number };
  readonly mcpConfiguration?: MarketplaceMcpConfiguration;
}

const initialMarket: MarketNavigation = {
  view: "local",
  keyword: "",
  page: 1,
  localRevision: 0,
};

export function apply(ctx: Context): void {
  const { skills, workbench } = ctx;
  ctx.effect(() =>
    workbench.register("settingsReset", {
      id: "skills",
      label: "Skills 源目录",
      reset: () => skills.setSourceDirectory(""),
    }),
  );
  const view: SkillsSettingsView = {
    Source: () => (
      <SkillsSourceSettings
        source={skills.source}
        onChange={(directory) => skills.setSourceDirectory(directory)}
      />
    ),
    Installer: ({ active }) => (
      <SkillsInstallerSection skills={skills} active={active} />
    ),
  };
  ctx.provide("skillsUi", view);
  ctx.inject(["project", "agents", "host"], (ctx) => {
    const { project, agents, host } = ctx;
    const navigation = createStore<{
      page: "skills" | "mcp" | "optimization";
      McpPage: McpService["View"] | null;
      OptimizationPage: ComponentType | null;
      MarketPage: MarketplaceService["Page"];
      markets: Record<MarketplaceKind, MarketNavigation>;
    }>(() => ({
      page: "skills",
      McpPage: null,
      OptimizationPage: null,
      MarketPage: null,
      markets: { skill: initialMarket, mcp: initialMarket },
    }));
    function updateMarket(
      kind: MarketplaceKind,
      update: (before: MarketNavigation) => Partial<MarketNavigation>,
    ) {
      navigation.setState(({ markets }) => ({
        markets: {
          ...markets,
          [kind]: { ...markets[kind], ...update(markets[kind]) },
        },
      }));
    }
    ctx.inject(["marketplace"], (ctx) => {
      ctx.effect(() => {
        navigation.setState({ MarketPage: ctx.marketplace.Page });
        return () => navigation.setState({ MarketPage: null });
      }, "skills:marketplace-page");
    });
    ctx.inject(["optimization"], (ctx) => {
      const { optimization } = ctx;
      ctx.effect(() => {
        navigation.setState({ OptimizationPage: optimization.View });
        const dispose = optimization.onNavigate(() => {
          navigation.setState({ page: "optimization" });
          workbench.navigation.getState().openSidebar("plugin-management");
        });
        return () => {
          dispose();
          navigation.setState(({ page }) => ({
            page: page === "optimization" ? "skills" : page,
            OptimizationPage: null,
          }));
        };
      }, "skills:optimization-page");
    });
    ctx.inject(["mcp"], (ctx) => {
      const { mcp } = ctx;
      ctx.effect(() => {
        navigation.setState({ McpPage: mcp.View });
        return () =>
          navigation.setState(({ page }) => ({
            page: page === "mcp" ? "skills" : page,
            McpPage: null,
          }));
      }, "skills:mcp-page");
    });
    function Sidebar() {
      const { page, McpPage, OptimizationPage } = useStore(navigation);
      return (
        <nav aria-label="插件管理" className="space-y-1 p-3">
          {(
            [
              { label: "技能", Icon: SkillIcon, id: "skills" },
              { label: "MCP", Icon: PlugIcon, id: "mcp" },
              { label: "能力优化", Icon: PuzzleIcon, id: "optimization" },
            ] as const
          )
            .filter(
              ({ id }) =>
                (id !== "mcp" || McpPage) &&
                (id !== "optimization" || OptimizationPage),
            )
            .map(({ label, Icon, id }) => (
              <NavigationRow
                key={label}
                aria-current={page === id ? "page" : undefined}
                onClick={() => navigation.setState({ page: id })}
                className={
                  page === id
                    ? "font-semibold text-ink"
                    : "text-ink-mute hover:text-ink"
                }
              >
                <Icon className="ui-icon-16" />
                {label}
              </NavigationRow>
            ))}
        </nav>
      );
    }
    const knownProjects = () =>
      knownWorkspacePaths(project.projects.workspace.getState());
    ctx.effect(() =>
      workbench.register("sidebar", {
        id: "plugin-management",
        label: "插件管理",
        order: 30,
        Icon: PuzzleIcon,
        activeIconSrc: activePluginManagementIcon,
        View: Sidebar,
        WorkArea: function SkillsWorkArea() {
          const { page, McpPage, OptimizationPage, MarketPage, markets } =
            useStore(navigation);
          const configuration = useStore(agents.configuration);
          const sessionId = useStore(
            project.conversation.foreground.session,
            (state) => (state.isBound ? state.activeSessionId : null),
          );
          const workspacePath = useStore(
            project.projects.workspace,
            (state) => state.activePath,
          );
          const owner = useStore(
            project.conversation.foreground.session,
            (state) => state.agentKey,
          );
          const adapter = agents.resolve(configuration.activeAgentId);
          const destination=page==="mcp"?markets.mcp:markets.skill
          const selected=useNavigationOnce(page!=="optimization"&&configuration.activeAgentId==="codeagent"?destination.selection:undefined)
          if (page === "optimization" && OptimizationPage)
            return <OptimizationPage />;
          const kind = page === "mcp" ? "mcp" : "skill";
          const market = markets[kind];
          const marketplace: CapabilityPageTabs | undefined = MarketPage
            ? {
                value: market.view,
                localRevision: market.localRevision,
                onChange: (view) => updateMarket(kind, () => ({ view })),
                content: (
                  <MarketPage
                    key={kind}
                    kind={kind}
                    initialKeyword={market.keyword}
                    initialPage={market.page}
                    onSearch={(keyword) =>
                      updateMarket(kind, () => ({ keyword, page: 1 }))
                    }
                    onPageChange={(page) =>
                      updateMarket(kind, () => ({ page }))
                    }
                    onInstalled={() =>
                      updateMarket(kind, ({ localRevision }) => ({
                        localRevision: localRevision + 1,
                      }))
                    }
                    onViewLocal={(name) =>
                      updateMarket(kind, ({ selection }) => ({
                        view: "local",
                        ...(name && {
                          selection: {
                            name,
                            revision: (selection?.revision ?? 0) + 1,
                          },
                        }),
                      }))
                    }
                    onConfigureMcp={
                      kind === "mcp"
                        ? (mcpConfiguration) =>
                            updateMarket("mcp", () => ({
                              view: "local",
                              mcpConfiguration,
                            }))
                        : undefined
                    }
                  />
                ),
              }
            : undefined;
          const filter =
            configuration.activeAgentId === "codeagent"
              ? market.selection
              : undefined;
          if (page === "mcp" && McpPage)
            return (
              <McpPage
                key={filter?.revision}
                marketplace={marketplace}
                marketplaceSelection={selected?.name}
                marketplaceSetup={
                  market.mcpConfiguration &&
                  configuration.activeAgentId === "codeagent"
                    ? {
                        draft: market.mcpConfiguration,
                        onClose: () =>
                          updateMarket("mcp", () => ({
                            mcpConfiguration: undefined,
                          })),
                      }
                    : undefined
                }
              />
            );
          if (!adapter?.skillLibrary) {
            return (
              <CapabilityPage
                title="技能"
                sectionLabel="技能管理"
                localLabel="本地技能"
                marketplace={marketplace}
              >
                <p className="p-6 text-ui-base text-ink-mute">
                  {adapter?.displayName ?? configuration.activeAgentId}{" "}
                  暂未提供技能管理。
                </p>
              </CapabilityPage>
            );
          }
          return (
            <SkillLibrary
              library={host.skills.library}
              sessionCatalog={
                sessionId &&
                project.sessions.readSessionCatalog && (
                  <SessionInventory
                    key={JSON.stringify([workspacePath, owner, sessionId])}
                    kind="skills"
                    sessionId={sessionId}
                    read={project.sessions.readSessionCatalog}
                  />
                )
              }
              marketplace={marketplace}
              marketplaceSelection={selected?.name}
              key={`${configuration.activeAgentId}:${filter?.revision ?? 0}`}
              provider={adapter.skillLibrary}
              knownProjects={knownProjects}
              optimize={(skill, query) =>
                ctx.optimization?.shortcut(skill, query)
              }
              packages={adapter.skillPackages?.(
                host.commands,
                agents.buildLaunch(
                  adapter,
                  project.projects.workspace.getState().toolPaths,
                  null,
                ).command[0] ?? adapter.id,
              )}
              storage={host.storage}
              pick={host.dialogs.pickDirectory}
              reveal={(p, action) => host.files.openInFileManager(p, action)}
            />
          );
        },
      }),
    );
  });
}
