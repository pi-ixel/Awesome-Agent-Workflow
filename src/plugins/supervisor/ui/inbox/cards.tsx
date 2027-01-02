/** 汇报箱里的一张张卡片：写明是谁的、哪件事、要他定什么，不翻会话也能直接拍板。 */
import { useEffect, useState, type ReactNode } from "react";
import { MarkdownView } from "../../../../shared/ui/MarkdownView.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { ActionButton, Badge } from "../../../../shared/ui/controls.tsx";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
} from "../../../../shared/ui/icons.tsx";
import { composerFieldClass } from "../../../../shared/ui/inputStyles.ts";
import type { TaskRun } from "../../../scheduledTasks/service.ts";
import {
  choicesOf,
  permissionText,
  type Permission,
} from "../../ledger/ledger.ts";
import { noResultNote } from "../../matters/migrate.ts";
import {
  progressOf,
  projectOf,
  waitingLabel,
  type Matter,
  type WaitingDeliverable,
  type WaitingKind,
  type WaitingOption,
} from "../../matters/model.ts";
import { SessionAction, useStopped } from "../Asks.tsx";
import { TrialNote } from "../bots/TrialCare.tsx";
import { BotFace } from "../fox/BotFace.tsx";
import {
  iconClass,
  MarkdownLine,
  MatterReferences,
  ProjectTag,
  withName,
} from "../parts.tsx";
import {
  timeText,
  useBot,
  useGo,
  useRun,
  useSupervisor,
} from "../supervisorHooks.ts";
import {
  AttentionBlock,
  CheckedBlock,
  CriteriaChecksBlock,
  DeliverablesBlock,
  StartPlanBlock,
} from "./briefs.tsx";
import { kindLabels, type InboxItem } from "./items.ts";

type CardTone = "warn" | "danger" | "info" | "neutral";

const cardAccentClass: Readonly<Record<CardTone, string>> = {
  warn: "border-l-2 border-l-warn-line",
  danger: "border-l-2 border-l-danger-line",
  info: "border-l-2 border-l-info-line",
  neutral: "border-l-2 border-l-line-strong",
};

/** 展开还是收着；收着时只留要他定的那句话。 */
export interface CardFold {
  readonly isOpen: boolean;
  readonly onToggle: () => void;
  /** 上一件处理完、自动轮到它的。 */
  readonly isNext: boolean;
}

const restMs = 400;

/** 自动展开的正好停在鼠标下面，按钮先等一下再能点，免得连点两下误批了它。 */
function Actions({
  isNext,
  children,
}: {
  readonly isNext: boolean;
  readonly children: ReactNode;
}) {
  const [isResting, setResting] = useState(isNext);
  useEffect(() => {
    if (!isResting) return;
    const timer = setTimeout(() => setResting(false), restMs);
    return () => clearTimeout(timer);
  }, [isResting]);
  return (
    <div inert={isResting} className="flex flex-wrap items-center gap-2 pt-1">
      {children}
    </div>
  );
}

/** 是谁的，点了去和它说话。 */
function Who({ botId }: { readonly botId: string }) {
  const bot = useBot(botId);
  const go = useGo();
  return (
    <NavigationRow
      layout="compound"
      data-hint={withName("对", bot.name, "说")}
      className="flex-none! items-center gap-1.5 rounded-pill! py-0.5 pr-2 pl-0.5 text-ui-base font-medium text-ink hover:bg-surface-hover"
      onClick={() => go.thread(bot.id)}
    >
      <BotFace look={bot.look} size="small" />
      {bot.name}
    </NavigationRow>
  );
}

