/**
 * 什么时候问你：写明的分三栏，没写明的按一个总的来。
 * 改的地方主要在事情发生的那一刻（替你定了什么、问了你什么旁边），这里看全貌。
 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { ActionButton, Badge, Listbox } from "../../../shared/ui/controls.tsx";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  PlusIcon,
  ShieldCheckIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import {
  decisionContent,
  isOwnChoice,
  isUsable,
  outcomeLabels,
  stanceLabel,
  stanceOf,
  stances,
  type LedgerRecord,
  type Stance,
} from "../ledger/ledger.ts";
import { iconClass, MarkdownLine, ProjectTag } from "./parts.tsx";
import { useProjects, useRun, useSupervisor } from "./supervisorHooks.ts";
import { useRules } from "./useRules.ts";

const reveal =
  "opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100";

function Column({
  label,
  hint,
  isAdding,
  onAdd,
  form,
  children,
}: {
  readonly label: string;
  readonly hint: string;
  readonly isAdding: boolean;
  readonly onAdd: () => void;
  readonly form: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className="min-w-0 rounded-popover border border-line bg-surface px-3 pt-2 pb-2.5"
    >
      <div className="mb-0.5 flex min-h-7 items-center justify-between gap-2">
        <h4
          className="text-ui-caption font-semibold text-ink"
          {...hintTooltipProps(hint)}
        >
          {label}
        </h4>
        <IconButton
          iconSize="compact"
          aria-label={`添加到「${label}」`}
          data-hint="添加"
          aria-expanded={isAdding}
          className={iconClass}
          onClick={onAdd}
        >
          <PlusIcon className="ui-icon-14" />
        </IconButton>
      </div>
      {isAdding && form}
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function AddRule({
  placeholder,
  onSave,
  onClose,
  children,
}: {
  readonly placeholder: string;
  readonly onSave: (action: string) => Promise<boolean>;
  readonly onClose: () => void;
  readonly children?: ReactNode;
}) {
  const [text, setText] = useState("");
  return (
    <form
      className="mb-1 flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        void onSave(text.trim()).then((isSaved) => {
          if (isSaved) onClose();
        });
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <input
        autoFocus
        aria-label="哪类事"
        placeholder={placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className={`${fieldSurfaceClass} min-h-8 w-full px-2.5 text-ui-caption`}
      />
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">{children}</div>
        <IconButton
          type="submit"
          iconSize="compact"
          aria-label="添加"
          data-hint="添加"
          disabled={!text.trim()}
          className={`${iconClass} disabled:opacity-40`}
        >
          <CheckIcon className="ui-icon-14" />
        </IconButton>
      </div>
    </form>
  );
}

function Rule({
  text,
  reason,
  swap,
  onRemove,
  children,
}: {
  readonly text?: string;
  readonly reason?: string;
  readonly swap?: {
    readonly label: string;
    readonly icon: ReactNode;
    readonly onClick: () => void;
  };
  readonly onRemove: () => void;
  readonly children?: ReactNode;
}) {
  const [isConfirming, setConfirming] = useState(false);
  return (
    <li className="group flex min-h-8 items-center gap-1">
      <span
        className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-ui-caption text-ink"
        {...(reason ? hintTooltipProps(reason) : {})}
      >
        {text && (
          <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
        )}
        {children}
      </span>
      {swap && !isConfirming && (
        <span className={`flex transition-opacity ${reveal}`}>
          <IconButton
            iconSize="compact"
            aria-label={swap.label}
            data-hint={swap.label}
            className={iconClass}
            onClick={swap.onClick}
          >
            {swap.icon}
          </IconButton>
        </span>
      )}
      <ConfirmIconAction
        label="去掉"
        icon={<XIcon className="ui-icon-14" />}
        confirming={isConfirming}
        setConfirming={setConfirming}
        revealClassName={reveal}
        onConfirm={onRemove}
      />
    </li>
  );
}

const stanceNotes: Readonly<Record<Stance, string>> = {
  ask: "只替你回答已经写明的，做完由你验收",
  routine: "命名、写法这类它定，标准都有证据就自己结束；功能取舍问你",
  free: "只有拿不准、超出目标的才找你",
};

export function Boundaries() {
  const { ledger, settings } = useSupervisor();
  const { excluded } = useStore(settings.store);
  const { permissions, allowed, asks, askFirst, letGo } = useRules();
  const run = useRun();
  const projects = useProjects();
  const [adding, setAdding] = useState<"free" | "ask" | "never" | "">("");
  const [project, setProject] = useState("");
  const toggle = (name: typeof adding) => () =>
    setAdding(adding === name ? "" : name);
  const close = () => setAdding("");
  const free = [
    ...allowed,
    ...permissions.filter(
      (item) => !item.scope && !item.isFree && isUsable(item),
    ),
  ].sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0));
  const isExcluded = (path: string) =>
    excluded.some((item) => pathKey(item) === pathKey(path));
  const stance = stanceOf(permissions);
  return (
    <section aria-label="什么时候问你" className="flex min-w-0 flex-col gap-3">
      <h3 className="text-ui-base font-semibold text-ink">什么时候问你</h3>
      <div className="grid grid-cols-1 gap-3 @min-[560px]/settings:grid-cols-3">
        <Column
          label="它自己定"
          hint="这些事不用问你"
          isAdding={adding === "free"}
          onAdd={toggle("free")}
          form={
            <AddRule
              placeholder="例如：运行测试"
              onSave={(action) => letGo(action, project || null)}
              onClose={close}
            >
              <Listbox
                label="限于哪个项目"
                value={project}
                onChange={setProject}
                options={[
                  { value: "", label: "不限项目" },
                  ...projects.options(null),
                ]}
              />
            </AddRule>
          }
        >
          {free.map((item) => (
            <Rule
              key={item.id}
              text={item.action}
              reason={item.reason}
              swap={{
                label: "改成先问我",
                icon: <ArrowRightIcon className="ui-icon-14" />,
                onClick: () => {
                  void askFirst(item.action, item.reason).then((isSaved) => {
                    // 只许亲自动手的那几条不在「不用问」里，这里一起撤掉。
                    if (isSaved && !allowed.includes(item))
                      void run(ledger.revoke(item.id));
                  });
                },
              }}
              onRemove={() => void run(ledger.revoke(item.id))}
            >
              {item.isOnce && <Badge compact>只这一次</Badge>}
              {item.project !== null && <ProjectTag path={item.project} />}
            </Rule>
          ))}
        </Column>
        <Column
          label="先问你"
          hint="这些事一定先问你，比别的都优先"
          isAdding={adding === "ask"}
          onAdd={toggle("ask")}
          form={
            <AddRule
              placeholder="例如：改接口"
              onSave={(action) => askFirst(action)}
              onClose={close}
            />
          }
        >
          {asks.map((item) => (
            <Rule
              key={item.id}
              text={item.action}
              reason={item.reason}
              swap={{
                label: "改成它自己定",
                icon: <ArrowLeftIcon className="ui-icon-14" />,
                onClick: () => void letGo(item.action),
              }}
              onRemove={() => void run(ledger.revoke(item.id))}
            />
          ))}
          <li className="flex min-h-8 items-center gap-1.5 text-ui-caption text-ink-mute">
            <span
              role="img"
              aria-label="底线，一直要问"
              className="flex shrink-0"
              {...hintTooltipProps("底线，一直要问")}
            >
              <ShieldCheckIcon className="ui-icon-14" />
            </span>
            删除、推送、对外发送、花钱
          </li>
        </Column>
        <Column
          label="不碰"
          hint="它看不到这些项目里的会话，也不会派活过去"
          isAdding={adding === "never"}
          onAdd={toggle("never")}
          form={
            <div className="mb-1">
              <Listbox
                label="不碰哪个项目"
                placeholder="选一个项目"
                fullWidth
                value=""
                onChange={(path) => {
                  close();
                  void run(settings.change({ excluded: [...excluded, path] }));
                }}
                options={projects
                  .options()
                  .filter(({ value }) => !isExcluded(value))}
              />
            </div>
          }
        >
          {excluded.map((path) => (
            <Rule
              key={path}
              onRemove={() =>
                void run(
                  settings.change({
                    excluded: excluded.filter((item) => item !== path),
                  }),
                )
              }
            >
              <ProjectTag path={path} />
            </Rule>
          ))}
        </Column>
      </div>
      <div
        role="group"
        aria-label="没写明的"
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5"
      >
        <div className="min-w-0">
          <div className="text-ui-caption font-medium text-ink">没写明的</div>
          <p className="text-ui-sm text-ink-mute">{stanceNotes[stance]}</p>
        </div>
        <SegmentedControl
          groupLabel="没写明的怎么办"
          value={stance}
          onChange={(next) =>
            void run(
              ledger.allow({
                scope: "stance",
                stance: next,
                action: stanceLabel(next),
                project: null,
              }),
            )
          }
          options={stances}
        />
      </div>
    </section>
  );
}

const recentLimit = 5;
/** 看到它定了什么，觉得该问自己的，就在这里改。 */
export function RecentChoices() {
  const { ledger, matters, openMatter } = useSupervisor();
  const records = useStore(ledger.store, (state) => state.records);
  const items = useStore(matters.store, (state) => state.items);
  const recent = records.filter(isOwnChoice).slice(0, recentLimit);
  if (!recent.length) return null;
  return (
    <section aria-label="最近替你定的" className="min-w-0">
      <h3 className="mb-1 text-ui-base font-semibold text-ink">最近替你定的</h3>
      <ul className="divide-y divide-line">
        {recent.map((record) => {
          const matter = items.find(
            ({ id }) => id === record.trigger?.matterId,
          );
          return (
            <li key={record.id} className="flex min-h-10 items-center gap-3">
              <span
                className="min-w-0 flex-1 truncate text-ui-caption text-ink"
                {...hintTooltipProps(decisionContent(record).text)}
              >
                <MarkdownLine text={decisionContent(record).text} />
              </span>
              {matter && (
                <ActionButton
                  tone="ghost"
                  size="compact"
                  labelOverflow="truncate"
                  className="max-w-44"
                  onClick={() => openMatter(matter.id)}
                >
                  {matter.title}
                </ActionButton>
              )}
              {record.outcome && (
                <span className="shrink-0 text-ui-sm text-ink-mute">
                  {outcomeLabels[record.outcome]}
                </span>
              )}
              <AskNextTime record={record} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 这类事以后先问我；没写是哪类事的改不了。 */
export function AskNextTime({ record }: { readonly record: LedgerRecord }) {
  const { isAsk, askFirst } = useRules();
  const { category } = record;
  if (!category) return null;
  return isAsk(category) ? (
    <span className="shrink-0 text-ui-sm text-ink-mute">以后先问你</span>
  ) : (
    <ActionButton
      tone="secondary"
      size="compact"
      data-hint={`「${category}」以后先问我`}
      onClick={() =>
        void askFirst(category, `你看到它定了：${decisionContent(record).text}`)
      }
    >
      以后问我
    </ActionButton>
  );
}
