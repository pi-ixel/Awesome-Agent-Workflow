/**
 * 独立汇报箱：集中呈现决策就绪的事项简报（待授权、待验收、待决策、待确认）与定时汇报，
 * 不侵入主会话信息流；回复直接落入对应事项的独立对话。
 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { ActionButton, Badge } from "../../../shared/ui/controls.tsx";
import {
  ArrowRightIcon,
  CheckIcon,
  CircleHelpIcon,
  InboxIcon,
  TriangleAlertIcon,
} from "../../../shared/ui/icons.tsx";
import { composerFieldClass } from "../../../shared/ui/inputStyles.ts";
import type { TaskRun } from "../../scheduledTasks/service.ts";
import { permissionText, type Permission } from "../ledger/ledger.ts";
import { noResultNote } from "../matters/migrate.ts";
import {
  howText,
  isProven,
  progressOf,
  projectOf,
  waitingLabel,
  type Criterion,
  type Matter,
  type WaitingDeliverable,
  type WaitingKind,
  type WaitingOption,
} from "../matters/model.ts";
import { mainThread } from "../threads/threads.ts";
import { SessionAction, useWaitingWork } from "./Asks.tsx";
import { SupervisorPortrait } from "./fox/SupervisorPortrait.tsx";
import { MarkdownLine, MatterReferences, ProjectTag } from "./parts.tsx";
import {
  timeText,
  useInboxSummary,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

type InboxFilter = "all" | "actions" | "reports";

export function InboxView() {
  const { view, openThread } = useSupervisor();
  const pageError = useStore(view, (state) => state.error);
  const {
    tasks,
    pendingPermissions,
    asks,
    freshRuns,
    unreadRunCount,
    actionCount,
    otherOpenCount,
  } = useInboxSummary();
  const [filter, setFilter] = useState<InboxFilter>("all");
  const reportCount = freshRuns.length;
  const shownActions = filter !== "reports" ? actionCount : 0;
  const shownReports = filter !== "actions" ? reportCount : 0;
  const hasVisible = shownActions + shownReports > 0;
  const summary =
    actionCount > 0 && unreadRunCount > 0
      ? `${actionCount} 项待处理，${unreadRunCount} 份定时汇报未读`
      : actionCount > 0
        ? `${actionCount} 项待处理`
        : unreadRunCount > 0
          ? `${unreadRunCount} 份定时汇报未读`
          : "全部已处理";

  return (
    <section
      aria-label="汇报箱"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-base"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line bg-surface/40 px-6 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <SupervisorPortrait
            pose={actionCount > 0 ? "consult" : "settled"}
            size="inbox"
          />
          <div className="min-w-0">
            <h2 className="text-ui-base font-semibold text-ink">汇报箱</h2>
            <p className="truncate text-ui-caption text-ink-mute">{summary}</p>
          </div>
        </div>
        <SegmentedControl
          groupLabel="筛选汇报"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: `全部 ${actionCount + reportCount}` },
            { value: "actions", label: `待处理 ${actionCount}` },
            { value: "reports", label: `定时汇报 ${reportCount}` },
          ]}
        />
      </header>
      {pageError && (
        <Callout
          tone="danger"
          title={pageError}
          className="mx-6 mt-4 shrink-0"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      {hasVisible ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6">
            {filter !== "reports" &&
              pendingPermissions.map((item) => (
                <PermissionCard key={item.id} item={item} />
              ))}
            {filter !== "reports" &&
              asks.map((matter) => (
                <MatterAskCard key={matter.id} matter={matter} />
              ))}
            {filter !== "actions" &&
              freshRuns.map((item) => (
                <ReportCard
                  key={item.id}
                  item={item}
                  name={
                    tasks.find(({ id }) => id === item.taskId)?.name ??
                    "定时汇报"
                  }
                />
              ))}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
          <SupervisorPortrait
            pose={otherOpenCount > 0 ? "settled" : "ready"}
            size="settings"
          />
          <div className="flex flex-col gap-1">
            <p className="text-ui-base font-semibold text-ink">
              {filter === "all" ? "汇报箱已清空" : "该分类下没有待处理项"}
            </p>
            <p className="text-ui-caption text-ink-mute">
              {filter !== "all"
                ? "切回「全部」可查看其余汇报。"
                : "当前没有待处理的事项或汇报，有新想法可以去主对话说。"}
            </p>
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            {filter !== "all" ? (
              <ActionButton
                tone="secondary"
                size="compact"
                onClick={() => setFilter("all")}
              >
                查看全部
              </ActionButton>
            ) : (
              <ActionButton
                tone="secondary"
                size="compact"
                leadingIcon={<InboxIcon className="ui-icon-14" />}
                onClick={() => openThread(mainThread)}
              >
                去主对话
              </ActionButton>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

type CardTone = "warn" | "danger" | "info" | "neutral";

const cardAccentClass: Readonly<Record<CardTone, string>> = {
  warn: "border-l-2 border-l-warn-line",
  danger: "border-l-2 border-l-danger-line",
  info: "border-l-2 border-l-info-line",
  neutral: "border-l-2 border-l-line-strong",
};

function InboxCard({
  tone,
  badge,
  meta,
  time,
  title,
  subtitle,
  children,
  actions,
}: {
  readonly tone: CardTone;
  readonly badge: ReactNode;
  readonly meta?: ReactNode;
  readonly time?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly children: ReactNode;
  readonly actions: ReactNode;
}) {
  return (
    <article
      className={`flex flex-col gap-3 rounded-popover border border-line bg-surface px-5 py-4 transition-colors hover:border-line-strong ${cardAccentClass[tone]}`}
    >
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {badge}
          {meta}
        </div>
        {time && (
          <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
            {time}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="text-ui-base leading-snug font-semibold text-ink [overflow-wrap:anywhere]">
          {title}
        </h3>
        {subtitle && (
          <p className="text-ui-sm leading-relaxed text-ink-mute [overflow-wrap:anywhere]">
            {subtitle}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-3 text-ui-caption leading-relaxed text-ink-soft">
        {children}
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-1">{actions}</div>
    </article>
  );
}

/** Supervisor 自身动手前的许可申请。 */
function PermissionCard({ item }: { readonly item: Permission }) {
  const { decide, threads, matters, openMatter } = useSupervisor();
  const run = useRun();
  const [busy, setBusy] = useState(false);
  const threadId = item.sessionId
    ? threads.threadOf(item.sessionId)
    : undefined;
  const linkedMatter = threadId ? matters.get(threadId) : undefined;
  const choose = (choice: "once" | "always" | "deny") => {
    setBusy(true);
    void run(decide(item.id, choice)).finally(() => setBusy(false));
  };
  return (
    <InboxCard
      tone="warn"
      badge={<Badge tone="warn">待授权</Badge>}
      meta={
        item.project ? (
          <ProjectTag path={item.project} />
        ) : (
          <span className="text-ui-sm text-ink-mute">不限项目</span>
        )
      }
      time={timeText(item.askedAt)}
      title={permissionText(item)}
      actions={
        <>
          <ActionButton
            tone="primary"
            size="compact"
            disabled={busy}
            onClick={() => choose("once")}
          >
            允许一次
          </ActionButton>
          <ActionButton
            tone="secondary"
            size="compact"
            disabled={busy}
            onClick={() => choose("always")}
          >
            一直允许
          </ActionButton>
          <ActionButton
            tone="ghost"
            size="compact"
            disabled={busy}
            onClick={() => choose("deny")}
          >
            拒绝
          </ActionButton>
          {linkedMatter && (
            <ActionButton
              tone="ghost"
              size="compact"
              className="ml-auto"
              trailingIcon={<ArrowRightIcon className="ui-icon-12" />}
              onClick={() => openMatter(linkedMatter.id)}
            >
              进事项对话
            </ActionButton>
          )}
        </>
      }
    >
      <p className="text-ink [overflow-wrap:anywhere]">{item.reason}</p>
    </InboxCard>
  );
}