function InboxCard({
  botId,
  tone,
  label,
  project,
  at,
  title,
  ask,
  fold,
  children,
  actions,
}: {
  readonly botId: string;
  readonly tone: CardTone;
  readonly label: string;
  readonly project?: ReactNode;
  readonly at: number;
  readonly title: string;
  /** 要他定的那句话。 */
  readonly ask: string;
  readonly fold: CardFold;
  readonly children: ReactNode;
  readonly actions: ReactNode;
}) {
  const bot = useBot(botId);
  const tags = (
    <>
      <Badge tone={tone}>{label}</Badge>
      {project}
    </>
  );
  const time = (
    <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
      {timeText(at)}
    </span>
  );
  if (!fold.isOpen)
    return (
      <article
        className={`rounded-popover border border-line bg-surface transition-colors hover:border-line-strong ${cardAccentClass[tone]}`}
      >
        <NavigationRow
          layout="compound"
          aria-expanded={false}
          className="w-full flex-col items-stretch gap-1.5 rounded-popover! px-5 py-3"
          onClick={fold.onToggle}
        >
          <span className="flex items-center gap-2">
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span className="-ml-0.5 flex items-center gap-1.5 pr-2 text-ui-base font-medium text-ink">
                <BotFace look={bot.look} size="small" />
                {bot.name}
              </span>
              {tags}
            </span>
            {time}
            <ChevronDownIcon className="ui-icon-14 shrink-0 text-ink-mute" />
          </span>
          <span className="flex min-w-0 items-baseline gap-2.5">
            <span className="max-w-[60%] shrink-0 truncate text-ui-base font-semibold text-ink">
              {title}
            </span>
            <span className="min-w-0 flex-1 truncate text-ui-caption text-ink-soft">
              <MarkdownLine text={ask} />
            </span>
          </span>
        </NavigationRow>
      </article>
    );
  return (
    <article
      className={`@container/card flex flex-col gap-3 rounded-popover border border-line bg-surface px-5 py-4 transition-colors hover:border-line-strong ${cardAccentClass[tone]}`}
    >
      <div className="flex items-center gap-2">
        <div className="-ml-1 flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Who botId={botId} />
          {tags}
        </div>
        {time}
        <IconButton
          iconSize="compact"
          aria-label={`收起 ${title}`}
          aria-expanded
          data-hint="收起"
          className={`-mr-1.5 ${iconClass}`}
          onClick={fold.onToggle}
        >
          <ChevronDownIcon className="ui-icon-14 rotate-180" />
        </IconButton>
      </div>
      <h4 className="text-ui-base leading-snug font-semibold text-ink [overflow-wrap:anywhere]">
        {title}
      </h4>
      <div className="flex flex-col gap-3 text-ui-caption leading-relaxed text-ink-soft">
        {children}
      </div>
      <Actions isNext={fold.isNext}>{actions}</Actions>
    </article>
  );
}

const OpenMatter = ({ id }: { readonly id: string }) => {
  const { openMatter } = useSupervisor();
  return (
    <ActionButton
      tone="ghost"
      size="compact"
      className="ml-auto"
      trailingIcon={<ArrowRightIcon className="ui-icon-12" />}
      onClick={() => openMatter(id)}
    >
      进事项对话
    </ActionButton>
  );
};

/** 一次只点一下：没办完之前按钮不能再点。 */
function useOnce() {
  const run = useRun();
  const [isBusy, setBusy] = useState(false);
  return {
    isBusy,
    once: (operation: Promise<unknown>) => {
      setBusy(true);
      return run(operation).finally(() => setBusy(false));
    },
  };
}

const choiceTones = {
  once: "primary",
  always: "secondary",
  deny: "ghost",
} as const;

/** 它要亲自动手之前的申请。 */
export function PermissionCard({
  item,
  botId,
  fold,
}: {
  readonly item: Permission;
  readonly botId: string;
  readonly fold: CardFold;
}) {
  const { decide, threads, matters } = useSupervisor();
  const { isBusy, once } = useOnce();
  const threadId = item.sessionId
    ? threads.threadOf(item.sessionId)
    : undefined;
  const matter = threadId ? matters.get(threadId) : undefined;
  return (
    <InboxCard
      botId={botId}
      tone="warn"
      label="待授权"
      project={
        item.project ? (
          <ProjectTag path={item.project} />
        ) : (
          <span className="text-ui-sm text-ink-mute">不限项目</span>
        )
      }
      at={item.askedAt}
      title={permissionText(item)}
      ask={item.reason}
      fold={fold}
      actions={
        <>
          {choicesOf(item).map(({ choice, label }) => (
            <ActionButton
              key={choice}
              tone={choiceTones[choice]}
              size="compact"
              disabled={isBusy}
              onClick={() => void once(decide(item.id, choice))}
            >
              {label}
            </ActionButton>
          ))}
          {matter && <OpenMatter id={matter.id} />}
        </>
      }
    >
      <p className="text-ink [overflow-wrap:anywhere]">{item.reason}</p>
    </InboxCard>
  );
}

const toneOf = (kind: WaitingKind): CardTone =>
  kind === "failed" ? "danger" : kind === "start" ? "info" : "warn";
