/** 它会做的：每一项写明现在是怎么运作的，相关的设置和做法都收在那一项里。 */
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { IntegerSettingInput } from "../../../shared/ui/SettingsPageParts.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { Badge, ToggleSwitch } from "../../../shared/ui/controls.tsx";
import { sections } from "../agent/content.ts";
import type { SupervisorSettings } from "../settings/settings.ts";
import {
  timeText,
  useProjects,
  useRun,
  useSchedules,
  useSupervisor,
} from "./supervisorHooks.ts";

const Field = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) => (
  <div className="flex min-h-9 items-center justify-between gap-3 text-ui-caption text-ink">
    <span className="min-w-0">{label}</span>
    {children}
  </div>
);

export function Abilities() {
  const { settings, waker, agents, view, scheduledTasks } = useSupervisor();
  const state = useStore(settings.store);
  const run = useRun();
  const projects = useProjects();
  const { tasks } = useSchedules();
  const selected = useRegisteredSnapshot(
    agents.configuration,
    (current) => current,
  );
  const change = (patch: Partial<SupervisorSettings>) =>
    void run(settings.change(patch));

  const readable = projects
    .options()
    .filter(
      ({ value }) =>
        !state.excluded.some((path) => pathKey(path) === pathKey(value)),
    ).length;
  const agent = agents.resolve(selected?.activeAgentId || agents.selectedId);
  const [next] = tasks
    .filter(({ enabled, deleted }) => enabled && !deleted)
    .flatMap((task) => {
      const at = scheduledTasks.nextAt(task);
      return at === null ? [] : [{ at, name: task.name }];
    })
    .sort((a, b) => a.at - b.at);
  const states: Readonly<Record<string, string>> = {
    discuss: `找相关的会话，对过代码现状再谈；能看 ${readable} 个项目`,
    delegate: `安排会话去做${agent ? `，用 ${agent.displayName}` : ""}`,
    advance: state.isAuto
      ? `会话停下就去看，今天看了 ${waker.usedToday()} 次`
      : "会话停下后先叫你，你说了才看",
    report: "日报、周报，或一段时间里做了什么",
    board: "查、记、整理看板待办",
    schedule: next
      ? `下一个是 ${timeText(next.at)} 的「${next.name}」`
      : "到点自动做一件事",
    persona: "诚实、不越权，话说得短",
    "hands-on": "自己改东西之前，先看你允许过没有",
  };
  const extras: Readonly<Record<string, ReactNode>> = {
    delegate: (
      <p className="text-ui-sm text-ink-mute">
        执行会话用应用里选中的 Agent，接着用旧会话时用它原来的
      </p>
    ),
    advance: (
      <>
        <Field label="会话停下时自己接着推进">
          <ToggleSwitch
            label="会话停下时自己接着推进"
            checked={state.isAuto}
            onChange={(isAuto) => change({ isAuto })}
          />
        </Field>
        {state.isAuto && (
          <Field label="每天最多看几次，用完后直接叫你">
            <span className="flex shrink-0 justify-end">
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
            </span>
          </Field>
        )}
      </>
    ),
    schedule: (
      <TextLink
        className="self-start text-ui-sm"
        onClick={() => view.setState({ page: "schedules" })}
      >
        看定时任务
      </TextLink>
    ),
  };
  return (
    <section aria-label="它会做的" className="min-w-0">
      <h3 className="mb-2 text-ui-base font-semibold text-ink">它会做的</h3>
      <ul className="divide-y divide-line rounded-popover border border-line bg-surface">
        {[...sections]
          .sort((a, b) => Number(a.isFixed) - Number(b.isFixed))
          .map((section) => {
            const isUsed =
              section.isFixed || !state.disabled.includes(section.id);
            return (
              <li key={section.id} className="px-2">
                <Disclosure
                  layout="row"
                  summary={
                    <span className="flex min-w-0 flex-1 items-center gap-3">
                      <span className="w-32 shrink-0 text-ui-caption text-ink">
                        {section.title}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-ink-mute">
                        {states[section.id]}
                      </span>
                      {section.isFixed ? (
                        <Badge compact title="一直生效，不能停用">
                          底线
                        </Badge>
                      ) : (
                        !isUsed && <Badge compact>做法停用了</Badge>
                      )}
                    </span>
                  }
                >
                  <div className="flex flex-col gap-2 pr-1 pb-3 pl-[22px]">
                    {extras[section.id]}
                    {!section.isFixed && (
                      <Field label="按下面的做法">
                        <ToggleSwitch
                          label={`使用「${section.title}」的做法`}
                          checked={isUsed}
                          onChange={(checked) =>
                            change({
                              disabled: checked
                                ? state.disabled.filter(
                                    (id) => id !== section.id,
                                  )
                                : [...state.disabled, section.id],
                            })
                          }
                        />
                      </Field>
                    )}
                    <div
                      className={`max-h-96 overflow-y-auto border-l-2 border-line pl-3 text-ui-caption ${isUsed ? "" : "opacity-50"}`}
                    >
                      <MarkdownView text={section.text} />
                    </div>
                  </div>
                </Disclosure>
              </li>
            );
          })}
      </ul>
    </section>
  );
}
