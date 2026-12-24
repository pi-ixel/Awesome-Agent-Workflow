/** Supervisor 的设置，都在这一页：用谁、怎么做事、放手到什么程度、什么不让看、怎么提醒。 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import {
  IntegerSettingInput,
  SettingCard,
  SettingRow,
} from "../../../shared/ui/SettingsPageParts.tsx";
import {
  ActionButton,
  Badge,
  Listbox,
  ToggleSwitch,
} from "../../../shared/ui/controls.tsx";
import { settingsTextareaClass } from "../../../shared/ui/inputStyles.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { sections } from "../agent/content.ts";
import type { SupervisorSettings } from "../settings/settings.ts";
import { detectAgents, knownAgents } from "../threads/agents.ts";
import { LedgerRules } from "./LedgerView.tsx";
import { ProjectTag } from "./parts.tsx";
import { QuickActionsManager } from "./QuickActionsManager.tsx";
import { useProjects, useRun, useSupervisor } from "./supervisorHooks.ts";

export function SettingsView() {
  const { view, settings, waker, chat } = useSupervisor();
  const run = useRun();
  const state = useStore(settings.store);
  const error = useStore(view, (current) => current.error);
  const quickActions = useStore(chat.store, (current) => current.quickActions);
  const change = (patch: Partial<SupervisorSettings>) =>
    void run(settings.change(patch));
  const toggle = (
    key: "isAuto" | "notifyNeeds" | "notifyDone",
    label: string,
    desc?: string,
  ) => (
    <SettingRow label={label} {...(desc ? { desc } : {})}>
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
          <AgentCard state={state} change={change} />
          <SettingCard label="自动推进">
            {toggle(
              "isAuto",
              "会话停下时自己接着推进",
              "核对结果、让会话补上缺的，需要你时再叫你。关掉后每次都先叫你",
            )}
            {state.isAuto && (
              <SettingRow
                label="每天最多"
                desc={`用完后改为直接叫你。今天已经 ${waker.usedToday()} 次`}
              >
                <IntegerSettingInput
                  key={state.dailyLimit}
                  label="每天最多自己看几次"
                  value={state.dailyLimit}
                  min={1}
                  max={500}
                  round={Math.round}
                  emptyValue={60}
                  blurOnEnter
                  onChange={(dailyLimit) => change({ dailyLimit })}
                />
              </SettingRow>
            )}
          </SettingCard>
          <div aria-label="放手程度" className="min-w-0">
            <h3 className="mb-2 text-ui-base font-semibold text-ink">
              放手程度
            </h3>
            <LedgerRules />
          </div>
          <RulesCard state={state} change={change} />
          <ScopeCard state={state} change={change} />
          <SettingCard label="提醒">
            {toggle("notifyNeeds", "等你处理时发系统通知")}
            {toggle("notifyDone", "事项做完时发系统通知")}
          </SettingCard>
          <SettingCard label="记录">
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
          </SettingCard>
          <div aria-label="快捷指令" className="min-w-0">
            <h3 className="mb-2 text-ui-base font-semibold text-ink">
              快捷指令
            </h3>
            <QuickActionsManager
              actions={quickActions}
              onSave={chat.saveQuickAction}
              onRemove={chat.removeQuickAction}
              onReset={chat.resetQuickActions}
            />
          </div>
        </div>
      </div>
    </section>
  );
}

interface CardProps {
  readonly state: SupervisorSettings;
  readonly change: (patch: Partial<SupervisorSettings>) => void;
}

function AgentCard({ state, change }: CardProps) {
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
    <SettingCard label="Agent">
      <SettingRow
        label="Supervisor 用的 Agent"
        desc="换了之后对话会接着聊，前面的还能看。执行会话用应用里选中的 Agent"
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
      </SettingRow>
      <SettingRow label="模型">
        <Listbox
          label="模型"
          value={state.model}
          onChange={(model) => change({ model })}
          options={[
            { value: "", label: "Agent 的默认模型" },
            ...models,
            ...(state.model &&
            !models.some(({ value }) => value === state.model)
              ? [{ value: state.model, label: state.model }]
              : []),
          ]}
        />
      </SettingRow>
    </SettingCard>
  );
}

/** 用户自己的准则，和能看、能停用的预制内容。 */
function RulesCard({ state, change }: CardProps) {
  const [draft, setDraft] = useState(state.rules);
  const isChanged = draft.trim() !== state.rules.trim();
  return (
    <div aria-label="做事准则" className="flex min-w-0 flex-col gap-3">
      <h3 className="text-ui-base font-semibold text-ink">做事准则</h3>
      <textarea
        aria-label="你的准则"
        value={draft}
        placeholder="写你自己的要求，和默认做法不一致时按你的来。例如：改接口前先问我；测试都要跑全量"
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
      <ul
        aria-label="默认做法"
        className="divide-y divide-line rounded-popover border border-line bg-surface"
      >
        {sections.map((section) => {
          const isUsed =
            section.isFixed || !state.disabled.includes(section.id);
          return (
            <li key={section.id} className="flex items-start gap-3 px-3.5 py-2">
              <Disclosure
                className="min-w-0 flex-1"
                summary={
                  <span
                    className={`text-ui-caption ${isUsed ? "text-ink" : "text-ink-mute line-through"}`}
                  >
                    {section.title}
                  </span>
                }
              >
                <div className="py-1 text-ui-caption">
                  <MarkdownView text={section.text} />
                </div>
              </Disclosure>
              {section.isFixed ? (
                <Badge compact title="诚实和不越权，不能停用">
                  底线
                </Badge>
              ) : (
                <ToggleSwitch
                  label={`使用「${section.title}」`}
                  checked={isUsed}
                  onChange={(checked) =>
                    change({
                      disabled: checked
                        ? state.disabled.filter((id) => id !== section.id)
                        : [...state.disabled, section.id],
                    })
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 哪些项目不让它看：关掉后找不到、读不到，也不会派活过去。 */
function ScopeCard({ state, change }: CardProps) {
  const projects = useProjects();
  const paths = [
    ...projects.options().map(({ value }) => value),
    ...state.excluded.filter(
      (path) =>
        !projects
          .options()
          .some(({ value }) => pathKey(value) === pathKey(path)),
    ),
  ];
  return (
    <div aria-label="范围" className="min-w-0">
      <h3 className="mb-1 text-ui-base font-semibold text-ink">范围</h3>
      <p className="mb-2 text-ui-caption text-ink-mute">
        关掉的项目，它看不到里面的会话，也不会派活过去
      </p>
      <ul className="divide-y divide-line rounded-popover border border-line bg-surface">
        {paths.map((path) => {
          const isExcluded = state.excluded.some(
            (excluded) => pathKey(excluded) === pathKey(path),
          );
          return (
            <li
              key={path}
              className="flex min-h-10 items-center justify-between gap-3 px-3.5 py-1.5"
            >
              <ProjectTag path={path} />
              <ToggleSwitch
                label={`让它看 ${projects.name(path)}`}
                checked={!isExcluded}
                onChange={(checked) =>
                  change({
                    excluded: checked
                      ? state.excluded.filter(
                          (excluded) => pathKey(excluded) !== pathKey(path),
                        )
                      : [...state.excluded, path],
                  })
                }
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
