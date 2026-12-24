/**
 * 事项的详情，在对话右边。先回答三件事：要用户做什么、现在谁在做哪一步、做到哪了。
 * 以完成标准为主线：没做到的写全，写明由哪个会话在做；做到的一行带过。
 * 会话清单和来龙去脉（改过的要求、定过的、依据、经过）收在下面。
 * 能改的都能亲手改，改动留着前后，可以撤回。
 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import {
  ActionButton,
  Badge,
  StatusDot,
  Spinner,
} from "../../../shared/ui/controls.tsx";
import {
  ArrowRightIcon,
  ArrowUpIcon,
  BanIcon,
  CheckIcon,
  CircleHelpIcon,
  KanbanIcon,
  MessageCircleIcon,
  PanelRightCloseIcon,
  PencilIcon,
  RefreshIcon,
  SquareIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import {
  fieldSurfaceClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import { squash } from "../agent/quotes.ts";
import { decisionContent, isOwnChoice } from "../ledger/ledger.ts";
import {
  evidenceLabels,
  howText,
  isOpen,
  isProven,
  ownersOf,
  splitLead,
  unowned,
  waitingLabel,
  workStatusLabels,
  type Criterion,
  type Matter,
  type MatterChange,
  type Work,
} from "../matters/model.ts";
import { AskNextTime } from "./Boundaries.tsx";
import { PendingPermissions } from "./LedgerView.tsx";
import { NowCard } from "./Progress.tsx";
import { iconClass, MarkdownLine, ProjectTag, SectionTitle } from "./parts.tsx";
import {
  timeText,
  useIsThinking,
  useRequest,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";
import { useRules } from "./useRules.ts";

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
        <NowCard matter={matter} />
        {!isActive && matter.result && (
          <section aria-label="结果">
            <SectionTitle
              label={matter.outcome === "completed" ? "结果" : "为什么不做了"}
            />
            <Text>{matter.result}</Text>
          </section>
        )}
        <Terms key={matter.id} matter={matter} />
        {isActive && (
          <>
            <Criteria matter={matter} />
            <Unsure matter={matter} />
            {!matter.approved && <Works matter={matter} />}
          </>
        )}
        {/* 来龙去脉平时用不着，收成几行，要查时再点开。 */}
        <div className="flex flex-col items-start gap-1 border-t border-line pt-3">
          {/* 结束了的，看结果就够。 */}
          {!isActive && <Criteria matter={matter} />}
          {(!isActive || matter.approved) && <Works matter={matter} />}
          <Changes matter={matter} />
          <Decisions matter={matter} />
          <Sources matter={matter} />
          <History matter={matter} />
        </div>
      </div>
    </section>
  );
}

const Text = ({ children }: { readonly children: string }) => (
  <div className="text-ui-caption text-ink">
    <MarkdownView text={children} size="compact" />
  </div>
);

/** Supervisor 替用户拟好的回答：看着它点发送，或拿去改了再发。 */
function Suggestion({
  text,
  isBusy,
  onSend,
  onEdit,
}: {
  readonly text: string;
  readonly isBusy: boolean;
  readonly onSend: () => void;
  readonly onEdit: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="建议的回答"
      className="flex items-end gap-1 rounded-control border border-line bg-surface py-1.5 pr-1.5 pl-3"
    >
      <div className="min-w-0 flex-1 pb-0.5">
        <div className="text-ui-sm text-ink-mute">建议这样回</div>
        <p className="text-ui-caption text-ink [overflow-wrap:anywhere]">
          {text}
        </p>
      </div>
      <IconButton
        iconSize="compact"
        aria-label="改一改再回"
        data-hint="填进输入框，改一改再回"
        className={iconClass}
        disabled={isBusy}
        onClick={onEdit}
      >
        <PencilIcon className="ui-icon-14" />
      </IconButton>
      <IconButton
        iconSize="compact"
        aria-label="就这样回"
        data-hint="就这样回"
        className="rounded-control bg-brand text-foreground-inverse hover:opacity-90 disabled:opacity-40"
        disabled={isBusy}
        onClick={onSend}
      >
        <ArrowUpIcon className="ui-icon-14" />
      </IconButton>
    </div>
  );
}

