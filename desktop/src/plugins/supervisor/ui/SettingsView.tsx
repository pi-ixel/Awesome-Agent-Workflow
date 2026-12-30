/** 设置：五页各答一个问题——负责什么、凭什么做、守什么、哪些由用户定、什么时候做；Supervisor 多两页，管手下的 Bot 和全局的几项。 */
import { useMemo, type ComponentType } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { inSettings } from "../bots/config.ts";
import { mainBot, type Bot } from "../bots/model.ts";
import { BotHeader } from "./bots/BotHeader.tsx";
import { AbilitySettings } from "./settings/AbilitySettings.tsx";
import { AskSettings } from "./settings/AskSettings.tsx";
import { AutoSettings } from "./settings/AutoSettings.tsx";
import type { SectionProps } from "./settings/blocks.tsx";
import { GeneralSettings } from "./settings/GeneralSettings.tsx";
import { PositionSettings } from "./settings/PositionSettings.tsx";
import { RuleSettings } from "./settings/RuleSettings.tsx";
import { TeamSettings } from "./settings/TeamSettings.tsx";
import { useBot, useRun, useSupervisor } from "./supervisorHooks.ts";
import type { SettingsTab } from "./view.ts";

interface Tab {
  readonly value: SettingsTab;
  readonly label: string;
  readonly View: ComponentType<SectionProps>;
}
const ownTabs: readonly Tab[] = [
  { value: "position", label: "定位", View: PositionSettings },
  { value: "ability", label: "能力", View: AbilitySettings },
  { value: "rules", label: "规则", View: RuleSettings },
  { value: "asks", label: "权限", View: AskSettings },
  { value: "auto", label: "自动化", View: AutoSettings },
];
const mainTabs: readonly Tab[] = [
  ...ownTabs,
  { value: "team", label: "Bot", View: TeamSettings },
  { value: "general", label: "通用", View: GeneralSettings },
];

export function SettingsView() {
  const { view, openThread } = useSupervisor();
  const botId = useStore(view, (state) => state.botId);
  const bot = useBot(botId);
  const isMain = bot.id === mainBot;
  return (
    <section
      aria-label={`${bot.name} 设置`}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-base"
    >
      {isMain ? (
        <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line px-5 text-ui-base">
          <TextLink
            className="text-ink-mute hover:text-ink"
            onClick={() => openThread(mainBot)}
          >
            {bot.name}
          </TextLink>
          <span className="text-ink-ghost">/</span>
          <h2 className="font-semibold text-ink">设置</h2>
        </header>
      ) : (
        <BotHeader bot={bot} tab="settings" />
      )}
      <Pages bot={bot} tabs={isMain ? mainTabs : ownTabs} />
    </section>
  );
}

function Pages({
  bot,
  tabs,
}: {
  readonly bot: Bot;
  readonly tabs: readonly Tab[];
}) {
  const { view, config } = useSupervisor();
  const run = useRun();
  const error = useStore(view, (state) => state.error);
  const tab = useStore(view, (state) => state.settingsTab);
  const current = tabs.find(({ value }) => value === tab) ?? tabs[0]!;
  const options = useMemo(
    () => tabs.map(({ value, label }) => ({ value, label })),
    [tabs],
  );
  return (
    <>
      <div className="shrink-0 overflow-x-auto border-b border-line px-6">
        <div className="mx-auto max-w-2xl">
          <SegmentedControl
            tabs
            groupLabel="设置分类"
            appearance="sliding-underline"
            value={current.value}
            onChange={(settingsTab) =>
              view.setState({ settingsTab, error: "" })
            }
            options={options}
          />
        </div>
      </div>
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mx-6 mt-3 shrink-0"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      <div
        // 换一页从头看起。
        key={`${bot.id} ${current.value}`}
        className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-12"
      >
        <div className="mx-auto max-w-2xl">
          <current.View
            bot={bot}
            onEdit={(edit) =>
              run(config.edit(bot.id, edit, { basis: inSettings }))
            }
          />
        </div>
      </div>
    </>
  );
}
