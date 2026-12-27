/** Supervisor 的设置：上面是它用哪个 Agent，下面四块，一次只看一块，每一条都能加、能改、能去掉。 */
import { useEffect, useState, type ComponentType } from "react";
import { useStore } from "zustand";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { BrandIcon } from "../../../shared/ui/BrandIcon.tsx";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import type { IconProps } from "../../../shared/ui/UiIcon.tsx";
import { Listbox } from "../../../shared/ui/controls.tsx";
import {
  ClockIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  TaskListIcon,
  TerminalIcon,
} from "../../../shared/ui/icons.tsx";
import { detectAgents, knownAgents } from "../threads/agents.ts";
import { SupervisorPortrait } from "./fox/SupervisorPortrait.tsx";
import { AskSettings } from "./settings/AskSettings.tsx";
import { GeneralSettings } from "./settings/GeneralSettings.tsx";
import { RuleSettings } from "./settings/RuleSettings.tsx";
import { ScheduleSettings } from "./settings/ScheduleSettings.tsx";
import { useRun, useSupervisor } from "./supervisorHooks.ts";
import type { SettingsTab } from "./view.ts";

const tabs: readonly {
  readonly id: SettingsTab;
  readonly label: string;
  readonly Icon: ComponentType<IconProps>;
  readonly View: ComponentType;
}[] = [
  { id: "asks", label: "权限", Icon: ShieldCheckIcon, View: AskSettings },
  { id: "rules", label: "规则", Icon: TaskListIcon, View: RuleSettings },
  {
    id: "schedules",
    label: "定时任务",
    Icon: ClockIcon,
    View: ScheduleSettings,
  },
  {
    id: "general",
    label: "通用",
    Icon: SlidersHorizontalIcon,
    View: GeneralSettings,
  },
];

export function SettingsView() {
  const { view } = useSupervisor();
  const error = useStore(view, (state) => state.error);
  const settingsTab = useStore(view, (state) => state.settingsTab);
  const current = tabs.find(({ id }) => id === settingsTab) ?? tabs[0]!;
  return (
    <section
      aria-label="Supervisor 设置"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-base"
    >
      <header className="flex min-h-11 shrink-0 items-center border-b border-line px-5">
        <h2 className="text-ui-base font-semibold text-ink">设置</h2>
      </header>
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mx-6 mt-3"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-8 pb-12">
        <div className="mx-auto flex max-w-2xl flex-col">
          <Who />
          <nav
            aria-label="设置分类"
            className="mt-7 mb-6 grid grid-cols-4 gap-2.5"
          >
            {tabs.map(({ id, label, Icon }) => {
              const isCurrent = id === current.id;
              return (
                <NavigationRow
                  key={id}
                  layout="compound"
                  aria-current={isCurrent ? "true" : undefined}
                  className={`flex-col items-center gap-2 rounded-popover! border px-2 pt-4 pb-3 text-ui-base ${isCurrent ? "border-line-strong bg-surface text-ink" : "border-line text-ink-mute hover:border-line-strong hover:text-ink"}`}
                  onClick={() => view.setState({ settingsTab: id, error: "" })}
                >
                  <span
                    className={`grid size-9 place-items-center rounded-control transition-colors ${isCurrent ? "bg-skill-reference-lilac/15 text-skill-reference-lilac" : "bg-raised"}`}
                  >
                    <Icon className="ui-icon-18" />
                  </span>
                  <span className="max-w-full truncate">{label}</span>
                </NavigationRow>
              );
            })}
          </nav>
          <current.View />
        </div>
      </div>
    </section>
  );
}

/** 它是谁：用哪个 Agent、哪个模型。换了之后对话接着聊，前面的还能看。 */
function Who() {
  const { agents, project, home, settings } = useSupervisor();
  const run = useRun();
  const state = useStore(settings.store);
  const configuration = useRegisteredSnapshot(
    agents.configuration,
    (current) => current,
  );
  const active = configuration?.activeAgentId || agents.selectedId;
  const agentId = state.agentId || active;
  const [models, setModels] = useState<
    readonly { readonly value: string; readonly label: string }[]
  >([]);
  const workspacePath = home();
  useEffect(() => detectAgents(agents), [agents]);
  useEffect(() => {
    let isCurrent = true;
    if (workspacePath)
      void project.sessions
        .backgroundPromptOptions(workspacePath, agentId)
        .then((options) => {
          if (isCurrent) setModels(options.models);
        })
        .catch(() => {});
    return () => {
      isCurrent = false;
    };
  }, [project, workspacePath, agentId]);
  const options = knownAgents(agents)
    .filter(
      ({ id, isInstalled }) => isInstalled || id === agentId || id === active,
    )
    .map(({ id, name }) => ({ value: id, label: name }));
  const current = agents.resolve(agentId);
  const all =
    options.some(({ value }) => value === agentId) || !current
      ? options
      : [...options, { value: agentId, label: current.displayName }];
  const name = all.find(({ value }) => value === agentId)?.label ?? agentId;
  return (
    <div className="flex flex-col items-center gap-3">
      <SupervisorPortrait pose="ready" size="settings" />
      <div className="flex max-w-full flex-wrap justify-center gap-1.5">
        <Listbox
          label="Agent"
          value={agentId}
          triggerLabel={
            <span className="flex min-w-0 items-center gap-2">
              {current?.icon ? (
                <BrandIcon {...current.icon} />
              ) : (
                <TerminalIcon className="ui-icon-16 shrink-0 text-ink-mute" />
              )}
              <span className="truncate">{name}</span>
            </span>
          }
          className="min-h-8 py-1 text-ui-base"
          onChange={(next) =>
            void run(settings.change({ agentId: next, model: "" }))
          }
          options={all}
        />
        <Listbox
          label="模型"
          value={state.model}
          className="min-h-8 py-1 text-ui-base"
          onChange={(model) => void run(settings.change({ model }))}
          options={[
            { value: "", label: "默认模型" },
            ...models,
            ...(state.model &&
            !models.some(({ value }) => value === state.model)
              ? [{ value: state.model, label: state.model }]
              : []),
          ]}
        />
      </div>
    </div>
  );
}