const badgeToneOf = (kind: WaitingKind): CardTone =>
  kind === "failed" ? "danger" : kind === "start" ? "info" : "warn";

/** 一条决策就绪的事项简报卡片：对照原目标、摊开改动/核验证据/方案对比，不翻会话也能直接拍板。 */
function MatterAskCard({ matter }: { readonly matter: Matter }) {
  const { actions, threads, openMatter } = useSupervisor();
  const run = useRun();
  const { request } = useWaitingWork(matter);
  const [isReplying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const project = projectOf(matter);
  const waiting = matter.waiting;
  const kind: WaitingKind = waiting?.kind ?? "session";
  const tone = badgeToneOf(kind);
  const { done, total } = progressOf(matter);
  const options = waiting?.options ?? [];
  const deliverables: readonly WaitingDeliverable[] = waiting?.deliverables
    ?.length
    ? waiting.deliverables
    : kind === "review"
      ? matter.works
          .filter(({ note }) => Boolean(note.trim()))
          .map(({ title, note }) => ({ target: title, detail: note }))
      : [];
  const waitingWork = matter.works.find(({ status }) => status === "waiting");
  const goalSubtitle =
    matter.goal && matter.goal !== matter.title
      ? `原目标：${matter.goal}`
      : undefined;

  const canApprove =
    kind === "start" &&
    Boolean(matter.goal) &&
    matter.criteria.length > 0 &&
    matter.works.length > 0;

  const sendReply = (text: string) => {
    setBusy(true);
    void run(
      (async () => {
        await threads.ensure(matter.id, matter.title);
        await threads.tell(matter.id, text);
        setReplying(false);
      })(),
    ).finally(() => setBusy(false));
  };

  const reviewResult = waiting?.result?.trim() ?? "";
  const reviewPrompt =
    waiting?.text && waiting.text !== noResultNote ? waiting.text.trim() : "";
  const showReviewPrompt =
    Boolean(reviewPrompt) && reviewPrompt !== reviewResult;
  const attentionNotes = [
    ...(waiting?.attention ? [waiting.attention] : []),
    ...matter.unsure,
  ];
  const hasOptions =
    (kind === "question" || kind === "failed" || kind === "limit") &&
    options.length > 0;

  return (
    <InboxCard
      tone={tone}
      badge={<Badge tone={tone}>{waitingLabel(kind)}</Badge>}
      meta={project ? <ProjectTag path={project} /> : undefined}
      time={timeText(waiting?.at ?? matter.updatedAt)}
      title={matter.title}
      subtitle={goalSubtitle}
      actions={
        <>
          {kind === "review" && (
            <>
              <ActionButton
                tone="primary"
                size="compact"
                disabled={busy}
                leadingIcon={<CheckIcon className="ui-icon-12" />}
                onClick={() => {
                  setBusy(true);
                  void run(
                    actions.finish(
                      matter.id,
                      "completed",
                      waiting?.result ?? "",
                      "user",
                    ),
                  ).finally(() => setBusy(false));
                }}
              >
                没问题，收尾
              </ActionButton>
              <ActionButton
                tone="secondary"
                size="compact"
                disabled={busy}
                onClick={() => setReplying(!isReplying)}
              >
                {isReplying ? "收起回复" : "提修改意见"}
              </ActionButton>
            </>
          )}
          {kind === "start" && (
            <>
              {canApprove && (
                <ActionButton
                  tone="primary"
                  size="compact"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void run(
                      actions.approve(matter.id, "在汇报箱确认开始"),
                    ).finally(() => setBusy(false));
                  }}
                >
                  确认开始
                </ActionButton>
              )}
              <ActionButton
                tone={canApprove ? "secondary" : "primary"}
                size="compact"
                disabled={busy}
                onClick={() => setReplying(!isReplying)}
              >
                {isReplying ? "收起回复" : "补充要求"}
              </ActionButton>
            </>
          )}
          {kind === "session" && <SessionAction matter={matter} />}
          {(kind === "question" || kind === "failed" || kind === "limit") && (
            <>
              {hasOptions ? (
                <>
                  {options.map((option, index) => (
                    <ActionButton
                      key={option.label}
                      tone={
                        option.recommended ||
                        (index === 0 && !options.some((o) => o.recommended))
                          ? "primary"
                          : "secondary"
                      }
                      size="compact"
                      disabled={busy}
                      onClick={() =>
                        sendReply(`采用「${option.label}」，按这个方案继续做。`)
                      }
                    >
                      {option.recommended
                        ? `采纳：${option.label}`
                        : option.label}
                    </ActionButton>
                  ))}
                  <ActionButton
                    tone="ghost"
                    size="compact"
                    disabled={busy}
                    onClick={() => setReplying(!isReplying)}
                  >
                    {isReplying ? "收起回复" : "另写要求"}
                  </ActionButton>
                </>
              ) : (
                <ActionButton
                  tone="primary"
                  size="compact"
                  disabled={busy}
                  onClick={() => setReplying(!isReplying)}
                >
                  {isReplying ? "收起回复" : "回复"}
                </ActionButton>
              )}
              <ActionButton
                tone="ghost"
                size="compact"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void run(actions.shelve(matter.id, "先放着")).finally(() =>
                    setBusy(false),
                  );
                }}
              >
                先放着
              </ActionButton>
            </>
          )}
          <ActionButton
            tone="ghost"
            size="compact"
            className="ml-auto"
            trailingIcon={<ArrowRightIcon className="ui-icon-12" />}
            onClick={() => openMatter(matter.id)}
          >
            进事项对话
          </ActionButton>
        </>
      }
    >
      {kind === "review" && (
        <>
          <div className="flex flex-col gap-1.5 text-ink">
            <MatterReferences about={matter}>
              <MarkdownView
                text={
                  reviewResult ||
                  reviewPrompt ||
                  "执行会话已停下，确认没问题即可收尾。"
                }
                size="compact"
              />
            </MatterReferences>
            {showReviewPrompt && (
              <MatterReferences about={matter}>
                <MarkdownView text={reviewPrompt} size="compact" />
              </MatterReferences>
            )}
          </div>
          {deliverables.length > 0 && (
            <DeliverablesBlock items={deliverables} />
          )}
          {total > 0 && (
            <CriteriaChecksBlock
              criteria={matter.criteria}
              done={done}
              total={total}
            />
          )}
          {attentionNotes.length > 0 && (
            <AttentionBlock notes={attentionNotes} />
          )}
        </>
      )}
      {kind === "start" && (
        <>
          {waiting?.text && (
            <p className="text-ink [overflow-wrap:anywhere]">{waiting.text}</p>
          )}
          <StartPlanBlock matter={matter} />
          {attentionNotes.length > 0 && (
            <AttentionBlock notes={attentionNotes} />
          )}
        </>
      )}
      {kind === "session" &&
        (request?.kind === "permission" ? (
          <>
            <p className="text-ink [overflow-wrap:anywhere]">
              {waitingWork
                ? `执行会话「${waitingWork.title}」停在这一步，需要你确认放行：`
                : "执行会话停在这一步，需要你确认放行："}
            </p>
            <code className="block overflow-x-auto rounded-control border border-line bg-base px-3 py-2 font-mono text-ui-sm text-ink">
              {request.text}
            </code>
            {waitingWork?.note && (
              <p className="text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
                当前进展：{waitingWork.note}
              </p>
            )}
          </>
        ) : (
          <p className="text-ink [overflow-wrap:anywhere]">
            {request
              ? `会话在问：${request.text}`
              : "执行会话停下来在等你处理。"}
          </p>
        ))}
      {(kind === "question" || kind === "failed" || kind === "limit") && (
        <>
          <div className="text-ink">
            <MatterReferences about={matter}>
              <MarkdownView
                text={waiting?.text || "需要你确认下一步怎么推进。"}
                size="compact"
              />
            </MatterReferences>
          </div>
          {options.length > 0 && <OptionsBlock options={options} />}
          {deliverables.length > 0 && (
            <DeliverablesBlock items={deliverables} />
          )}
          {(kind === "failed" || kind === "limit") && total > 0 && (
            <CriteriaChecksBlock
              criteria={matter.criteria}
              done={done}
              total={total}
            />
          )}
          {attentionNotes.length > 0 && (
            <AttentionBlock notes={attentionNotes} />
          )}
        </>
      )}
      {isReplying && (
        <ReplyLine
          matterTitle={matter.title}
          disabled={busy}
          onSend={sendReply}
        />
      )}
    </InboxCard>
  );
}