/** 要他拿主意的几种：能直接回一句，也能先放着。 */
const isQuestion = (kind: WaitingKind) =>
  kind === "question" || kind === "failed" || kind === "limit";

/** 收着时的一句：标题上已经写了是哪件，不再重复。 */
function shortAsk(
  { waiting, goal }: Matter,
  kind: WaitingKind,
  request: ReturnType<typeof useStopped>["request"],
): string {
  if (kind === "session") {
    if (!request) return "停下来在等你处理";
    return `${request.kind === "permission" ? "需要你确认放行" : "在问"}：${request.text}`;
  }
  const said = waiting?.text === noResultNote ? "" : (waiting?.text ?? "");
  const text =
    kind === "start" && goal
      ? `目标：${goal}`
      : said || waiting?.result || "需要你确认下一步怎么推进";
  return text.replaceAll(/\[\[|\]\]/g, "").trim();
}

/** 一件事在等他定：要定什么、凭什么、能怎么选都摊开写。 */
export function MatterAskCard({
  matter,
  botId,
  fold,
}: {
  readonly matter: Matter;
  readonly botId: string;
  readonly fold: CardFold;
}) {
  const { actions, threads } = useSupervisor();
  const { isBusy, once } = useOnce();
  const [isReplying, setReplying] = useState(false);
  const project = projectOf(matter);
  const { isOwn, request } = useStopped(matter);
  const { waiting } = matter;
  // 自己的对话停在授权上，先处理它才能接着往下。
  const kind: WaitingKind = isOwn ? "session" : (waiting?.kind ?? "session");
  const options = isQuestion(kind) ? (waiting?.options ?? []) : [];
  const canApprove =
    kind === "start" &&
    Boolean(matter.goal) &&
    matter.criteria.length > 0 &&
    matter.works.length > 0;

  /** 回复直接进这件事自己的对话。 */
  const reply = (text: string) =>
    void once(
      threads
        .ensure(matter.id, matter.title)
        .then(() => threads.tell(matter.id, text)),
    ).then((isSent) => {
      if (isSent) setReplying(false);
    });
  const replyButton = (label: string, isMain = false) => (
    <ActionButton
      tone={isMain ? "primary" : "secondary"}
      size="compact"
      disabled={isBusy}
      onClick={() => setReplying(!isReplying)}
    >
      {isReplying ? "收起回复" : label}
    </ActionButton>
  );

  return (
    <InboxCard
      botId={botId}
      tone={toneOf(kind)}
      label={waitingLabel(kind)}
      project={project ? <ProjectTag path={project} /> : undefined}
      at={waiting?.at ?? matter.updatedAt}
      title={matter.title}
      ask={shortAsk(matter, kind, request)}
      fold={fold}
      actions={
        <>
          {kind === "review" && (
            <>
              <ActionButton
                tone="primary"
                size="compact"
                disabled={isBusy}
                leadingIcon={<CheckIcon className="ui-icon-12" />}
                onClick={() =>
                  void once(
                    actions.finish(
                      matter.id,
                      "completed",
                      waiting?.result ?? "",
                      "user",
                    ),
                  )
                }
              >
                没问题，收尾
              </ActionButton>
              {replyButton("提修改意见")}
            </>
          )}
          {kind === "start" && (
            <>
              {canApprove && (
                <ActionButton
                  tone="primary"
                  size="compact"
                  disabled={isBusy}
                  onClick={() =>
                    void once(actions.approve(matter.id, "在汇报箱确认开始"))
                  }
                >
                  确认开始
                </ActionButton>
              )}
              {replyButton("补充要求", !canApprove)}
            </>
          )}
          {kind === "session" && <SessionAction matter={matter} />}
          {isQuestion(kind) && (
            <>
              {replyButton(
                options.length ? "另写要求" : "回复",
                !options.length,
              )}
              <ActionButton
                tone="ghost"
                size="compact"
                disabled={isBusy}
                onClick={() => void once(actions.shelve(matter.id, "先放着"))}
              >
                先放着
              </ActionButton>
            </>
          )}
          <OpenMatter id={matter.id} />
        </>
      }
    >
      <Brief matter={matter} kind={kind} botId={botId} />
      {options.length > 0 && (
        <Options
          options={options}
          isBusy={isBusy}
          onChoose={(label) => reply(`采用「${label}」，按这个方案继续做。`)}
        />
      )}
      {isReplying && (
        <ReplyLine label={matter.title} isBusy={isBusy} onSend={reply} />
      )}
    </InboxCard>
  );
}

