/**
 * 事项的详情，在对话右边：现在要用户做什么，目标和逐条核对的标准，谁在做，
 * 定过什么，凭的是什么。能改的都能亲手改，改动留着前后，可以撤回。
 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import {
  ActionButton,
  Badge,
  StatusDot,
  Spinner,
} from "../../../shared/ui/controls.tsx";
import {
  BanIcon,
  CheckIcon,
  CircleHelpIcon,
  KanbanIcon,
  MessageCircleIcon,
  PanelRightCloseIcon,
  PencilIcon,
  RefreshIcon,
  ReplyIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import {
  fieldSurfaceClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import type { LedgerRecord } from "../ledger/ledger.ts";
import {
  evidenceLabels,
  howText,
  isOpen,
  isProven,
  waitingLabel,
  workStatusLabels,
  type Criterion,
  type Matter,
  type MatterChange,
  type Work,
} from "../matters/model.ts";
import { PendingPermissions } from "./LedgerView.tsx";
import { iconClass, ProjectTag, SectionTitle } from "./parts.tsx";
import {
  timeText,
  useDoing,
  useIsThinking,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

export function MatterView({ matter }: { readonly matter: Matter }) {
  const { actions, view, openTask, taskBoard } = useSupervisor();
  const run = useRun();
  const [isDropping, setDropping] = useState(false);
  const isActive = isOpen(matter);
  const { taskId } = matter;
  const hasTask = useStore(taskBoard.store, ({ tasks }) =>
    tasks.some(({ id }) => id === taskId),
  );
  return (
    <section
      aria-label="事项"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex min-h-11 shrink-0 items-center gap-0.5 border-b border-line px-4 py-1.5">
        <h2 className="mr-auto text-ui-caption font-medium text-ink-soft">
          事项
        </h2>
        {taskId && hasTask && (
          <IconButton
            iconSize="compact"
            aria-label="打开看板待办"
            data-hint="打开看板待办"
            className={iconClass}
            onClick={() => openTask(taskId)}
          >
            <KanbanIcon className="ui-icon-14" />
          </IconButton>
        )}
        {isActive ? (
          <>
            {matter.approved && matter.waiting?.kind !== "review" && (
              <IconButton
                iconSize="compact"
                aria-label="标为完成"
                data-hint="标为完成"
                className={iconClass}
                onClick={() =>
                  void run(actions.finish(matter.id, "completed", "", "user"))
                }
              >
                <CheckIcon className="ui-icon-14" />
              </IconButton>
            )}
            <ConfirmIconAction
              label="不做了"
              icon={<BanIcon className="ui-icon-14" />}
              confirming={isDropping}
              setConfirming={setDropping}
              revealClassName=""
              onConfirm={() =>
                void run(actions.finish(matter.id, "dropped", "", "user"))
              }
            />
          </>
        ) : (
          <IconButton
            iconSize="compact"
            aria-label="重新打开"
            data-hint="重新打开"
            className={iconClass}
            onClick={() => void run(actions.reopen(matter.id))}
          >
            <RefreshIcon className="ui-icon-14" />
          </IconButton>
        )}
        <IconButton
          iconSize="compact"
          aria-label="收起"
          data-hint="收起"
          className={iconClass}
          onClick={() => view.setState({ isPanelOpen: false })}
        >
          <PanelRightCloseIcon className="ui-icon-14" />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-4 pb-6">
        <PendingPermissions threadId={matter.id} />
        {matter.waiting && <WaitingCard matter={matter} />}
        {!isActive && matter.result && (
          <section aria-label="结果">
            <SectionTitle
              label={matter.outcome === "completed" ? "结果" : "为什么不做了"}
            />
            <Text>{matter.result}</Text>
          </section>
        )}
        <Terms key={matter.id} matter={matter} />
        <Works matter={matter} />
        <Decisions matter={matter} />
        <Basis matter={matter} />
        <History matter={matter} />
      </div>
    </section>
  );
}

const Text = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-ui-caption leading-relaxed whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
    {children}
  </p>
);

/** 等用户的事：说清要他定什么，能点一下就办的直接给出来。 */
export function WaitingCard({
  matter,
  isBrief = false,
}: {
  readonly matter: Matter;
  /** 放在简报里：写上名称，点开去事项。 */
  readonly isBrief?: boolean;
}) {
  const { actions, threads, openMatter, openSession, waker } = useSupervisor();
  const run = useRun();
  const [isBusy, setBusy] = useState(false);
  const isThinking = useIsThinking(matter.id);
  const { waiting } = matter;
  if (!waiting) return null;
  const session = matter.works.find(({ id }) => id === waiting.workId)?.session;
  const act = (operation: () => Promise<unknown>) => {
    setBusy(true);
    void run(operation()).then(() => setBusy(false));
  };
  /** 等于用户自己在这件事的对话里说。 */
  const tell = (text: string) =>
    act(async () => {
      await threads.ensure(matter.id, matter.title);
      await threads.tell(matter.id, text);
    });
  const buttons: Readonly<
    Record<typeof waiting.kind, readonly [string, () => void] | null>
  > = {
    start: matter.criteria.length
      ? ["开始", () => act(() => actions.approve(matter.id, "点了开始"))]
      : null,
    review: [
      "通过",
      () => act(() => actions.finish(matter.id, "completed", "", "user")),
    ],
    question: waiting.reply ? ["就这样", () => tell(waiting.reply!)] : null,
    session: session ? ["去处理", () => act(() => openSession(session))] : null,
    stopped: ["接着做", () => tell("接着做")],
    failed: [
      "再试一次",
      () =>
        act(async () => {
          await actions.answered(matter.id);
          waker.wake(matter.id);
        }),
    ],
    limit: ["接着看", () => tell("接着看")],
  };
  const button = buttons[waiting.kind];
  return (
    <section
      aria-label={waitingLabel(waiting.kind)}
      className="flex flex-col gap-2 rounded-popover border border-warn-line bg-warn-bg/30 px-3.5 py-3"
    >
      <div className="flex items-baseline gap-2">
        {isBrief ? (
          <TextLink onClick={() => openMatter(matter.id)}>
            <span className="text-ui-caption font-medium [overflow-wrap:anywhere]">
              {matter.title}
            </span>
          </TextLink>
        ) : (
          <span className="text-ui-caption font-medium text-ink">
            {waitingLabel(waiting.kind)}
          </span>
        )}
        <span className="ml-auto shrink-0 text-ui-sm text-ink-mute tabular-nums">
          {timeText(waiting.at)}
        </span>
      </div>
      {isBrief && waiting.kind === "start" ? (
        // 要确认的就是目标和标准，摆在这里就能定，不用再点进去。
        <>
          <Text>{matter.goal}</Text>
          <ul className="flex list-disc flex-col gap-0.5 pl-4 text-ui-caption text-ink-soft [overflow-wrap:anywhere]">
            {matter.criteria.map(({ id, text }) => (
              <li key={id}>{text}</li>
            ))}
          </ul>
        </>
      ) : (
        <div className={isBrief ? "line-clamp-5" : ""}>
          <Text>{waiting.text}</Text>
        </div>
      )}
      {waiting.kind === "question" && waiting.reply && (
        <p className="flex items-start gap-1.5 text-ui-caption text-ink-soft">
          <ReplyIcon className="ui-icon-14 mt-0.5 shrink-0 text-ink-mute" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {waiting.reply}
          </span>
        </p>
      )}
      {button && (
        <div className="flex justify-end">
          <ActionButton
            tone="primary"
            size="compact"
            disabled={isBusy || isThinking}
            onClick={button[1]}
          >
            {button[0]}
          </ActionButton>
        </div>
      )}
    </section>
  );
}

