/**
 * 一件事的进展，右侧边栏里的一个标签，要看时才展开：做成什么样、还差什么、做到的凭什么、
 * 它自己定了什么、哪些会话在做。来龙去脉是给它自己看的，不摆在这里。
 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  ClockIcon,
  FlagIcon,
  PauseIcon,
  PencilIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { decisionContent, isOwnChoice } from "../ledger/ledger.ts";
import {
  evidenceLabels,
  howText,
  isOpen,
  isProven,
  type Criterion,
  type Matter,
  type Work,
} from "../matters/model.ts";
import { mainBot } from "../bots/model.ts";
import { BotFace } from "./fox/BotFace.tsx";
import { InlineEdit } from "./InlineEdit.tsx";
import { iconClass, MarkdownLine, useMatterStatus } from "./parts.tsx";
import {
  timeText,
  useBot,
  useDoing,
  useProjects,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

const reveal =
  "opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100";

/** 改目标或标准：存下后告诉它，已经在做的会话由它去说。 */
function useChangeTerms(matter: Matter) {
  const { actions, threads } = useSupervisor();
  const run = useRun();
  return (wanted: Parameters<typeof actions.changeTerms>[1]) => {
    void run(
      actions
        .changeTerms(matter.id, wanted, "user", "你在进展里直接改的")
        .then((isChanged) => {
          if (isChanged && matter.approved)
            void threads
              .say(matter.id, {
                visible: "我改了目标或完成标准",
                folded:
                  "用户在进展里直接改了目标或标准，用 matter_get 看改成了什么。正在做的会话受影响的，用 work_say 告诉它；已经做完的，按新标准重新核对。",
                trigger: { kind: "user", text: "我改了目标或完成标准" },
              })
              .catch(() => {});
        }),
    );
  };
}

export function ProgressPanel({ matter }: { readonly matter: Matter }) {
  // 请他验收时也摆出来：问的那句只说大概，细看在这里。
  const result = matter.outcome ? matter.result : matter.waiting?.result;
  return (
    <section
      aria-label="进展"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-4 pb-7">
        <div className="flex flex-col gap-1.5">
          <Goal key={matter.id} matter={matter} />
          <MatterFrom matter={matter} />
        </div>
        {result && (
          <Section label={matter.outcome === "dropped" ? "取消原因" : "结果"}>
            <MarkdownView text={result} size="compact" />
          </Section>
        )}
        {matter.waiting?.checked && (
          <Section label="检查情况">
            <MarkdownView text={matter.waiting.checked} size="compact" />
          </Section>
        )}
        <Criteria matter={matter} />
        <OwnChoices matter={matter} />
        <Works matter={matter} />
      </div>
    </section>
  );
}

/** 是哪件事的一份，或接着哪件做的，点了过去。 */
function MatterFrom({ matter }: { readonly matter: Matter }) {
  const { matters, openMatter } = useSupervisor();
  const fromId = matter.parent?.matterId ?? matter.follows;
  const from = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === fromId),
  );
  return (
    from && (
      <NavigationRow
        layout="compound"
        data-hint={`来自：${from.title}`}
        className="items-center gap-1.5 text-ui-sm text-ink-mute hover:text-ink"
        onClick={() => openMatter(from.id)}
      >
        <FlagIcon className="ui-icon-12 shrink-0" />
        <span className="min-w-0 truncate">{from.title}</span>
      </NavigationRow>
    )
  );
}

function Section({
  label,
  count,
  children,
}: {
  readonly label: string;
  readonly count?: number;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={label}>
      <h3 className="mb-1 text-ui-sm text-ink-mute">
        {label}
        {count !== undefined && (
          <span className="ml-1 tabular-nums">{count}</span>
        )}
      </h3>
      {children}
    </section>
  );
}

const Mark = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) => (
  <span
    role="img"
    aria-label={label}
    className="flex h-5 w-4 shrink-0 items-center justify-center"
    {...hintTooltipProps(label)}
  >
    {children}
  </span>
);

function EditButton({
  label,
  onClick,
}: {
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <span className={`flex shrink-0 transition-opacity ${reveal}`}>
      <IconButton
        iconSize="compact"
        aria-label={label}
        data-hint={label}
        className={iconClass}
        onClick={onClick}
      >
        <PencilIcon className="ui-icon-14" />
      </IconButton>
    </span>
  );
}