/** 一个会话停下来等用户：写明要做什么，授权不离开这里就能处理。 */
function SessionAsk({ work }: { readonly work: Work }) {
  const { project, openSession } = useSupervisor();
  const run = useRun();
  const [reviewing, setReviewing] = useState("");
  const { session } = work;
  const request = useRequest(session);
  const { RequestDialog } = project.conversation;
  const isPermission = request?.kind === "permission";
  const label = `「${work.title}」${isPermission ? "要你允许" : request ? "在问你" : "在等你"}`;
  return (
    <div
      role="group"
      aria-label={label}
      className="flex items-end gap-2 rounded-control border border-line bg-surface py-1.5 pr-1.5 pl-3"
    >
      <div className="min-w-0 flex-1 pb-0.5">
        <div className="text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
          {label}
        </div>
        {(request?.text ?? work.note) && (
          <p
            className={`line-clamp-3 text-ui-caption text-ink [overflow-wrap:anywhere] ${isPermission ? "font-mono" : ""}`}
          >
            {request?.text ?? work.note}
          </p>
        )}
      </div>
      {session && (
        <ActionButton
          tone="primary"
          size="compact"
          onClick={() => {
            if (isPermission && RequestDialog) setReviewing(request.id);
            else void run(openSession(session));
          }}
        >
          {isPermission ? "审批" : request ? "去回答" : "去处理"}
        </ActionButton>
      )}
      {session && RequestDialog && reviewing && (
        <RequestDialog
          target={session}
          requestId={reviewing}
          onClose={() => setReviewing("")}
        />
      )}
    </div>
  );
}

/** 等用户的事，在事项最上面。他回过话的收着颜色，不再催。 */
function WaitingCard({ matter }: { readonly matter: Matter }) {
  const { waiting } = matter;
  if (!waiting) return null;
  return (
    <section
      aria-label={waitingLabel(waiting.kind)}
      className={`flex flex-col gap-2 rounded-popover border px-3.5 py-3 ${waiting.isHeard ? "border-line bg-surface" : "border-warn-line bg-warn-bg/30"}`}
    >
      <div className="flex items-baseline gap-2">
        <span className="text-ui-caption font-semibold text-ink">
          {waitingLabel(waiting.kind)}
        </span>
        <span className="ml-auto shrink-0 text-ui-sm text-ink-mute tabular-nums">
          {timeText(waiting.at)}
        </span>
      </div>
      <WaitingBody matter={matter} />
    </section>
  );
}

