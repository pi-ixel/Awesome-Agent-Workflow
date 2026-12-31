/** 新建的五步，和设置的五页一一对应；每一步先列推荐的，挑、改、加都行。 */
import { useState } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../../shared/ui/Callout.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { SegmentedControl } from "../../../../shared/ui/controls/SegmentedControl.tsx";
import {
  ActionButton,
  Checkbox,
  ToggleSwitch,
} from "../../../../shared/ui/controls.tsx";
import {
  ArrowUpIcon,
  PencilIcon,
  ShieldCheckIcon,
  XIcon,
} from "../../../../shared/ui/icons.tsx";
import { composerFieldClass } from "../../../../shared/ui/inputStyles.ts";
import type { DraftTimer } from "../../bots/advisor.ts";
import { fixedRules, rulesToAdd, skillText } from "../../bots/library.ts";
import type { BotSkill } from "../../bots/model.ts";
import { iconClass } from "../parts.tsx";
import { acceptanceAsk } from "../../ledger/ledger.ts";
import {
  acceptanceHint,
  askPresets,
  fixedAskTag,
} from "../settings/AskSettings.tsx";
import {
  SkillAdder,
  Sources,
  ToolChoices,
} from "../settings/AbilitySettings.tsx";
import { AddTimer, TimerClock } from "../settings/AutoSettings.tsx";
import {
  AddLine,
  Block,
  Choice,
  rowActionsClass,
  type SectionProps,
} from "../settings/blocks.tsx";
import { PositionFields } from "../settings/PositionSettings.tsx";
import { blankSkill, SkillDialog } from "../settings/SkillDialog.tsx";
import { useMainName, useSupervisor } from "../supervisorHooks.ts";
import type { BotInMaking } from "./creation.ts";
import { Drafting } from "./Drafting.tsx";
import { blankTimer, TimerDialog } from "./TimerDialog.tsx";

interface StepProps {
  readonly made: BotInMaking;
}

/** 改还没存的那份，和设置里交出的是同一种改动。 */
function useSection({ bot }: BotInMaking): SectionProps {
  const { creation } = useSupervisor();
  return {
    bot,
    onEdit: (edit) => {
      creation.edit(edit);
      return Promise.resolve(true);
    },
  };
}

// ---- 第一步：从反复做的事里选，或者描述一类 ----

export function PositionStep({ made }: { readonly made: BotInMaking | null }) {
  const { creation } = useSupervisor();
  const draft = useStore(creation.store, (state) => state.draft);
  const isFallback = useStore(creation.store, (state) => state.isFallback);
  return (
    <>
      <Describe hasMade={made !== null} />
      {draft ? (
        <Drafting draft={draft} names={stepNames} />
      ) : (
        <Recent made={made} />
      )}
      {isFallback && (
        <Callout
          tone="warn"
          title="这次没有生成成功，已先填上常用配置，可以逐项修改。"
          className="mt-4"
          actions={
            <ActionButton
              tone="secondary"
              size="compact"
              onClick={() => void creation.describe()}
            >
              重新生成
            </ActionButton>
          }
        />
      )}
      {made && <PositionDetail key={made.from.id} made={made} />}
    </>
  );
}

const recentGridClass = "grid grid-cols-2 gap-2.5 lg:grid-cols-3";

function Recent({ made }: { readonly made: BotInMaking | null }) {
  const { creation } = useSupervisor();
  const recent = useStore(creation.store, (state) => state.recent);
  const isReading = useStore(creation.store, (state) => state.isReading);
  // 已经自己描述好一类了，就不再占地方。
  if (isReading && !made)
    return (
      <section aria-label="最近反复做的" aria-busy="true" className="mt-5">
        <h4 role="status" className="mb-2 text-ui-base">
          <span className="turn-status-shimmer">
            正在从最近 30 天的会话里找反复做的工作
          </span>
        </h4>
        <div aria-hidden="true" className={recentGridClass}>
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className="flex h-17 flex-col justify-center gap-2.5 rounded-popover border border-line bg-surface px-3.5 motion-safe:animate-pulse"
            >
              <span className="h-2.5 w-3/5 rounded-pill bg-raised" />
              <span className="h-2 w-2/5 rounded-pill bg-raised" />
            </div>
          ))}
        </div>
      </section>
    );
  if (!recent?.length) return null;
  return (
    <section aria-label="最近反复做的" className="mt-5">
      <h4 className="mb-2 text-ui-base text-ink">最近反复做的</h4>
      <div className={recentGridClass}>
        {recent.map((item) => {
          const isOn = made?.from.id === item.id;
          return (
            <NavigationRow
              key={item.id}
              layout="compound"
              aria-pressed={isOn}
              className={`min-h-17 flex-col justify-center gap-1 rounded-popover! border px-3.5 py-3 ${isOn ? "border-skill-reference-lilac bg-skill-reference-lilac/10" : "border-line-strong bg-surface hover:border-ink-ghost"}`}
              onClick={() => {
                if (!isOn) creation.choose(item);
              }}
            >
              <span className="text-ui-base font-medium text-ink">
                {item.title}
              </span>
              <span className="text-ui-sm text-ink-mute">{item.seen}</span>
            </NavigationRow>
          );
        })}
      </div>
    </section>
  );
}