/** 卡片的正文：不同的等法要看的东西不一样。 */
function Brief({
  matter,
  kind,
  botId,
}: {
  readonly matter: Matter;
  readonly kind: WaitingKind;
  readonly botId: string;
}) {
  const { isOwn, work, request } = useStopped(matter);
  const bot = useBot(botId);
  const { waiting } = matter;
  const { done, total } = progressOf(matter);
  const notes = [
    ...(waiting?.attention ? [waiting.attention] : []),
    ...matter.unsure,
  ];
  const attention = notes.length > 0 && <AttentionBlock notes={notes} />;
  const checks = total > 0 && (
    <CriteriaChecksBlock criteria={matter.criteria} done={done} total={total} />
  );
  const written = (text: string) => (
    // 说的就是标题上那件，只写名称；提到别的事项才能点开。
    <MatterReferences about={matter} currentId={matter.id}>
      <MarkdownView text={text} size="compact" />
    </MatterReferences>
  );
  if (kind === "session") {
    const who = isOwn ? bot.name : `执行会话${work ? `「${work.title}」` : ""}`;
    return request?.kind === "permission" ? (
      <>
        <p className="text-ink [overflow-wrap:anywhere]">
          {withName("", who, "停在这一步，需要你确认放行：")}
        </p>
        <code className="block overflow-x-auto rounded-control border border-line bg-base px-3 py-2 font-mono text-ui-sm text-ink">
          {request.text}
        </code>
        {!isOwn && work?.note && (
          <p className="text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
            当前进展：{work.note}
          </p>
        )}
      </>
    ) : (
      <p className="text-ink [overflow-wrap:anywhere]">
        {withName(
          "",
          who,
          request ? `在问：${request.text}` : "停下来在等你处理。",
        )}
      </p>
    );
  }
  if (kind === "start")
    return (
      <>
        {waiting?.text && (
          <p className="text-ink [overflow-wrap:anywhere]">{waiting.text}</p>
        )}
        <StartPlanBlock matter={matter} />
        {attention}
      </>
    );
  const deliverables: readonly WaitingDeliverable[] = waiting?.deliverables
    ?.length
    ? waiting.deliverables
    : kind === "review"
      ? matter.works
          .filter(({ note }) => Boolean(note.trim()))
          .map(({ title, note }) => ({ target: title, detail: note }))
      : [];
  const changes = deliverables.length > 0 && (
    <DeliverablesBlock items={deliverables} />
  );
  if (kind !== "review")
    return (
      <>
        <div className="text-ink">
          {written(waiting?.text || "需要你确认下一步怎么推进。")}
        </div>
        {changes}
        {kind !== "question" && checks}
        {attention}
      </>
    );
  const result = waiting?.result?.trim() ?? "";
  const asked =
    waiting?.text && waiting.text !== noResultNote ? waiting.text.trim() : "";
  return (
    <>
      <div className="flex flex-col gap-1.5 text-ink">
        {written(result || asked || "执行会话已停下，确认没问题即可收尾。")}
        {asked && result && asked !== result && written(asked)}
      </div>
      {changes}
      {waiting?.checked && <CheckedBlock text={waiting.checked} />}
      {checks}
      {attention}
      <TrialNote bot={bot} />
    </>
  );
}

/** 几种做法并排列着，点哪个就用哪个。 */
function Options({
  options,
  isBusy,
  onChoose,
}: {
  readonly options: readonly WaitingOption[];
  readonly isBusy: boolean;
  readonly onChoose: (label: string) => void;
}) {
  return (
    <ul aria-label="可选的做法" className="flex flex-col gap-2">
      {options.map((option) => (
        <li key={option.label}>
          <NavigationRow
            layout="compound"
            disabled={isBusy}
            data-hint="用这个"
            className={`w-full flex-col gap-1 border bg-base px-3.5 py-2.5 enabled:hover:border-skill-reference-lilac ${option.recommended ? "border-line-strong" : "border-line"}`}
            onClick={() => onChoose(option.label)}
          >
            <span className="flex items-center gap-2 text-ui-caption font-medium text-ink">
              <span className="[overflow-wrap:anywhere]">{option.label}</span>
              {option.recommended && (
                <Badge tone="ok" compact>
                  推荐
                </Badge>
              )}
            </span>
            <span className="text-ui-sm leading-relaxed text-ink-soft [overflow-wrap:anywhere]">
              {option.detail}
            </span>
          </NavigationRow>
        </li>
      ))}
    </ul>
  );
}