function Goal({ matter }: { readonly matter: Matter }) {
  const [isEditing, setEditing] = useState(false);
  const change = useChangeTerms(matter);
  return (
    <section aria-label="目标" className="group flex items-start gap-1">
      {isEditing ? (
        <InlineEdit
          label="目标"
          value={matter.goal}
          onSave={(goal) => goal && change({ goal })}
          onClose={() => setEditing(false)}
        />
      ) : (
        <>
          <p className="min-w-0 flex-1 text-ui-base leading-relaxed text-ink [overflow-wrap:anywhere]">
            {matter.goal || "目标还没有谈清"}
          </p>
          {isOpen(matter) && (
            <EditButton label="编辑目标" onClick={() => setEditing(true)} />
          )}
        </>
      )}
    </section>
  );
}

function Criteria({ matter }: { readonly matter: Matter }) {
  const [isShown, setShown] = useState(false);
  const done = matter.criteria.filter(isProven);
  const left = matter.criteria.filter((item) => !isProven(item));
  return (
    <>
      {left.length > 0 && (
        <Section label="未完成" count={left.length}>
          <ul>
            {left.map((item) => (
              <LeftRow key={item.id} matter={matter} item={item} />
            ))}
          </ul>
        </Section>
      )}
      {done.length > 0 && (
        <section aria-label="已完成">
          <NavigationRow
            layout="compound"
            aria-expanded={isShown}
            className="min-h-7 w-full items-center gap-2 text-ui-sm text-ink-mute hover:text-ink"
            onClick={() => setShown(!isShown)}
          >
            <span className="flex w-4 shrink-0 justify-center">
              <ChevronRightIcon
                className={`ui-icon-12 transition-transform ${isShown ? "rotate-90" : ""}`}
              />
            </span>
            <span>
              已完成 <span className="tabular-nums">{done.length}</span>
            </span>
          </NavigationRow>
          {isShown && (
            <ul>
              {done.map((item) => (
                <DoneRow key={item.id} item={item} />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

const rowClass =
  "flex min-w-0 flex-1 items-start gap-2 py-1 text-ui-caption leading-5 text-ink [overflow-wrap:anywhere]";

/** 还差的一条：做不到的写明差在哪。能就地改，清空就是不要这条。 */
function LeftRow({
  matter,
  item,
}: {
  readonly matter: Matter;
  readonly item: Criterion;
}) {
  const [isEditing, setEditing] = useState(false);
  const change = useChangeTerms(matter);
  const isClaimed = item.state === "met";
  const save = (text: string) => {
    const criteria = matter.criteria.flatMap(({ id, text: old }) =>
      id === item.id ? (text ? [{ id, text }] : []) : [{ id, text: old }],
    );
    if (criteria.length) change({ criteria });
  };
  return (
    <li className="group flex items-start gap-1">
      {isEditing ? (
        <InlineEdit
          label="编辑这一条"
          value={item.text}
          onSave={save}
          onClose={() => setEditing(false)}
        />
      ) : (
        <>
          <div className={rowClass}>
            <Mark
              label={isClaimed ? "只有会话自己说做到了，还没有证据" : "未完成"}
            >
              {isClaimed ? (
                <CircleHelpIcon className="ui-icon-14 text-warn-ink" />
              ) : (
                <span className="size-2.5 rounded-pill border-[1.5px] border-ink-ghost" />
              )}
            </Mark>
            <span className="min-w-0">
              {item.text}
              {item.state !== "open" && item.note && (
                <span className="block text-ui-sm text-ink-mute">
                  {item.note}
                </span>
              )}
            </span>
          </div>
          {isOpen(matter) && (
            <EditButton label="编辑" onClick={() => setEditing(true)} />
          )}
        </>
      )}
    </li>
  );
}

/** 做到的一条，点开看凭什么。 */
function DoneRow({ item }: { readonly item: Criterion }) {
  const [isShown, setShown] = useState(false);
  const { evidence } = item;
  return (
    <li>
      <NavigationRow
        layout="compound"
        aria-expanded={isShown}
        className={`${rowClass} w-full text-ink-mute hover:text-ink`}
        onClick={() => setShown(!isShown)}
      >
        <Mark label="已完成">
          <CheckIcon className="ui-icon-14 text-ok-ink" />
        </Mark>
        <span className="min-w-0">{item.text}</span>
      </NavigationRow>
      {isShown && evidence && (
        <div className="mb-2 ml-6 flex flex-col gap-1">
          <code className="block max-h-40 overflow-y-auto rounded-control bg-raised px-2.5 py-1.5 text-ui-sm whitespace-pre-wrap text-ink-soft [overflow-wrap:anywhere]">
            {evidence.quote}
          </code>
          <span className="text-ui-sm text-ink-ghost">
            {[
              evidenceLabels[evidence.kind],
              evidence.from,
              timeText(evidence.at),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      )}
    </li>
  );
}

/** 没问他、自己定下的：不对就在这里改，填进输入框由他说完。 */
function OwnChoices({ matter }: { readonly matter: Matter }) {
  const { ledger, chat } = useSupervisor();
  const run = useRun();
  const records = useStore(ledger.store, (state) => state.records);
  const own = records.filter(
    (record) =>
      record.trigger?.matterId === matter.id &&
      isOwnChoice(record) &&
      !record.outcome,
  );
  if (!own.length) return null;
  return (
    <Section label="自主决定">
      <ul>
        {own.map((record) => {
          const text = decisionContent(record).text || record.title;
          return (
            <li key={record.id} className="group flex items-start gap-1">
              <span className={`${rowClass} pl-6`}>
                <MarkdownLine text={text} />
              </span>
              {isOpen(matter) && (
                <EditButton
                  label="修改"
                  onClick={() => {
                    void run(ledger.markOutcome(record.id, "corrected"));
                    chat.fill(`「${text.slice(0, 40)}」改成`);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Works({ matter }: { readonly matter: Matter }) {
  // 结束之后，没轮到做的安排不再摆出来。
  const works = matter.works.filter(
    ({ session, run, isReplaced }) =>
      !isReplaced && (isOpen(matter) || session || run),
  );
  if (!works.length) return null;
  return (
    <Section
      label={works.some(({ how }) => how === "bot") ? "执行" : "执行会话"}
    >
      <ul className="-mx-2">
        {works.map((work) =>
          work.how === "bot" ? (
            <BotWorkRow key={work.id} matter={matter} work={work} />
          ) : (
            <WorkRow key={work.id} matter={matter} work={work} />
          ),
        )}
      </ul>
    </Section>
  );
}

/** 交给 Bot 的一份：点开看它那边怎么做的；在做时把它开的会话列在下面。 */
function BotWorkRow({
  matter,
  work,
}: {
  readonly matter: Matter;
  readonly work: Work;
}) {
  const { matters, openMatter } = useSupervisor();
  const child = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === work.matterId),
  );
  const bot = useBot(work.bot?.id);
  const { label, icon } = workMarks[work.status];
  const sessions =
    child && isOpen(child)
      ? child.works.filter(({ session, isReplaced }) => session && !isReplaced)
      : [];
  return (
    <li className="flex flex-col">
      <div className="group flex min-h-11 items-center gap-1 rounded-control pr-2 hover:bg-surface-hover">
        <NavigationRow
          layout="compound"
          disabled={!child}
          data-hint={child ? "看它那边怎么做的" : "还没有开始"}
          className="min-h-11 items-center gap-2 pl-2 text-ui-caption text-ink disabled:cursor-default! disabled:opacity-100!"
          onClick={() => child && openMatter(child.id)}
        >
          <Mark label={label}>{icon}</Mark>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{work.title}</span>
            <span className="truncate text-ui-sm text-ink-mute">
              {/* 做完的写做成了什么，前面的勾已经说明做完了。 */}
              {work.status === "closed" && work.note ? (
                work.note
              ) : child ? (
                <ChildStatus matter={child} />
              ) : (
                label
              )}
            </span>
          </span>
          <span className="flex max-w-2/5 min-w-0 shrink-0 items-center gap-1.5 text-ui-sm">
            {bot.id !== mainBot && <BotFace look={bot.look} size="tiny" />}
            <span className="min-w-0 truncate">{work.bot?.name}</span>
          </span>
        </NavigationRow>
        <StopWork matter={matter} work={work} />
      </div>
      {child && sessions.length > 0 && (
        <ul className="mb-1 ml-4 border-l border-line pl-1">
          {sessions.map((session) => (
            <WorkRow key={session.id} matter={child} work={session} />
          ))}
        </ul>
      )}
    </li>
  );
}
function ChildStatus({ matter }: { readonly matter: Matter }) {
  const { text, isLit } = useMatterStatus(matter);
  return <span className={isLit ? "text-warn-ink" : ""}>{text}</span>;
}

/** 正在做的才能停；停下之后由用户说接着做才继续。 */
function StopWork({
  matter,
  work,
}: {
  readonly matter: Matter;
  readonly work: Work;
}) {
  const { runner, matters } = useSupervisor();
  const run = useRun();
  const [isStopping, setStopping] = useState(false);
  if (work.status !== "running" && work.status !== "waiting") return null;
  return (
    <ConfirmIconAction
      label="停下"
      icon={<SquareIcon className="ui-icon-14" />}
      confirming={isStopping}
      setConfirming={setStopping}
      revealClassName="hidden group-focus-within:flex group-hover:flex [@media(hover:none)]:flex"
      onConfirm={() =>
        void run(
          runner.stop(matter.id, work.id, "user").then(() => matters.settled()),
        )
      }
    />
  );
}

const workMarks: Readonly<
  Record<Work["status"], { readonly label: string; readonly icon: ReactNode }>
> = {
  planned: {
    label: "未开始",
    icon: <ClockIcon className="ui-icon-14 text-ink-mute" />,
  },
  queued: {
    label: "排队中",
    icon: <ClockIcon className="ui-icon-14 text-ink-mute" />,
  },
  running: {
    label: "执行中",
    icon: <Spinner className="ui-icon-12 text-ink-mute" />,
  },
  idle: {
    label: "已停下",
    icon: <PauseIcon className="ui-icon-14 text-ink-mute" />,
  },
  waiting: {
    label: "待处理",
    icon: <TriangleAlertIcon className="ui-icon-14 text-warn-ink" />,
  },
  failed: {
    label: "出错了",
    icon: <XIcon className="ui-icon-14 text-danger-ink" />,
  },
  stopped: {
    label: "已停止",
    icon: <PauseIcon className="ui-icon-14 text-ink-mute" />,
  },
  closed: {
    label: "已完成",
    icon: <CheckIcon className="ui-icon-14 text-ok-ink" />,
  },
};

/** 一个会话一行，点了进去能直接对它说话。 */
function WorkRow({
  matter,
  work,
}: {
  readonly matter: Matter;
  readonly work: Work;
}) {
  const { runner, openSession } = useSupervisor();
  const run = useRun();
  const projects = useProjects();
  const { session, outbox, status } = work;
  const doing = useDoing(status === "running" ? session : undefined);
  const { label, icon } = workMarks[status];
  // 会接着用他自己的会话，开始之前就写出来。
  const beside =
    doing?.step ||
    (status === "planned" && work.how !== "new"
      ? howText(work)
      : projects.name(work.project));
  return (
    <li className="group flex flex-col">
      <div className="flex min-h-8 items-center gap-1 rounded-control pr-2 hover:bg-surface-hover">
        <NavigationRow
          layout="compound"
          disabled={!session}
          data-hint={
            session ? "打开会话，可以直接在里面说话" : "还没有开始，没有会话"
          }
          className="min-h-8 items-center gap-2 pl-2 text-ui-caption text-ink disabled:cursor-default! disabled:opacity-100!"
          onClick={() => session && void run(openSession(session))}
        >
          <Mark label={label}>{icon}</Mark>
          <span className="min-w-0 flex-1 truncate">{work.title}</span>
          <span className="max-w-2/5 min-w-0 shrink-0 truncate text-ui-sm text-ink-mute">
            {beside}
          </span>
        </NavigationRow>
        <StopWork matter={matter} work={work} />
      </div>
      {outbox && (
        <div className="mr-1 mb-1 ml-8 flex flex-col gap-1 text-ui-sm text-ink-mute">
          <p className="[overflow-wrap:anywhere]">
            {outbox.reason === "busy" ? "等它停下就说：" : "等你离开会话就说："}
            {outbox.text}
          </p>
          <div className="flex gap-1.5">
            {outbox.reason === "viewing" && (
              <ActionButton
                tone="secondary"
                size="compact"
                onClick={() => void run(runner.sendNow(matter.id, work.id))}
              >
                立即发送
              </ActionButton>
            )}
            <ActionButton
              tone="ghost"
              size="compact"
              onClick={() => void run(runner.dropOutbox(matter.id, work.id))}
            >
              不发送
            </ActionButton>
          </div>
        </div>
      )}
    </li>
  );
}