function CriterionMark({ item }: { readonly item: Criterion }) {
  const isClaimed = item.state === "met" && !isProven(item);
  const label =
    item.state === "unmet"
      ? "还没做到"
      : item.state === "open"
        ? "还没核对"
        : isClaimed
          ? "只有会话自己说做到了"
          : "做到了";
  return (
    <span
      role="img"
      aria-label={label}
      className="mt-0.5 flex size-4 shrink-0 items-center justify-center"
      {...hintTooltipProps(label)}
    >
      {item.state === "unmet" ? (
        <XIcon className="ui-icon-14 text-danger-ink" />
      ) : item.state === "open" ? (
        <span className="size-3 rounded-pill border border-line-strong" />
      ) : isClaimed ? (
        <CircleHelpIcon className="ui-icon-14 text-warn-ink" />
      ) : (
        <CheckIcon className="ui-icon-14 text-ok-ink" />
      )}
    </span>
  );
}

/** 目标和标准：点铅笔直接改，存下后告诉 Supervisor。 */
function Terms({ matter }: { readonly matter: Matter }) {
  const { actions, threads } = useSupervisor();
  const run = useRun();
  const [draft, setDraft] = useState<{
    readonly title: string;
    readonly goal: string;
    readonly criteria: string;
  } | null>(null);
  const [isSaving, setSaving] = useState(false);
  const save = () => {
    if (!draft) return;
    setSaving(true);
    const lines = draft.criteria
      .split("\n")
      .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
      .filter(Boolean);
    void run(
      actions
        .changeTerms(
          matter.id,
          {
            title: draft.title,
            goal: draft.goal,
            criteria: lines.map((text) => ({ text })),
          },
          "user",
          "你在事项里直接改的",
        )
        .then((isChanged) => {
          // 已经有会话在做：让它去告诉它们，不用用户再说一遍。
          if (isChanged && matter.approved)
            void threads
              .say(matter.id, {
                visible: "我改了目标或完成标准",
                folded:
                  "用户在事项里直接改了目标或标准，用 matter_get 看改成了什么。正在做的会话受影响的，用 work_say 告诉它；已经做完的，按新标准重新核对。",
                foldLabel: "说明",
                trigger: { kind: "user", text: "我改了目标或完成标准" },
              })
              .catch(() => {});
        }),
    ).then((isSaved) => {
      setSaving(false);
      if (isSaved) setDraft(null);
    });
  };
  if (draft)
    return (
      <section aria-label="修改目标和标准" className="flex flex-col gap-2.5">
        <input
          autoFocus
          aria-label="名称"
          value={draft.title}
          onChange={(event) =>
            setDraft({ ...draft, title: event.target.value })
          }
          className={`${fieldSurfaceClass} min-h-8 w-full px-2.5 text-ui-base font-medium`}
        />
        <textarea
          aria-label="目标"
          value={draft.goal}
          placeholder="做成什么样，一两句"
          onChange={(event) => setDraft({ ...draft, goal: event.target.value })}
          className={`${settingsTextareaClass} field-sizing-content max-h-60`}
        />
        <textarea
          aria-label="完成标准"
          value={draft.criteria}
          placeholder="完成标准，每行一条"
          onChange={(event) =>
            setDraft({ ...draft, criteria: event.target.value })
          }
          className={`${settingsTextareaClass} field-sizing-content max-h-72`}
        />
        <div className="flex justify-end gap-2">
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => setDraft(null)}
          >
            取消
          </ActionButton>
          <ActionButton
            tone="primary"
            size="compact"
            disabled={isSaving || !draft.title.trim() || !draft.criteria.trim()}
            onClick={save}
          >
            保存
          </ActionButton>
        </div>
      </section>
    );
  const done = matter.criteria.filter(isProven).length;
  const changes = matter.changes.filter(({ isUndone }) => !isUndone);
  return (
    <section aria-label="目标和标准" className="flex flex-col gap-4">
      <div>
        <SectionTitle label="目标">
          {isOpen(matter) && (
            <IconButton
              iconSize="compact"
              aria-label="修改目标和标准"
              data-hint="修改目标和标准"
              className={iconClass}
              onClick={() =>
                setDraft({
                  title: matter.title,
                  goal: matter.goal,
                  criteria: matter.criteria.map(({ text }) => text).join("\n"),
                })
              }
            >
              <PencilIcon className="ui-icon-14" />
            </IconButton>
          )}
        </SectionTitle>
        <Text>{matter.goal || "还没谈清"}</Text>
      </div>
      {matter.criteria.length > 0 && (
        <div>
          <SectionTitle
            label="完成标准"
            count={`${done}/${matter.criteria.length}`}
          />
          <ul className="flex flex-col gap-2">
            {matter.criteria.map((item) => (
              <CriterionRow key={item.id} item={item} />
            ))}
          </ul>
        </div>
      )}
      {changes.length > 0 && (
        <ul aria-label="改过的要求" className="flex flex-col gap-1.5">
          {[...changes].reverse().map((change, index) => (
            <ChangeRow
              key={change.id}
              matter={matter}
              change={change}
              canUndo={index === 0 && isOpen(matter)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** 一条标准。做到了的点开看凭什么；没做到、只是会话自己说的，直接写出差在哪。 */
function CriterionRow({ item }: { readonly item: Criterion }) {
  const [isShown, setShown] = useState(false);
  const { evidence, note } = item;
  const isDone = isProven(item);
  const canShow = evidence !== undefined;
  return (
    <li className="flex items-start gap-2">
      <CriterionMark item={item} />
      <div className="min-w-0 flex-1 text-ui-caption text-ink [overflow-wrap:anywhere]">
        {canShow ? (
          <TextLink
            aria-expanded={isShown}
            data-hint={isShown ? undefined : "看凭什么"}
            className="w-full text-ink!"
            onClick={() => setShown(!isShown)}
          >
            {item.text}
          </TextLink>
        ) : (
          item.text
        )}
        {note && (!isDone || isShown) && (
          <p className="mt-0.5 text-ui-sm text-ink-soft">{note}</p>
        )}
        {evidence && isShown && (
          <div className="mt-1 mb-1 flex flex-col gap-1">
            <span className="text-ui-sm text-ink-mute">
              {evidenceLabels[evidence.kind]} · {timeText(evidence.at)} ·{" "}
              {evidence.from}
            </span>
            <code className="block max-h-40 overflow-y-auto rounded-control bg-raised px-2 py-1.5 text-ui-sm whitespace-pre-wrap text-ink-soft">
              {evidence.quote}
            </code>
          </div>
        )}
      </div>
    </li>
  );
}

/** 改动前后，去掉的划掉，新加的写在后面。 */
function ChangeRow({
  matter,
  change,
  canUndo,
}: {
  readonly matter: Matter;
  readonly change: MatterChange;
  readonly canUndo: boolean;
}) {
  const { actions, threads } = useSupervisor();
  const run = useRun();
  const { before, after } = change;
  const pairs = [
    ["名称", before.title, after.title],
    ["目标", before.goal, after.goal],
  ].filter(([, a, b]) => a !== b);
  const texts = (terms: typeof before) =>
    terms.criteria.map(({ text }) => text);
  const removed = texts(before).filter((text) => !texts(after).includes(text));
  const added = texts(after).filter((text) => !texts(before).includes(text));
  return (
    <li className="flex items-start gap-1">
      <Disclosure
        className="min-w-0 flex-1"
        summary={
          <span className="text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
            {timeText(change.at)} 改过 · {change.basis}
          </span>
        }
      >
        <div className="mb-1 flex flex-col gap-1 text-ui-caption text-ink-soft [overflow-wrap:anywhere]">
          {pairs.map(([label, from, to]) => (
            <div key={label}>
              <span className="text-ink-mute">{label}：</span>
              <del className="text-ink-mute">{from}</del> → {to}
            </div>
          ))}
          {removed.map((text) => (
            <del key={`-${text}`} className="text-ink-mute">
              {text}
            </del>
          ))}
          {added.map((text) => (
            <div key={`+${text}`} className="text-ink">
              + {text}
            </div>
          ))}
        </div>
      </Disclosure>
      {canUndo && (
        <IconButton
          iconSize="compact"
          aria-label="撤回这次改动"
          data-hint="撤回这次改动"
          className={iconClass}
          onClick={() =>
            void run(
              actions.undo(matter.id, change.id).then(() => {
                if (matter.approved)
                  void threads
                    .say(matter.id, {
                      visible: "我撤回了刚才对要求的改动",
                      folded: `撤回的是：${change.basis}。要求回到了改动之前，用 matter_get 看；已经告诉过执行会话的，用 work_say 改回来。`,
                      foldLabel: "说明",
                      trigger: {
                        kind: "user",
                        text: "我撤回了刚才对要求的改动",
                      },
                    })
                    .catch(() => {});
              }),
            )
          }
        >
          <RefreshIcon className="ui-icon-14" />
        </IconButton>
      )}
    </li>
  );
}

function Works({ matter }: { readonly matter: Matter }) {
  const isActive = isOpen(matter);
  // 结束之后，没轮到做的安排不再摆出来。
  const works = isActive
    ? matter.works
    : matter.works.filter(({ session, run }) => session || run);
  if (!works.length) return null;
  return (
    <section aria-label="执行会话">
      <SectionTitle label={isActive ? "谁在做" : "谁做的"} />
      <ul className="flex flex-col gap-2">
        {works.map((work) => (
          <WorkCard key={work.id} matter={matter} work={work} />
        ))}
      </ul>
    </section>
  );
}

function WorkCard({
  matter,
  work,
}: {
  readonly matter: Matter;
  readonly work: Work;
}) {
  const { runner, openSession, matters } = useSupervisor();
  const run = useRun();
  const doing = useDoing(work);
  const isActive = work.status === "running" || work.status === "waiting";
  const tone =
    work.status === "failed"
      ? "danger"
      : work.status === "waiting"
        ? "warn"
        : work.status === "closed"
          ? "ok"
          : "neutral";
  const { session, outbox } = work;
  const after = work.after
    .map((id) => matter.works.find((other) => other.id === id)?.title ?? id)
    .join("、");
  const detail = doing || work.note;
  return (
    <li className="rounded-popover border border-line bg-surface px-3 py-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-ui-caption font-medium text-ink [overflow-wrap:anywhere]">
            {work.title}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-ui-sm text-ink-soft">
            <span className="flex items-center gap-1.5">
              {work.status === "running" ? (
                <Spinner className="ui-icon-12 text-ink-mute" />
              ) : (
                <StatusDot tone={tone} />
              )}
              {workStatusLabels[work.status]}
            </span>
            <span data-hint={work.reason || undefined}>{howText(work)}</span>
            <ProjectTag path={work.project} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {isActive && (
            <IconButton
              iconSize="compact"
              aria-label="停下"
              data-hint="停下"
              className={iconClass}
              onClick={() =>
                void run(
                  runner
                    .stop(matter.id, work.id, "user")
                    .then(() => matters.settled()),
                )
              }
            >
              <SquareIcon className="ui-icon-14" />
            </IconButton>
          )}
          {session && (
            <IconButton
              iconSize="compact"
              aria-label="打开会话"
              data-hint="打开会话，可以直接在里面说话"
              className={iconClass}
              onClick={() => void run(openSession(session))}
            >
              <MessageCircleIcon className="ui-icon-14" />
            </IconButton>
          )}
        </div>
      </div>
      {after && work.status === "planned" && (
        <p className="mt-1 text-ui-sm text-ink-mute">等「{after}」做完</p>
      )}
      {detail && (
        <p className="mt-1 line-clamp-3 text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
          {detail}
        </p>
      )}
      {outbox && (
        <div className="mt-2 flex items-start gap-2 border-t border-line pt-2">
          <p className="min-w-0 flex-1 text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
            <span className="text-ink-mute">
              {outbox.reason === "busy"
                ? "等它停下就说："
                : "等你离开会话就说："}
            </span>
            {outbox.text}
          </p>
          <div className="flex shrink-0 items-center gap-0.5">
            <IconButton
              iconSize="compact"
              aria-label="不发了"
              data-hint="不发了"
              className={iconClass}
              onClick={() => void run(runner.dropOutbox(matter.id, work.id))}
            >
              <XIcon className="ui-icon-14" />
            </IconButton>
            {outbox.reason === "viewing" && (
              <IconButton
                iconSize="compact"
                aria-label="现在就发"
                data-hint="现在就发"
                className={iconClass}
                onClick={() => void run(runner.sendNow(matter.id, work.id))}
              >
                <CheckIcon className="ui-icon-14" />
              </IconButton>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/** 定过什么：用户定的，和 Supervisor 替他定的。 */
function Decisions({ matter }: { readonly matter: Matter }) {
  const { ledger, threads, chat } = useSupervisor();
  const run = useRun();
  const records = useStore(ledger.store, (state) => state.records);
  const own = records.filter(
    (record) =>
      record.trigger?.matterId === matter.id && record.decision === "continue",
  );
  if (!matter.decisions.length && !own.length) return null;
  const saidOf = ({ input }: LedgerRecord) => {
    try {
      const value = JSON.parse(input ?? "{}") as { readonly text?: unknown };
      return typeof value.text === "string" ? value.text : "";
    } catch {
      return "";
    }
  };
  return (
    <section aria-label="定过的">
      <SectionTitle label="定过的" />
      <ul className="flex flex-col gap-2 text-ui-caption text-ink">
        {matter.decisions.map((item) => (
          <li key={item.id} className="[overflow-wrap:anywhere]">
            {item.text}
            <p className="text-ui-sm text-ink-mute">{item.basis}</p>
          </li>
        ))}
        {own.map((record) => (
          <li key={record.id} className="group flex items-start gap-2">
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <Badge compact>替你定的</Badge> {saidOf(record) || record.title}
              <p className="text-ui-sm text-ink-mute">{record.basis}</p>
            </div>
            {!record.outcome && isOpen(matter) && (
              <IconButton
                iconSize="compact"
                aria-label="不该这么定"
                data-hint="不该这么定，在对话里说怎么改"
                className={iconClass}
                onClick={() => {
                  void run(ledger.markOutcome(record.id, "corrected"));
                  if (threads.get(matter.id))
                    chat.fill(
                      `你替我定的「${saidOf(record).slice(0, 40)}」不对，应该`,
                    );
                }}
              >
                <PencilIcon className="ui-icon-14" />
              </IconButton>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 读过哪些会话、各自说明了什么，还有什么拿不准。 */
function Basis({ matter }: { readonly matter: Matter }) {
  const { openSource } = useSupervisor();
  const run = useRun();
  if (!matter.sources.length && !matter.unsure.length) return null;
  return (
    <section aria-label="依据">
      <SectionTitle label="依据" />
      <ul className="flex flex-col gap-2 text-ui-caption text-ink">
        {matter.sources.map(({ session, said, isOwn }) => (
          <li key={session.sessionId} className="[overflow-wrap:anywhere]">
            {said}
            <p className="text-ui-sm text-ink-mute">
              {isOwn ? (
                `和 Supervisor 的对话「${session.title}」`
              ) : (
                <TextLink onClick={() => void run(openSource(session))}>
                  {session.title}
                </TextLink>
              )}
            </p>
          </li>
        ))}
        {matter.unsure.map((text) => (
          <li key={text} className="flex items-start gap-1.5">
            <TriangleAlertIcon className="ui-icon-14 mt-0.5 shrink-0 text-warn-ink" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function History({ matter }: { readonly matter: Matter }) {
  const { view } = useSupervisor();
  const names = {
    user: "你",
    supervisor: "Supervisor ",
    session: "会话",
    system: "",
  } as const;
  return (
    <section aria-label="经过">
      <Disclosure
        summary={
          <span className="text-ui-caption font-medium text-ink-soft">
            经过
          </span>
        }
      >
        <ol className="flex flex-col gap-1.5 pt-1 text-ui-sm text-ink-soft">
          {[...matter.trace].reverse().map((entry, index) => (
            <li key={index} className="flex gap-2">
              <span className="shrink-0 text-ink-mute tabular-nums">
                {timeText(entry.at)}
              </span>
              <span className="line-clamp-4 min-w-0 [overflow-wrap:anywhere]">
                {names[entry.by]}
                {entry.text}
              </span>
            </li>
          ))}
        </ol>
        <div className="pt-2 text-ui-sm">
          <TextLink
            onClick={() =>
              view.setState({ page: "records", recordsOf: matter.id })
            }
          >
            Supervisor 每次看了什么、做了什么
          </TextLink>
        </div>
      </Disclosure>
    </section>
  );
}