/** 定时任务刚交来的汇报。 */
export function ReportCard({
  item,
  name,
  botId,
  fold,
}: {
  readonly fold: CardFold;
  readonly item: TaskRun;
  readonly name: string;
  readonly botId: string;
}) {
  const { scheduledTasks, openRunChat, chat, place } = useSupervisor();
  const run = useRun();
  const go = useGo();
  const bot = useBot(botId);
  const isDone = item.status === "success";
  const preview =
    item.result ||
    item.error ||
    (item.status === "waiting"
      ? "停在一次授权上，打开对话处理。"
      : item.status === "running"
        ? "正在运行。"
        : "结果在对话里。");
  const markRead = () =>
    scheduledTasks
      .openRunDetails(item.id)
      .then(() => scheduledTasks.closeRunDetails());
  return (
    <InboxCard
      botId={botId}
      tone={isDone ? "info" : "warn"}
      label={
        isDone
          ? kindLabels.report
          : item.status === "waiting"
            ? "定时任务 · 待授权"
            : "定时任务 · 没做成"
      }
      at={item.at}
      title={name}
      ask={preview}
      fold={fold}
      actions={
        <>
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() => void run(place.openRun(item.id))}
          >
            查看详情
          </ActionButton>
          {item.unread && (
            <ActionButton
              tone="ghost"
              size="compact"
              onClick={() => void run(markRead())}
            >
              已读
            </ActionButton>
          )}
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => {
              void run(markRead());
              go.thread(bot.id);
              chat.fillIn(bot.id, `关于刚才「${name}」的汇报，`);
            }}
          >
            {withName("和", bot.name, "聊")}
          </ActionButton>
          {item.session && (
            <ActionButton
              tone="ghost"
              size="compact"
              className="ml-auto"
              trailingIcon={<ArrowRightIcon className="ui-icon-12" />}
              onClick={() => void run(openRunChat(item))}
            >
              打开对话
            </ActionButton>
          )}
        </>
      }
    >
      <p className="line-clamp-3 [overflow-wrap:anywhere]">
        <MarkdownLine text={preview} />
      </p>
      {isDone && <TrialNote bot={bot} />}
    </InboxCard>
  );
}

/** 处理过的：谁、什么事、当时怎么回的。点了还能去看。 */
export function DoneRow({
  item,
}: {
  readonly item: Extract<InboxItem, { type: "done" }>;
}) {
  const { openMatter, place } = useSupervisor();
  const run = useRun();
  const { matterId, run: report } = item;
  const open = matterId
    ? () => openMatter(matterId)
    : report
      ? () => void run(place.openRun(report.id))
      : undefined;
  return (
    <div className="flex min-h-11 items-center gap-2.5 rounded-popover border border-line px-3 text-ui-base">
      <Who botId={item.botId} />
      <NavigationRow
        layout="compound"
        disabled={!open}
        className="min-h-10 items-center gap-2.5 text-ink-soft enabled:hover:text-ink disabled:cursor-default! disabled:opacity-100!"
        onClick={open}
      >
        <span className="min-w-0 flex-1 truncate">
          <MarkdownLine text={item.title} />
        </span>
        <span
          data-hint={item.result}
          className="flex max-w-[45%] min-w-0 shrink-0 items-center gap-1 text-ui-sm text-ink-mute"
        >
          <CheckIcon className="ui-icon-12 shrink-0 text-ok-ink" />
          <span className="truncate">
            <MarkdownLine text={item.result} />
          </span>
        </span>
      </NavigationRow>
      <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
        {timeText(item.at)}
      </span>
    </div>
  );
}

function ReplyLine({
  label,
  isBusy,
  onSend,
}: {
  readonly label: string;
  readonly isBusy: boolean;
  readonly onSend: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  return (
    <form
      className="flex min-h-10 items-center gap-1.5 rounded-popover border border-line-strong bg-base py-1 pr-1.5 pl-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim() && !isBusy) onSend(draft.trim());
      }}
    >
      <input
        autoFocus
        aria-label={`回复 ${label}`}
        placeholder={`回复「${label}」`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        className={`${composerFieldClass} flex-1`}
      />
      <ActionButton
        type="submit"
        tone="primary"
        size="compact"
        disabled={isBusy || !draft.trim()}
      >
        发送
      </ActionButton>
    </form>
  );
}