const example = "发布前检查配置和数据库脚本";

function Describe({ hasMade }: { readonly hasMade: boolean }) {
  const { creation } = useSupervisor();
  const said = useStore(creation.store, (state) => state.said);
  const isDrafting = useStore(creation.store, (state) => state.draft !== null);
  return (
    <form
      className="flex min-h-11 items-center gap-1 rounded-popover border border-line-strong bg-surface py-1 pr-2 pl-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        void creation.describe();
      }}
    >
      <input
        autoFocus={!hasMade}
        aria-label="描述一类工作"
        placeholder={`描述一类工作，例如：${example}`}
        value={said}
        readOnly={isDrafting}
        onChange={(event) => creation.write(event.target.value)}
        className={`${composerFieldClass} flex-1`}
      />
      {!isDrafting && (
        <IconButton
          type="submit"
          iconSize="compact"
          aria-label="生成配置"
          data-hint="生成配置"
          disabled={!said.trim()}
          className="rounded-pill bg-conversation-send text-conversation-send-ink"
        >
          <ArrowUpIcon className="ui-icon-14" />
        </IconButton>
      )}
    </form>
  );
}

function PositionDetail({ made }: StepProps) {
  const section = useSection(made);
  return (
    <div className="mt-7">
      <PositionFields {...section} scope={<Scope made={made} />} />
    </div>
  );
}

/** 一项项选负责还是不负责，容易混淆的也摆出来。 */
function Scope({ made: { bot, offered } }: StepProps) {
  const { creation } = useSupervisor();
  return (
    <Block title="工作范围">
      <ul>
        {offered.scope.map((text) => (
          <li
            key={text}
            className="group flex min-h-11 items-center gap-3 border-t border-line text-ui-base text-ink first:border-t-0"
          >
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {text}
            </span>
            <span className={rowActionsClass}>
              <IconButton
                iconSize="compact"
                aria-label={`去掉 ${text}`}
                data-hint="去掉"
                className={iconClass}
                onClick={() => creation.unlist(text)}
              >
                <XIcon className="ui-icon-14" />
              </IconButton>
            </span>
            <SegmentedControl
              groupLabel={text}
              value={bot.takes.includes(text) ? "in" : "out"}
              onChange={(value) => creation.place(text, value === "in")}
              options={[
                { value: "in", label: "负责" },
                { value: "out", label: "不负责" },
              ]}
            />
          </li>
        ))}
      </ul>
      <AddLine
        label="添加一类工作"
        onAdd={(text) => creation.place(text, true)}
      />
    </Block>
  );
}

// ---- 第二步 ----