/** 说清要他定什么，能点一下就办的直接给出来。事项里和简报里是同一份。 */
export function WaitingBody({
  matter,
  isBrief = false,
}: {
  readonly matter: Matter;
  /** 放在简报里：看不到事项的其他内容，要确认的摆在这里，也能点去事项。 */
  readonly isBrief?: boolean;
}) {
  const { actions, threads, chat, openMatter, waker } = useSupervisor();
  const run = useRun();
  const [isBusy, setBusy] = useState(false);
  const isThinking = useIsThinking(matter.id);
  const { waiting } = matter;
  if (!waiting) return null;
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
  const asking = matter.works.filter(({ status }) => status === "waiting");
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
    // 有建议的回答时，发送就在那句旁边；没有的在对话里回。
    question: null,
    session: null,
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
  // 点过建议那句的不再给；只是反问、说了别的，建议还留着。
  const suggested =
    waiting.reply && squash(waiting.said ?? "") !== squash(waiting.reply)
      ? waiting.reply
      : "";
  const reused = matter.works.flatMap(({ how, from }) =>
    how === "continue" && from ? [`「${from.title}」`] : [],
  );
  return (
    <>
      {waiting.kind === "session" && asking.length > 0 ? null : isBrief &&
        waiting.kind === "start" ? (
        // 要确认的就是目标和标准，摆在这里就能定，不用再点进去。
        <div>
          <Text>{matter.goal}</Text>
          <ul className="mt-1.5 flex list-disc flex-col gap-0.5 pl-4 text-ui-caption text-ink-soft [overflow-wrap:anywhere]">
            {matter.criteria.map(({ id, text }) => (
              <li key={id}>
                <CriterionText text={text} />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <Text>{waiting.text}</Text>
      )}
      {asking.map((work) => (
        <SessionAsk key={work.id} work={work} />
      ))}
      {waiting.kind === "start" && reused.length > 0 && (
        <p className="text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
          会接着用你的会话{reused.join("")}
        </p>
      )}
      {waiting.said && (
        <p className="text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
          你回过：{waiting.said}
        </p>
      )}
      {waiting.kind === "question" && suggested && (
        <Suggestion
          text={suggested}
          isBusy={isBusy}
          onSend={() => tell(suggested)}
          onEdit={() => {
            openMatter(matter.id);
            chat.fillIn(matter.id, suggested);
          }}
        />
      )}
      {waiting.kind === "question" && waiting.category && (
        <LetDecide category={waiting.category} question={waiting.text} />
      )}
      {(button || isBrief) && (
        <div className="flex items-center justify-end gap-1.5">
          {isBrief && (
            <>
              <span className="mr-auto text-ui-sm text-ink-mute tabular-nums">
                {timeText(waiting.at)}
              </span>
              <IconButton
                iconSize="compact"
                aria-label="打开这件事"
                data-hint="打开这件事"
                className={iconClass}
                onClick={() => openMatter(matter.id)}
              >
                <ArrowRightIcon className="ui-icon-14" />
              </IconButton>
            </>
          )}
          {button && (
            <ActionButton
              tone={waiting.isHeard ? "secondary" : "primary"}
              size="compact"
              disabled={isBusy || isThinking}
              onClick={button[1]}
            >
              {button[0]}
            </ActionButton>
          )}
        </div>
      )}
    </>
  );
}

/** 这类小事不想再被问的，就在它问的时候说。 */
function LetDecide({
  category,
  question,
}: {
  readonly category: string;
  readonly question: string;
}) {
  const { isAllowed, letDecide } = useRules();
  return isAllowed(category) ? (
    <p className="text-ui-sm text-ink-mute">「{category}」以后它自己定</p>
  ) : (
    <TextLink
      className="self-start text-ui-sm text-ink-mute"
      onClick={() => void letDecide(category, `它问过你：${question}`)}
    >
      「{category}」以后不用问我
    </TextLink>
  );
}

/** 标准写成「短句：细节」时，短句先看到，细节弱一些。 */
function CriterionText({ text }: { readonly text: string }) {
  const { lead, rest } = splitLead(text);
  return rest ? (
    <>
      {lead}
      <span className="text-ink-soft">：{rest}</span>
    </>
  ) : (
    text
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
  return (
    <section aria-label="目标">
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
    </section>
  );
}

const criterionList = "flex flex-col gap-1.5";
/** 做到的超过几条就收成一行，让没做到的先看到。 */
const doneRows = 5;

/** 做到哪了：没做到的在前面；做到的多了收起来；请用户验收时都摆出来。 */
function Criteria({ matter }: { readonly matter: Matter }) {
  const { criteria, waiting } = matter;
  if (!criteria.length) return null;
  const rows = (items: readonly Criterion[]) => (
    <ul className={criterionList}>
      {items.map((item) => (
        <CriterionRow key={item.id} matter={matter} item={item} />
      ))}
    </ul>
  );
  const done = criteria.filter(isProven);
  const left = criteria.filter((item) => !isProven(item));
  const count =
    matter.approved || done.length
      ? `${done.length}/${criteria.length}`
      : criteria.length;
  if (!isOpen(matter))
    return (
      <Fold label="完成标准" count={count}>
        {rows(criteria)}
      </Fold>
    );
  const isReview = waiting?.kind === "review";
  // 分给几个会话做的，按谁负责归在一起，不用一条条写是谁。
  const isShared =
    matter.approved !== undefined && matter.works.length > 1 && !isReview;
  const isFolded = done.length > doneRows && !isReview;
  return (
    <section aria-label="完成标准">
      <SectionTitle label="完成标准" count={count} />
      {isShared || isFolded ? (
        <div className="flex flex-col gap-3">
          {isShared
            ? shareOut(matter, left).map(({ key, label, items }) => (
                <div key={key} role="group" aria-label={label}>
                  <div className="mb-1 text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
                    {label}
                  </div>
                  {rows(items)}
                </div>
              ))
            : rows(left)}
          {isFolded ? (
            <Fold label="做到的" count={done.length}>
              {rows(done)}
            </Fold>
          ) : (
            done.length > 0 && rows(done)
          )}
        </div>
      ) : (
        rows(criteria)
      )}
    </section>
  );
}

/** 没做到的按谁负责分开：各自的、几个会话一起的、还没人负责的。 */
function shareOut(matter: Matter, left: readonly Criterion[]) {
  const groups = new Map<string, Criterion[]>();
  for (const item of left) {
    const owners = ownersOf(matter, item.id);
    // 还有人在做的，就不提已经结束的那几个。
    const open = owners.filter(({ status }) => status !== "closed");
    const key = (open.length ? open : owners).map(({ id }) => id).join();
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const labelOf = (key: string) => {
    const shown = matter.works.filter(({ id }) => key.split(",").includes(id));
    if (!shown.length)
      return unowned(matter).length ? "还没有会话负责" : "还没做到的";
    const all = matter.works.filter(({ status }) => status !== "closed");
    return shown.length > 1
      ? shown.length === all.length
        ? `${all.length} 个会话一起做`
        : `一起做：${shown.map(({ title }) => title).join("、")}`
      : [shown[0]!.title, workState(matter, shown[0]!)]
          .filter(Boolean)
          .join("，");
  };
  // 各自负责的按安排的先后，一起的和没人负责的放在后面。
  const order = (key: string) =>
    !key || key.includes(",")
      ? matter.works.length
      : matter.works.findIndex(({ id }) => id === key);
  return [...groups]
    .sort(([a], [b]) => order(a) - order(b))
    .map(([key, items]) => ({ key, label: labelOf(key), items }));
}

/**
 * 一条标准。做到了的、开始后还没核对的占一行，点开看全文和凭什么；
 * 没做到、只是会话自己说的，写全，并写出差在哪。
 */
function CriterionRow({
  matter,
  item,
}: {
  readonly matter: Matter;
  readonly item: Criterion;
}) {
  const [isShown, setShown] = useState(false);
  const { evidence, note, text } = item;
  const isDone = isProven(item);
  // 用户同意开始前要看全文；开始后还没核对到的，有个短句就够。
  const isPending =
    item.state === "open" &&
    matter.approved !== undefined &&
    splitLead(text).rest !== "";
  const canShow = isDone || isPending || evidence !== undefined;
  const isBrief = (isDone || isPending) && !isShown;
  return (
    <li className="flex items-start gap-2">
      <CriterionMark item={item} />
      <div className="min-w-0 flex-1 text-ui-caption text-ink [overflow-wrap:anywhere]">
        {canShow ? (
          <NavigationRow
            layout="compound"
            aria-expanded={isShown}
            data-hint={isShown ? undefined : isPending ? "看全文" : "看凭什么"}
            className={`w-full hover:text-ink ${isBrief && isDone ? "text-ink-soft" : ""}`}
            onClick={() => setShown(!isShown)}
          >
            <span className={isBrief ? "truncate" : "min-w-0"}>
              {isBrief ? splitLead(text).lead : <CriterionText text={text} />}
            </span>
          </NavigationRow>
        ) : (
          <span>
            <CriterionText text={text} />
          </span>
        )}
        {note && !isBrief && (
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

/** 还没定、可能让结果不一样的，没结束时摆出来。 */
function Unsure({ matter }: { readonly matter: Matter }) {
  if (!matter.unsure.length) return null;
  return (
    <section aria-label="还拿不准">
      <SectionTitle label="还拿不准" />
      <ul className="flex flex-col gap-1.5 text-ui-caption text-ink">
        {matter.unsure.map((text) => (
          <li key={text} className="flex items-start gap-2">
            <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
              <CircleHelpIcon className="ui-icon-14 text-ink-mute" />
            </span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 收起来的一栏：名称和条数占一行。 */
function Fold({
  label,
  count,
  note,
  children,
}: {
  readonly label: string;
  readonly count?: ReactNode;
  readonly note?: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={label} className="w-full">
      <Disclosure
        summary={
          <span className="text-ui-caption text-ink-soft">
            {label}
            {count !== undefined && (
              <span className="ml-1.5 text-ink-mute tabular-nums">{count}</span>
            )}
            {note && <span className="ml-2 text-ink-mute">{note}</span>}
          </span>
        }
      >
        <div className="pb-2">{children}</div>
      </Disclosure>
    </section>
  );
}

/** 出处多是用户自己说过的话，只留一行，想看再点开。 */
function Origin({ text }: { readonly text: string }) {
  const [isShown, setShown] = useState(false);
  return (
    <NavigationRow
      layout="compound"
      aria-expanded={isShown}
      className="mt-0.5 w-full text-ui-sm text-ink-mute hover:text-ink-soft"
      onClick={() => setShown(!isShown)}
    >
      <span className={isShown ? "min-w-0" : "truncate"}>{text}</span>
    </NavigationRow>
  );
}

function Changes({ matter }: { readonly matter: Matter }) {
  const changes = matter.changes.filter(({ isUndone }) => !isUndone);
  if (!changes.length) return null;
  return (
    <Fold label="改过的要求" count={changes.length}>
      <ul className="flex flex-col gap-1.5">
        {[...changes].reverse().map((change, index) => (
          <ChangeRow
            key={change.id}
            matter={matter}
            change={change}
            canUndo={index === 0 && isOpen(matter)}
          />
        ))}
      </ul>
    </Fold>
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
        className="min-w-0 flex-1 [&>summary]:max-w-full"
        summary={
          <span className="min-w-0 truncate text-ui-sm text-ink-soft">
            {timeText(change.at)} {change.basis}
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
  // 结束之后，没轮到做的安排不再摆出来。
  const works = isOpen(matter)
    ? matter.works
    : matter.works.filter(({ session, run }) => session || run);
  if (!works.length) return null;
  const rows = (
    <ul className="flex flex-col gap-3">
      {works.map((work) => (
        <WorkRow key={work.id} matter={matter} work={work} />
      ))}
    </ul>
  );
  return matter.approved || !isOpen(matter) ? (
    <Fold label={isOpen(matter) ? "执行会话" : "谁做的"} count={works.length}>
      {rows}
    </Fold>
  ) : (
    <section aria-label="打算怎么做">
      <SectionTitle
        label="打算怎么做"
        count={works.length > 1 ? works.length : undefined}
      />
      {rows}
    </section>
  );
}

/** 到哪了：在等别的先做完的写明等谁；结束了的不写。 */
function workState(matter: Matter, work: Work): string {
  const after = work.after
    .map((id) => matter.works.find((other) => other.id === id))
    .filter((other) => other && other.status !== "closed")
    .map((other) => `「${other!.title}」`)
    .join("");
  return work.status === "planned"
    ? after
      ? `等${after}做完`
      : "还没开始"
    : work.status === "closed"
      ? ""
      : work.status === "running"
        ? ""
        : workStatusLabels[work.status];
}

function WorkMark({ status }: { readonly status: Work["status"] }) {
  return (
    <span
      role="img"
      aria-label={workStatusLabels[status]}
      className="mt-0.5 flex size-4 shrink-0 items-center justify-center"
      {...hintTooltipProps(workStatusLabels[status])}
    >
      {status === "running" ? (
        <Spinner className="ui-icon-12 text-ink-mute" />
      ) : status === "closed" ? (
        <CheckIcon className="ui-icon-14 text-ok-ink" />
      ) : status === "failed" ? (
        <XIcon className="ui-icon-14 text-danger-ink" />
      ) : (
        <StatusDot tone={status === "waiting" ? "warn" : "neutral"} />
      )}
    </span>
  );
}

/** 一项一行：谁在做、在哪个项目、到哪了。结束了的只留名称，结论点开看。 */
function WorkRow({
  matter,
  work,
}: {
  readonly matter: Matter;
  readonly work: Work;
}) {
  const { runner, openSession, matters } = useSupervisor();
  const run = useRun();
  const [isShown, setShown] = useState(false);
  const isActive = work.status === "running" || work.status === "waiting";
  const isDone = work.status === "closed";
  const { session } = work;
  const state = workState(matter, work);
  const isReused = work.how !== "new";
  const canShow = Boolean((isDone && work.note) || isReused || work.reason);
  const detail = isDone ? "" : work.note;
  return (
    <li className="flex items-start gap-2">
      <WorkMark status={work.status} />
      <div className="min-w-0 flex-1">
        {canShow ? (
          <NavigationRow
            layout="compound"
            aria-expanded={isShown}
            className="w-full text-ui-caption text-ink [overflow-wrap:anywhere]"
            onClick={() => setShown(!isShown)}
          >
            <span className="min-w-0">{work.title}</span>
          </NavigationRow>
        ) : (
          <div className="text-ui-caption text-ink [overflow-wrap:anywhere]">
            {work.title}
          </div>
        )}
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-ui-sm text-ink-mute">
          <ProjectTag path={work.project} />
          {state && (
            <span className="min-w-0 [overflow-wrap:anywhere]">{state}</span>
          )}
          {/* 要用到用户自己的会话，开始之前就写出来。 */}
          {work.status === "planned" && isReused && (
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {howText(work)}
            </span>
          )}
        </div>
        {detail && (
          <p className="mt-0.5 line-clamp-2 text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
            <MarkdownLine text={detail} />
          </p>
        )}
        {isShown && (
          <div className="mt-1 flex flex-col gap-1 text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
            {isDone && work.note && <p>{work.note}</p>}
            {(isReused || work.reason) && (
              <p className="text-ink-mute">
                {[isReused && howText(work), work.reason]
                  .filter(Boolean)
                  .join("，")}
              </p>
            )}
          </div>
        )}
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
    </li>
  );
}

/** 定过什么：用户定的，和 Supervisor 替他定的。 */
function Decisions({ matter }: { readonly matter: Matter }) {
  const { ledger, threads, chat } = useSupervisor();
  const run = useRun();
  const records = useStore(ledger.store, (state) => state.records);
  const own = records.filter(
    (record) => record.trigger?.matterId === matter.id && isOwnChoice(record),
  );
  if (!matter.decisions.length && !own.length) return null;
  return (
    <Fold
      label="定过的"
      count={matter.decisions.length + own.length}
      note={own.length ? `${own.length} 条替你定的` : ""}
    >
      <ul className="flex flex-col gap-2 text-ui-caption text-ink">
        {matter.decisions.map((item) => (
          <li key={item.id} className="[overflow-wrap:anywhere]">
            {item.text}
            <Origin text={item.basis} />
          </li>
        ))}
        {own.map((record) => (
          <li key={record.id} className="group flex items-start gap-2">
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <Badge compact>替你定的</Badge>{" "}
              <MarkdownLine
                text={decisionContent(record).text || record.title}
              />
              {record.basis && <Origin text={record.basis} />}
            </div>
            <AskNextTime record={record} />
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
                      `你替我定的「${decisionContent(record).text.slice(0, 40)}」不对，应该`,
                    );
                }}
              >
                <PencilIcon className="ui-icon-14" />
              </IconButton>
            )}
          </li>
        ))}
      </ul>
    </Fold>
  );
}

/** 读过、用上了哪些会话，各自说明了什么。 */
function Sources({ matter }: { readonly matter: Matter }) {
  const { openSource } = useSupervisor();
  const run = useRun();
  if (!matter.sources.length) return null;
  return (
    <Fold label="依据的会话" count={matter.sources.length}>
      <ul className="flex flex-col gap-2 text-ui-caption text-ink">
        {matter.sources.map(({ session, said, isOwn }) => (
          <li key={session.sessionId} className="[overflow-wrap:anywhere]">
            {said}
            <p className="mt-0.5 text-ui-sm text-ink-mute">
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
      </ul>
    </Fold>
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
    <Fold label="经过">
      <>
        <ol className="flex flex-col gap-1.5 text-ui-sm text-ink-soft">
          {[...matter.trace].reverse().map((entry, index) => (
            <li key={index} className="flex gap-2">
              <span className="shrink-0 text-ink-mute tabular-nums">
                {timeText(entry.at)}
              </span>
              <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">
                {names[entry.by]}
                <MarkdownLine text={entry.text} />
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
      </>
    </Fold>
  );
}
