/** Supervisor 的设置：先看什么时候问你、它会做什么，再是你的要求和用得少的几项。 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import {
  SettingCard,
  SettingRow,
} from "../../../shared/ui/SettingsPageParts.tsx";
import {
  ActionButton,
  Listbox,
  ToggleSwitch,
} from "../../../shared/ui/controls.tsx";
import { settingsTextareaClass } from "../../../shared/ui/inputStyles.ts";
import type { SupervisorSettings } from "../settings/settings.ts";
import { detectAgents, knownAgents } from "../threads/agents.ts";
import { Abilities } from "./Abilities.tsx";
import { Boundaries, RecentChoices } from "./Boundaries.tsx";
import { QuickActionsManager } from "./QuickActionsManager.tsx";
import { useRun, useSupervisor } from "./supervisorHooks.ts";

export function SettingsView() {
  const { view, settings, chat } = useSupervisor();
  const run = useRun();
  const state = useStore(settings.store);
  const error = useStore(view, (current) => current.error);
  const quickActions = useStore(chat.store, (current) => current.quickActions);
  const change = (patch: Partial<SupervisorSettings>) =>
    void run(settings.change(patch));
  const toggle = (key: "notifyNeeds" | "notifyDone", label: string) => (
    <SettingRow label={label}>
      <ToggleSwitch
        label={label}
        checked={state[key]}
        onChange={(checked) => change({ [key]: checked })}
      />
    </SettingRow>
  );
  return (
    <section
      aria-label="Supervisor 设置"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <PageHeader className="shrink-0 px-6 pt-5 pb-4" title="设置" />
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mx-6 mb-3"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10">
        <div className="@container/settings flex max-w-3xl flex-col gap-8">
          <Boundaries />
          <RecentChoices />
          <Abilities />
          <RulesCard state={state} change={change} />
          <SettingCard label="其他">
            <AgentRow state={state} change={change} />
            {toggle("notifyNeeds", "等你处理时发系统通知")}
            {toggle("notifyDone", "事项做完时发系统通知")}
            <SettingRow
              label="运行记录保留"
              desc="只清理每次运行的经过，事项和账本一直保留"
            >
              <Listbox
                label="运行记录保留多久"
                value={String(state.keepDays)}
                onChange={(days) => change({ keepDays: Number(days) })}
                options={[
                  { value: "30", label: "30 天" },
                  { value: "90", label: "90 天" },
                  { value: "365", label: "一年" },
                  { value: "0", label: "一直保留" },
                ]}
              />
            </SettingRow>
            <Disclosure
              layout="row"
              className="border-t border-line px-3"
              summary={
                <span className="text-ui-base text-ink">
                  快捷指令
                  <span className="ml-1.5 text-ui-sm text-ink-mute tabular-nums">
                    {quickActions.length}
                  </span>
                </span>
              }
            >
              <QuickActionsManager
                actions={quickActions}
                onSave={chat.saveQuickAction}
                onRemove={chat.removeQuickAction}
                onReset={chat.resetQuickActions}
              />
            </Disclosure>
          </SettingCard>
        </div>
      </div>
    </section>
  );
}

interface CardProps {
  readonly state: SupervisorSettings;
  readonly change: (patch: Partial<SupervisorSettings>) => void;
}

function AgentRow({ state, change }: CardProps) {
  const { agents, project, home } = useSupervisor();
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
  return (
    <SettingRow
      label="Supervisor 用的 Agent"
      desc="换了之后对话会接着聊，前面的还能看"
    >
      <Listbox
        label="Supervisor 用的 Agent"
        value={agentId}
        onChange={(next) => change({ agentId: next, model: "" })}
        options={
          options.some(({ value }) => value === agentId) || !current
            ? options
            : [...options, { value: agentId, label: current.displayName }]
        }
      />
      <Listbox
        label="模型"
        value={state.model}
        onChange={(model) => change({ model })}
        options={[
          { value: "", label: "默认模型" },
          ...models,
          ...(state.model && !models.some(({ value }) => value === state.model)
            ? [{ value: state.model, label: state.model }]
            : []),
        ]}
      />
    </SettingRow>
  );
}

/** 用户自己写的要求。 */
function RulesCard({ state, change }: CardProps) {
  const [draft, setDraft] = useState(state.rules);
  const isChanged = draft.trim() !== state.rules.trim();
  return (
    <div aria-label="做事准则" className="flex min-w-0 flex-col gap-3">
      <h3 className="text-ui-base font-semibold text-ink">做事准则</h3>
      <textarea
        aria-label="你的准则"
        value={draft}
        placeholder="对做法的要求，和上面的做法不一致时按你的来。例如：测试都跑全量；改了接口要写进文档"
        onChange={(event) => setDraft(event.target.value)}
        className={`${settingsTextareaClass} field-sizing-content max-h-96 min-h-24`}
      />
      {isChanged && (
        <div className="flex justify-end gap-2">
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => setDraft(state.rules)}
          >
            取消
          </ActionButton>
          <ActionButton
            tone="primary"
            size="compact"
            onClick={() => change({ rules: draft.trim() })}
          >
            保存
          </ActionButton>
        </div>
      )}
    </div>
  );
}