export function AbilityStep({ made }: StepProps) {
  const { creation } = useSupervisor();
  const section = useSection(made);
  const [open, setOpen] = useState<BotSkill | null>(null);
  const { bot, offered } = made;
  return (
    <>
      <Block
        title="工作方法"
        action={
          <SkillAdder
            bot={{ id: bot.id, skills: offered.skills }}
            onAdd={(skill) => creation.useSkill(skill, true)}
            onWrite={() => setOpen(blankSkill())}
          />
        }
      >
        <ul>
          {offered.skills.map((item) => {
            const used = bot.skills.find(({ id }) => id === item.id);
            const skill = used ?? item;
            const { name, use, does } = skillText(skill) ?? {
              name: "",
              use: "",
              does: "",
            };
            return (
              <li
                key={item.id}
                className="group flex min-h-11 items-center gap-2 border-t border-line first:border-t-0"
              >
                <Checkbox
                  appearance="square"
                  accessibleName={name}
                  checked={used !== undefined}
                  onChange={(isUsed) => creation.useSkill(skill, isUsed)}
                  className="flex min-w-0 flex-1 items-center gap-3"
                  label={
                    <span className="flex min-w-0 items-baseline gap-2.5">
                      <span className="shrink-0 text-ui-base text-ink">
                        {name}
                      </span>
                      <span className="min-w-0 truncate text-ui-sm text-ink-mute">
                        {does || use}
                      </span>
                    </span>
                  }
                />
                <IconButton
                  iconSize="compact"
                  aria-label={`查看和修改 ${name}`}
                  data-hint="查看和修改"
                  className={iconClass}
                  onClick={() => setOpen(skill)}
                >
                  <PencilIcon className="ui-icon-14" />
                </IconButton>
              </li>
            );
          })}
        </ul>
      </Block>
      <ToolChoices {...section} />
      <Sources {...section} />
      {open && (
        <SkillDialog
          key={open.id}
          skill={open}
          onSave={(skill) => creation.useSkill(skill, true)}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

// ---- 第三步 ----

export function RuleStep({ made: { bot, offered } }: StepProps) {
  const { creation, bots } = useSupervisor();
  const all = useStore(bots.store, (state) => state.bots);
  const common = useStore(bots.store, (state) => state.common).map(
    ({ text }) => text,
  );
  const shown = [
    ...offered.rules,
    ...rulesToAdd(
      offered.rules,
      all.flatMap(({ rules }) => rules.map(({ text }) => text)),
    ),
  ].filter((text) => !common.includes(text));
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        {shown.map((text) => {
          const isOn = bot.rules.some((rule) => rule.text === text);
          return (
            <Choice
              key={text}
              text={text}
              isOn={isOn}
              onToggle={() => creation.useRule(text, !isOn)}
            />
          );
        })}
      </div>
      <AddLine
        label="添加自定义规则，例如：标题不超过 15 个字"
        onAdd={(text) => creation.useRule(text, true)}
      />
      <div className="mt-6">
        <Block title="所有 Bot 共用，自动生效">
          <ul className="text-ui-base text-ink-mute">
            {common.map((text) => (
              <li key={text} className="py-1">
                {text}
              </li>
            ))}
            {fixedRules.map((text) => (
              <li key={text} className="flex items-center gap-1.5 py-1">
                {text}
                <ShieldCheckIcon className="ui-icon-14 shrink-0" />
              </li>
            ))}
          </ul>
        </Block>
      </div>
    </>
  );
}

// ---- 第四步 ----

export function AskStep({ made: { bot, asks, offered } }: StepProps) {
  const { creation } = useSupervisor();
  const main = useMainName();
  const shown = [...new Set([...offered.asks, ...askPresets(bot)])];
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <Choice
          text={fixedAskTag.text}
          hint={fixedAskTag.hint}
          isOn
          isFixed
          onToggle={() => {}}
        />
        {shown.map((text) => {
          const isOn = asks.includes(text);
          return (
            <Choice
              key={text}
              text={text}
              {...(text === acceptanceAsk
                ? { hint: acceptanceHint(main) }
                : {})}
              isOn={isOn}
              onToggle={() => creation.useAsk(text, !isOn)}
            />
          );
        })}
      </div>
      <AddLine
        label="添加自定义事项"
        onAdd={(text) => creation.useAsk(text, true)}
      />
    </>
  );
}

// ---- 第五步 ----

export function AutoStep({ made: { timers, offered } }: StepProps) {
  const { creation } = useSupervisor();
  const [open, setOpen] = useState<DraftTimer | null>(null);
  return (
    <>
      {offered.timers.length > 0 && (
        <ul className="mb-3">
          {offered.timers.map((item) => {
            const used = timers.find(({ id }) => id === item.id);
            const timer = used ?? item;
            return (
              <li
                key={item.id}
                className="flex min-h-14 items-center gap-3 border-t border-line first:border-t-0"
              >
                <NavigationRow
                  layout="compound"
                  data-hint={timer.prompt}
                  className={`min-h-13 items-center gap-4 ${used ? "" : "opacity-55"}`}
                  onClick={() => setOpen(timer)}
                >
                  <TimerClock schedule={timer.schedule} />
                  <span className="min-w-0 text-ui-base text-ink [overflow-wrap:anywhere]">
                    {timer.name}
                  </span>
                </NavigationRow>
                <ToggleSwitch
                  label={timer.name}
                  checked={used !== undefined}
                  onChange={(isUsed) => creation.useTimer(timer, isUsed)}
                />
              </li>
            );
          })}
        </ul>
      )}
      <AddTimer onClick={() => setOpen(blankTimer())} />
      {open && (
        <TimerDialog
          key={open.id}
          timer={open}
          onSave={(timer) => creation.useTimer(timer, true)}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

export const stepTexts = [
  {
    name: "定位",
    ask: "它负责哪类工作？",
    why: "描述一类工作，自动生成整份配置；也可以从最近反复做的里选。",
  },
  {
    name: "能力",
    ask: "完成这类工作需要哪些能力？",
    why: "已按定位选好，可以增减和修改。",
  },
  {
    name: "规则",
    ask: "需要始终遵守哪些规则？",
    why: "选择常用规则，或添加自定义规则。",
  },
  {
    name: "权限",
    ask: "哪些事项需要你确认？",
    why: "未选择的由它自行决定；无法判断且影响结果时，再进行确认。",
  },
  {
    name: "自动化",
    ask: "何时自动开始工作？",
    why: "未选择时，仅在收到分派或你直接交代时开始工作。",
  },
] as const;
const stepNames = stepTexts.map(({ name }) => name);
