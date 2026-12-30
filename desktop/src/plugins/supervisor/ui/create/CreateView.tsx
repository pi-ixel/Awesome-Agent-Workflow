/** 新建 Bot：五步对应设置的五页，每步问一个问题；右边一直看得到现在配成什么样。 */
import { Fragment, useEffect, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../../shared/ui/Callout.tsx";
import { ConfirmationDialog } from "../../../../shared/ui/ConfirmationDialog.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import {
  ArrowRightIcon,
  CheckIcon,
  XIcon,
} from "../../../../shared/ui/icons.tsx";
import { mainBot } from "../../bots/model.ts";
import { BotFace } from "../fox/BotFace.tsx";
import { iconClass } from "../parts.tsx";
import { SidePanel } from "../SidePanel.tsx";
import { useGo, useRun, useSupervisor } from "../supervisorHooks.ts";
import type { BotInMaking } from "./creation.ts";
import {
  AbilityStep,
  AskStep,
  AutoStep,
  PositionStep,
  RuleStep,
  stepTexts as texts,
} from "./steps.tsx";
import { summaryOf } from "./summary.ts";

const views = [undefined, AbilityStep, RuleStep, AskStep, AutoStep] as const;

const wide = "(min-width: 1024px)";
const watchWide = (listener: () => void) => {
  const query = window.matchMedia(wide);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
/** 窗口窄时不摆预览，把地方让给正在填的。 */
const useIsWide = () =>
  useSyncExternalStore(watchWide, () => window.matchMedia(wide).matches);

export function CreateView() {
  const { view, creation } = useSupervisor();
  const error = useStore(view, (state) => state.error);
  const { made, step, isSaving, visited } = useStore(creation.store);
  const [isConfirming, setConfirming] = useState(false);
  const run = useRun();
  const go = useGo();
  useEffect(() => creation.read(), [creation]);
  const { ask, why } = texts[step]!;
  const Step = views[step];
  const isWide = useIsWide();
  const isLast = step === texts.length - 1;
  const isNamed = Boolean(made?.bot.name.trim());
  const skipped = texts.flatMap((_, index) =>
    visited.includes(index) ? [] : [index],
  );
  /** 有没看过的几步，先告诉用户会按什么来。 */
  const finish = () => (skipped.length ? setConfirming(true) : save());
  const save = () => {
    setConfirming(false);
    void run(
      creation.save().then((bot) => {
        if (bot) go.thread(bot.id);
      }),
    );
  };
  return (
    <section
      aria-label="新建 Bot"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-base"
    >
      <header className="flex min-h-11 shrink-0 items-center border-b border-line pr-2 pl-5">
        <h2 className="min-w-0 flex-1 text-ui-base font-semibold text-ink">
          新建 Bot
        </h2>
        <IconButton
          iconSize="compact"
          aria-label="关闭"
          data-hint="关闭，填的会留着"
          className={iconClass}
          onClick={() => go.settings(mainBot, "team")}
        >
          <XIcon className="ui-icon-16" />
        </IconButton>
      </header>
      <Steps
        names={texts.map(({ name }) => name)}
        step={step}
        canJump={made !== null}
        onJump={creation.goTo}
      />
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mx-6 mt-3 shrink-0"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            // 换一步从头看起。
            key={step}
            className="min-h-0 flex-1 overflow-y-auto px-6 pt-6 pb-8"
          >
            <div className="mx-auto max-w-2xl">
              <h3 className="text-ui-xl font-semibold text-ink">{ask}</h3>
              <p className="mt-1 mb-5 text-ui-base text-ink-mute">{why}</p>
              {Step ? (
                made && <Step made={made} />
              ) : (
                <PositionStep made={made} />
              )}
            </div>
          </div>
          <footer className="flex shrink-0 items-center gap-2 border-t border-line px-6 py-3">
            {step > 0 && (
              <ActionButton
                tone="ghost"
                size="dialog"
                onClick={() => creation.goTo(step - 1)}
              >
                上一步
              </ActionButton>
            )}
            <span className="flex-1" />
            {made && !isLast && (
              <ActionButton
                tone="ghost"
                size="dialog"
                disabled={isSaving || !isNamed}
                onClick={finish}
              >
                直接创建
              </ActionButton>
            )}
            <ActionButton
              tone="primary"
              size="dialog"
              disabled={!made || isSaving || !isNamed}
              onClick={isLast ? finish : () => creation.goTo(step + 1)}
            >
              {isLast ? "创建" : "下一步"}
            </ActionButton>
          </footer>
        </div>
        {made && isWide && (
          <Preview
            made={made}
            names={texts.map(({ name }) => name)}
            step={step}
          />
        )}
      </div>
      {isConfirming && made && (
        <SkippedDialog
          made={made}
          skipped={skipped}
          onReview={() => {
            setConfirming(false);
            creation.goTo(skipped[0]!);
          }}
          onClose={() => setConfirming(false)}
          onConfirm={save}
        />
      )}
    </section>
  );
}

const summaryLines = (
  { bot, asks, timers }: BotInMaking,
  scheduleText: Parameters<typeof summaryOf>[1],
) =>
  summaryOf(
    { ...bot, rules: bot.rules.map(({ text }) => text), asks, timers },
    scheduleText,
  );

/** 创建前：哪几步没看过，会按什么来。 */
function SkippedDialog({
  made,
  skipped,
  onReview,
  onClose,
  onConfirm,
}: {
  readonly made: BotInMaking;
  readonly skipped: readonly number[];
  readonly onReview: () => void;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const { scheduledTasks } = useSupervisor();
  const lines = summaryLines(made, scheduledTasks.scheduleText);
  return (
    <ConfirmationDialog
      label="确认创建"
      title={`还有 ${skipped.length} 步没有查看`}
      tone="neutral"
      confirmLabel="按推荐创建"
      onCancel={onClose}
      onConfirm={onConfirm}
    >
      <p>这几步会使用推荐的配置，创建后可以在设置里修改。</p>
      <dl className="divide-y divide-line rounded-control border border-line px-3">
        {skipped.map((index) => (
          <div key={index} className="flex gap-3 py-2">
            <dt className="w-12 shrink-0 text-ink">{texts[index]!.name}</dt>
            <dd className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {lines[index]!.join("；")}
            </dd>
          </div>
        ))}
      </dl>
      <ActionButton tone="ghost" size="compact" onClick={onReview}>
        查看{texts[skipped[0]!]!.name}
      </ActionButton>
    </ConfirmationDialog>
  );
}

function Steps({
  names,
  step,
  canJump,
  onJump,
}: {
  readonly names: readonly string[];
  readonly step: number;
  readonly canJump: boolean;
  readonly onJump: (step: number) => void;
}) {
  return (
    <nav aria-label="步骤" className="shrink-0 border-b border-line px-6">
      <ol className="flex min-h-11 items-center gap-2">
        {names.map((name, index) => {
          const isDone = index < step;
          const isCurrent = index === step;
          const mark = isCurrent
            ? "bg-ink text-foreground-inverse"
            : isDone
              ? "bg-skill-reference-lilac/18 text-skill-reference-lilac"
              : "border border-line-strong";
          return (
            <Fragment key={name}>
              {index > 0 && (
                <li
                  aria-hidden="true"
                  className="h-px min-w-2 flex-1 bg-line"
                />
              )}
              <li>
                <NavigationRow
                  layout="compound"
                  aria-current={isCurrent ? "step" : undefined}
                  disabled={!canJump}
                  className={`items-center gap-1.5 text-ui-base whitespace-nowrap disabled:opacity-100! ${isCurrent ? "font-medium text-ink" : "text-ink-mute enabled:hover:text-ink"}`}
                  onClick={() => onJump(index)}
                >
                  <span
                    className={`grid size-5 shrink-0 place-items-center rounded-pill text-ui-sm leading-none tabular-nums ${mark}`}
                  >
                    {isDone ? <CheckIcon className="ui-icon-12" /> : index + 1}
                  </span>
                  {name}
                </NavigationRow>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}

/** 右边：现在配成什么样；还没走到的几步淡一些。 */
function Preview({
  made,
  names,
  step,
}: {
  readonly made: BotInMaking;
  readonly names: readonly string[];
  readonly step: number;
}) {
  const { scheduledTasks } = useSupervisor();
  const { bot } = made;
  const lines = summaryLines(made, scheduledTasks.scheduleText);
  return (
    <SidePanel
      widthKey="previewWidth"
      label="配置预览"
      className="flex-col overflow-y-auto! bg-surface/40 px-5 py-5"
    >
      <div className="mb-4 flex items-center gap-2.5">
        <BotFace look={bot.look} size="shelf" />
        <span className="min-w-0 truncate text-ui-base font-semibold text-ink">
          {bot.name}
        </span>
      </div>
      <dl className="flex flex-col gap-3.5 text-ui-sm leading-relaxed text-ink-mute">
        {names.map((name, index) => (
          <div
            key={name}
            className={`transition-opacity ${index > step ? "opacity-45" : ""}`}
          >
            <dt className="mb-0.5 flex items-center gap-1 text-ink-soft">
              {name}
              {index === step && (
                <ArrowRightIcon className="ui-icon-12 text-skill-reference-lilac" />
              )}
            </dt>
            <dd className="flex flex-col gap-0.5 [overflow-wrap:anywhere]">
              {lines[index]!.map((line, at) => (
                <p
                  key={at}
                  className={index === 0 && at === 0 ? "text-ink" : ""}
                >
                  {line}
                </p>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </SidePanel>
  );
}