/** 核心改动与交付清单。 */
function DeliverablesBlock({
  items,
}: {
  readonly items: readonly WaitingDeliverable[];
}) {
  return (
    <div className="flex flex-col gap-2 rounded-control border border-line bg-base px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2 text-ui-sm font-medium text-ink-mute">
        <span>改动与交付内容</span>
        <span className="tabular-nums">{items.length} 项</span>
      </div>
      <ul className="flex flex-col gap-1.5 text-ui-sm text-ink">
        {items.map((item, index) => (
          <li
            key={`${item.target}-${index}`}
            className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
          >
            {item.target && (
              <code className="shrink-0 rounded-control border border-line bg-inline-code px-1.5 py-0.5 font-mono text-2xs text-ink">
                {item.target}
              </code>
            )}
            <span className="min-w-0 flex-1 text-ink-soft [overflow-wrap:anywhere]">
              {item.detail}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 逐条完成标准核验结果，有证据原文时可就地展开，不必跳会话翻记录。 */
function CriteriaChecksBlock({
  criteria,
  done,
  total,
}: {
  readonly criteria: readonly Criterion[];
  readonly done: number;
  readonly total: number;
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-control border border-line bg-base px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2 text-ui-sm font-medium text-ink-mute">
        <span>逐条核验结果</span>
        <span className="tabular-nums">
          {done}/{total} 已核实
        </span>
      </div>
      <ul className="flex flex-col gap-1">
        {criteria.map((item) => {
          const proven = isProven(item);
          const selfClaimed = item.state === "met" && !proven;
          const icon = proven ? (
            <CheckIcon className="ui-icon-14 mt-0.5 shrink-0 text-ok-ink" />
          ) : selfClaimed ? (
            <CircleHelpIcon className="ui-icon-14 mt-0.5 shrink-0 text-warn-ink" />
          ) : (
            <TriangleAlertIcon className="ui-icon-14 mt-0.5 shrink-0 text-ink-mute" />
          );
          const summaryRow = (
            <span className="flex min-w-0 flex-1 items-start gap-2 text-left">
              {icon}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ui-sm text-ink [overflow-wrap:anywhere]">
                  {item.text}
                </span>
                {(item.note || selfClaimed) && (
                  <span className="text-2xs text-ink-mute [overflow-wrap:anywhere]">
                    {selfClaimed
                      ? `只有会话自己说做到了${item.note ? ` · ${item.note}` : ""}`
                      : item.note}
                  </span>
                )}
              </span>
              {item.evidence?.from && (
                <span className="shrink-0 text-2xs text-ink-mute">
                  {item.evidence.from}
                </span>
              )}
            </span>
          );
          if (item.evidence?.quote) {
            return (
              <li key={item.id}>
                <Disclosure
                  className="[&>summary]:items-start [&>summary>.disclosure-chevron]:mt-0.5"
                  summary={summaryRow}
                >
                  <pre className="mb-1 overflow-x-auto rounded-control border border-line bg-surface px-2.5 py-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-ink-soft">
                    {item.evidence.quote}
                  </pre>
                </Disclosure>
              </li>
            );
          }
          return (
            <li key={item.id} className="flex items-start py-1 pl-4">
              {summaryRow}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 待决策时的备选方案并排对比。 */
function OptionsBlock({
  options,
}: {
  readonly options: readonly WaitingOption[];
}) {
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {options.map((option) => (
        <div
          key={option.label}
          className={`flex flex-col gap-1.5 rounded-control border bg-base px-3.5 py-3 ${
            option.recommended ? "border-line-strong" : "border-line"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-sm font-semibold text-ink [overflow-wrap:anywhere]">
              {option.label}
            </span>
            {option.recommended && (
              <Badge tone="ok" compact>
                推荐
              </Badge>
            )}
          </div>
          <p className="text-ui-sm leading-relaxed text-ink-soft [overflow-wrap:anywhere]">
            {option.detail}
          </p>
        </div>
      ))}
    </div>
  );
}

/** 待确认开始时的完成标准与执行安排预览。 */
function StartPlanBlock({ matter }: { readonly matter: Matter }) {
  if (!matter.criteria.length && !matter.works.length) return null;
  return (
    <div className="flex flex-col gap-2.5 rounded-control border border-line bg-base px-3.5 py-2.5">
      {matter.criteria.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="text-ui-sm font-medium text-ink-mute">
            完成标准（{matter.criteria.length} 条）
          </div>
          <ul className="flex flex-col gap-1 text-ui-sm text-ink-soft">
            {matter.criteria.map((item) => (
              <li key={item.id} className="[overflow-wrap:anywhere]">
                · {item.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {matter.works.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-line pt-2">
          <div className="text-ui-sm font-medium text-ink-mute">
            执行安排（{matter.works.length} 个会话）
          </div>
          <ul className="flex flex-col gap-1 text-ui-sm text-ink-soft">
            {matter.works.map((work) => (
              <li key={work.id} className="[overflow-wrap:anywhere]">
                · {work.title}（{howText(work)}）
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 需要用户留意、默认取舍或体验确认的提示块。 */
function AttentionBlock({ notes }: { readonly notes: readonly string[] }) {
  return (
    <div className="flex flex-col gap-1 rounded-control border border-warn-line/70 bg-warn-bg/30 px-3.5 py-2.5">
      <span className="text-ui-sm font-medium text-warn-ink">
        需要你留意 / 确认
      </span>
      {notes.map((note, index) => (
        <p
          key={index}
          className="text-ui-sm leading-relaxed text-ink [overflow-wrap:anywhere]"
        >
          {note}
        </p>
      ))}
    </div>
  );
}

/** 定时任务刚交来的汇报。 */
function ReportCard({
  item,
  name,
}: {
  readonly item: TaskRun;
  readonly name: string;
}) {
  const { scheduledTasks, openRunChat, openThread, chat } = useSupervisor();
  const run = useRun();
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
    void run(
      scheduledTasks
        .openRunDetails(item.id)
        .then(() => scheduledTasks.closeRunDetails()),
    );
  const bringToMain = () => {
    void run(
      scheduledTasks
        .openRunDetails(item.id)
        .then(() => scheduledTasks.closeRunDetails()),
    );
    openThread(mainThread);
    chat.fillIn(mainThread, `关于刚才「${name}」的汇报，`);
  };
  return (
    <InboxCard
      tone={isDone ? "info" : "warn"}
      badge={
        <Badge tone={isDone ? "info" : "warn"}>
          {isDone
            ? "定时汇报"
            : item.status === "waiting"
              ? "定时任务 · 待授权"
              : "定时任务 · 没做成"}
        </Badge>
      }
      time={timeText(item.at)}
      title={name}
      actions={
        <>
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() => void run(scheduledTasks.openRunDetails(item.id))}
          >
            查看详情
          </ActionButton>
          {item.unread && (
            <ActionButton tone="ghost" size="compact" onClick={markRead}>
              已阅收起
            </ActionButton>
          )}
          <ActionButton tone="ghost" size="compact" onClick={bringToMain}>
            带去主对话细聊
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
    </InboxCard>
  );
}

/** 行内快速回复：直接落入对应事项的独立对话，不污染主会话。 */
function ReplyLine({
  matterTitle,
  disabled,
  onSend,
}: {
  readonly matterTitle: string;
  readonly disabled: boolean;
  readonly onSend: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  return (
    <div className="mt-1 flex flex-col gap-1.5 border-t border-line pt-3">
      <form
        className="flex min-h-10 items-center gap-1.5 rounded-popover border border-line-strong bg-base py-1 pr-1.5 pl-3"
        onSubmit={(event) => {
          event.preventDefault();
          const text = draft.trim();
          if (!text || disabled) return;
          onSend(text);
          setDraft("");
        }}
      >
        <input
          aria-label={`回复 ${matterTitle}`}
          placeholder={`直接回复「${matterTitle}」…`}
          value={draft}
          disabled={disabled}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          className={`${composerFieldClass} flex-1`}
        />
        <ActionButton
          type="submit"
          tone="primary"
          size="compact"
          disabled={disabled || !draft.trim()}
        >
          发送
        </ActionButton>
      </form>
      <span className="text-ui-sm text-ink-mute">
        回复直接记入该事项对话，不写入主会话
      </span>
    </div>
  );
}
