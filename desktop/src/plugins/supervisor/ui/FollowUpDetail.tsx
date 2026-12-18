/** 跟进项详情与新建：开始前可以改，开始后只看；过程按先后列出。 */
import { useEffect, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  ActionButton,
  Badge,
  keyboardFocusClass,
  Listbox,
} from "../../../shared/ui/controls.tsx";
import {
  fieldSurfaceClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import {
  BotIcon,
  ChevronRightIcon,
  MessageCircleIcon,
  WorkflowIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import {
  canReply,
  isStarted,
  manualOrigin,
  resultText,
  sameProject,
  type ArrangedSession,
  type FollowUp,
  type Plan,
  type Reference,
} from "../followUps/state.ts";
import { ReplyForm } from "./ReplyForm.tsx";
import { SessionPicker, sessionFacts } from "./SessionPicker.tsx";
import {
  timeText as time,
  useIsReadonly,
  useProjects,
  useRun,
  useSummary,
  useSupervisor,
} from "./supervisorHooks.ts";
import {
  ArrangementPicker,
  BusyNote,
  Checklist,
  SourceList,
  Unsure,
  DropButton,
  PrimaryActions,
  ProjectPicker,
  ProjectTag,
  StatusMark,
  openRun,
} from "./followUpParts.tsx";

const fieldLabelClass = "text-ui-sm text-ink-mute";

interface Draft {
  readonly title?: string;
  readonly goal?: string;
  readonly criteria?: string;
}

export function FollowUpDetail({
  item,
}: {
  readonly item: FollowUp | undefined;
}) {
  const { store, engine, finder, workflows } = useSupervisor();
  const hasWorkflows = useStore(workflows.options, ({ length }) => length > 0);
  const run = useRun();
  const projects = useProjects();
  const isReadonly = useIsReadonly();
  const error = useStore(store, (state) => state.error);
  const isReplying = useStore(
    store,
    (state) =>
      item !== undefined && state.replying === item.id && canReply(item),
  );
  // 只记人改过的字段：详情开着时 Supervisor 改了别的，不会被旧内容盖掉。
  const [draft, setDraft] = useState<Draft>({});
  const [project, setProject] = useState(
    () => store.getState().handed?.project ?? null,
  );
  const [plan, setPlan] = useState<Plan>(() => {
    const session = store.getState().handed?.session;
    return session ? { arrangement: session } : {};
  });
  const { arrangement } = plan;
  const [references, setReferences] = useState<readonly Reference[]>([]);
  const [isCreating, setCreating] = useState(false);
  const canEdit =
    !isReadonly &&
    (!item || item.status === "proposed" || item.status === "queued");
  const title = draft.title ?? item?.title ?? "";

  const save = () => {
    if (!item || !canEdit || !Object.keys(draft).length) return;
    void run(engine.edit(item.id, draft, "user")).then((isSaved) => {
      // 存好后以记录为准；没存下的留在输入框里。
      if (isSaved) setDraft((current) => (current === draft ? {} : current));
    });
  };
  const close = () => {
    save();
    store.setState({ detail: null, handed: null, error: "" });
  };
  const create = async (isStarting: boolean) => {
    setCreating(true);
    let id = "";
    const isSaved = await run(
      engine
        .create({ ...draft, ...plan, title, project, references }, "user")
        .then((created) => {
          id = created;
        }),
    );
    if (isSaved) {
      store.setState({ detail: null, handed: null });
      if (isStarting) void run(engine.start(id));
    } else setCreating(false);
  };

  const textField = (
    key: "goal" | "criteria",
    label: string,
    placeholder: string,
  ) => (
    <Field label={label}>
      <textarea
        aria-label={label}
        value={draft[key] ?? item?.[key] ?? ""}
        placeholder={placeholder}
        onChange={(event) =>
          setDraft({ ...draft, [key]: event.currentTarget.value })
        }
        // 随内容长高，不用在小框里滚动。
        className={`${settingsTextareaClass} field-sizing-content max-h-72`}
      />
    </Field>
  );

  return (
    <ModalShell label="跟进项详情" size="form" onDismiss={close}>
      <div className="flex min-h-0 flex-col" onBlur={save}>
        <header className="flex shrink-0 items-center gap-2 px-6 pt-5 pb-4">
          {item && <StatusMark item={item} />}
          <h2 className="min-w-0 text-ui-lg leading-snug font-semibold text-ink [overflow-wrap:anywhere]">
            {!item ? "新建跟进项" : canEdit ? "跟进项" : item.title}
          </h2>
          {item && <BusyNote item={item} />}
          <div className="ml-auto flex shrink-0 items-center gap-1 self-start">
            {item && <DropButton item={item} />}
            <IconButton
              iconSize="dialog"
              type="button"
              aria-label="关闭"
              autoFocus={Boolean(item)}
              onClick={close}
              className={`flex items-center justify-center rounded-pill text-ink-mute hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
            >
              <XIcon className="ui-icon-16" />
            </IconButton>
          </div>
        </header>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-6 pb-5">
          {error && (
            <Callout
              tone="danger"
              title={error}
              onDismiss={() => store.setState({ error: "" })}
            />
          )}
          {canEdit ? (
            <>
              <Field label="名称">
                <input
                  aria-label="名称"
                  autoFocus={!item}
                  value={title}
                  placeholder="一句话说明要做什么"
                  onChange={(event) =>
                    setDraft({ ...draft, title: event.currentTarget.value })
                  }
                  className={`${fieldSurfaceClass} block min-h-8 w-full px-2.5 text-ui-base font-medium`}
                />
              </Field>
              {textField("goal", "目标", "一两句话说清要做成什么样")}
              {textField(
                "criteria",
                "完成标准",
                "例如：登录测试通过，每条一行",
              )}
              <div className="flex items-center gap-2.5">
                <span className={fieldLabelClass}>项目</span>
                {!item ? (
                  <Listbox
                    label="项目"
                    placeholder="选择项目"
                    value={project}
                    options={projects.options(project)}
                    onChange={(path) => {
                      setProject(path);
                      // 旧会话只能在它自己的项目里接着用。
                      if (
                        arrangement &&
                        !sameProject(arrangement.workspacePath, path)
                      )
                        setPlan({});
                    }}
                  />
                ) : isStarted(item) && item.project ? (
                  <ProjectTag path={item.project} />
                ) : (
                  <ProjectPicker item={item} />
                )}
              </div>
              {!item && (finder.isAvailable || hasWorkflows) && (
                <ArrangementField>
                  <SessionPicker
                    isField
                    project={project}
                    value={plan}
                    references={{ value: references, onChange: setReferences }}
                    onChange={(next) => {
                      setPlan(next);
                      if (next.arrangement)
                        setProject(next.arrangement.workspacePath);
                    }}
                  />
                  {arrangement && <ArrangedFacts session={arrangement} />}
                </ArrangementField>
              )}
              {item && <Basis item={item} />}
              {item && !isStarted(item) && <Arrangement item={item} />}
              <References
                value={item ? (item.references ?? []) : references}
                onChange={
                  item
                    ? (next) =>
                        void run(
                          engine.edit(item.id, { references: next }, "user"),
                        )
                    : setReferences
                }
              />
            </>
          ) : (
            item && (
              <>
                <Situation item={item} />
                {item.goal && item.goal !== item.title && (
                  <Field label="目标">
                    <ReadText>{item.goal}</ReadText>
                  </Field>
                )}
                {item.criteria && (
                  <Field label="完成标准">
                    <Checklist item={item} />
                  </Field>
                )}
                <Basis item={item} />
                <References value={item.references ?? []} />
              </>
            )
          )}
          {item && canEdit && item.status === "queued" && (
            <Situation item={item} />
          )}
          {item && <History item={item} />}
        </div>
        {item?.status !== "done" && (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-6 py-3">
            {item && isReplying ? (
              <ReplyForm key={item.note} item={item} />
            ) : item ? (
              <>
                {item.project && !canEdit && (
                  <div className="mr-auto min-w-0">
                    <ProjectTag path={item.project} />
                  </div>
                )}
                <PrimaryActions item={item} isDetail />
              </>
            ) : (
              <>
                <ActionButton
                  tone="secondary"
                  size="compact"
                  type="button"
                  disabled={!title.trim() || isReadonly || isCreating}
                  onClick={() => void create(false)}
                >
                  创建
                </ActionButton>
                <ActionButton
                  tone="primary"
                  size="compact"
                  type="button"
                  disabled={
                    !title.trim() || !project || isReadonly || isCreating
                  }
                  onClick={() => void create(true)}
                >
                  创建并开始
                </ActionButton>
              </>
            )}
          </footer>
        )}
      </div>
    </ModalShell>
  );
}

/** 现在的情况：验收时先看结果和证据。 */
function Situation({ item }: { readonly item: FollowUp }) {
  const summary = useSummary(item);
  const evidence = item.result?.evidence;
  return (
    <>
      {summary.text && (
        <Field label={summary.label}>
          <ReadText>{summary.text}</ReadText>
        </Field>
      )}
      {evidence && (
        <Field label="证据">
          <ReadText>{evidence}</ReadText>
        </Field>
      )}
      {item.advice && (
        <Field label="Supervisor 的建议">
          <ReadText>{item.advice}</ReadText>
        </Field>
      )}
    </>
  );
}

/** Supervisor 读过哪些会话、各自说明了什么，还拿不准什么：确认时核对它有没有理解对、漏看。 */
const Basis = ({ item }: { readonly item: FollowUp }) =>
  item.sources?.length || item.unsure ? (
    <Field label="依据">
      <div className="flex flex-col gap-2">
        {item.sources?.length ? <SourceList sources={item.sources} /> : null}
        {item.unsure && <Unsure text={item.unsure} />}
      </div>
    </Field>
  ) : null;

/** 开始前：用哪个会话或工作流、为什么，以及它现在的情况。 */
function Arrangement({ item }: { readonly item: FollowUp }) {
  return (
    <div className="flex flex-col gap-1.5">
      <ArrangementField>
        <ArrangementPicker item={item} isField />
        {item.arrangement && <ArrangedFacts session={item.arrangement} />}
      </ArrangementField>
      {item.note && <ReadText>{item.note}</ReadText>}
      {item.reason && <ReadText>{item.reason}</ReadText>}
    </div>
  );
}

const ArrangementField = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex min-w-0 flex-wrap items-center gap-2.5">
    <span className={fieldLabelClass}>安排</span>
    {children}
  </div>
);

function ArrangedFacts({ session }: { readonly session: ArrangedSession }) {
  const { finder } = useSupervisor();
  const { sessionId, workspacePath } = session;
  const [facts, setFacts] = useState("");
  useEffect(() => {
    let isCurrent = true;
    void finder.get(sessionId, { workspacePath }).then(
      (found) => {
        if (isCurrent) setFacts(found ? sessionFacts(found).join(" · ") : "");
      },
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [finder, sessionId, workspacePath]);
  return facts ? (
    <span className="text-ui-sm text-ink-mute tabular-nums">{facts}</span>
  ) : null;
}

/** 带给执行会话的结论，以及它出自哪里；开始前可以去掉。 */
function References({
  value,
  onChange,
}: {
  readonly value: readonly Reference[];
  readonly onChange?: (references: readonly Reference[]) => void;
}) {
  const { openArranged } = useSupervisor();
  const run = useRun();
  if (!value.length) return null;
  return (
    <Field label="参考">
      <ul
        aria-label="参考"
        className="flex flex-col divide-y divide-line rounded-panel border border-line"
      >
        {value.map((reference) => (
          <li
            key={reference.id}
            className="flex flex-col gap-1 px-3 py-2 text-ui-caption"
          >
            <div className="flex items-start gap-2">
              <p className="min-w-0 flex-1 font-medium text-ink-soft [overflow-wrap:anywhere]">
                {reference.question}
              </p>
              {onChange && (
                <IconButton
                  iconSize="compact"
                  type="button"
                  aria-label={`移除参考：${reference.question}`}
                  {...hintTooltipProps("移除")}
                  onClick={() =>
                    onChange(value.filter(({ id }) => id !== reference.id))
                  }
                  className={`flex shrink-0 items-center justify-center rounded-control text-ink-mute hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
                >
                  <XIcon className="ui-icon-14" />
                </IconButton>
              )}
            </div>
            <p className="max-h-48 overflow-y-auto whitespace-pre-line text-ink [overflow-wrap:anywhere]">
              {reference.answer}
            </p>
            <NavigationRow
              layout="compound"
              aria-label={`打开会话：${reference.session.title}`}
              onClick={() => void run(openArranged(reference.session))}
              className="-ml-1.5 w-fit max-w-full items-center gap-1 px-1.5 text-ui-sm text-ink-mute enabled:hover:bg-surface-hover enabled:hover:text-ink"
            >
              <MessageCircleIcon className="ui-icon-12 shrink-0" />
              <span className="min-w-0 truncate">
                {reference.session.title}
              </span>
              <span className="shrink-0">
                {reference.source === "record" && "的记录 "}·{" "}
                {time(reference.at)}
              </span>
            </NavigationRow>
          </li>
        ))}
      </ul>
    </Field>
  );
}

/** 来由、会话或工作流，以及过程。 */
function History({ item }: { readonly item: FollowUp }) {
  const { openSession, openLookChat, workflows } = useSupervisor();
  const run = useRun();
  const { session } = item;
  const background = [
    // 自己新建的，过程里已经有。
    item.origin !== manualOrigin && item.origin,
    isStarted(item) && item.reason,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <>
      {background && (
        <Field label="来由">
          <ReadText>{background}</ReadText>
        </Field>
      )}
      {(session ?? item.run ?? item.look) && (
        <Field label="相关">
          <div className="flex flex-col rounded-panel border border-line p-1">
            {session && (
              <RelatedRow
                icon={<MessageCircleIcon className="ui-icon-14" />}
                label="会话"
                title={
                  item.arrangement && !item.arrangement.isFork
                    ? item.arrangement.title
                    : item.title
                }
                onOpen={() => void run(openSession(session))}
              />
            )}
            {item.run && (
              <RelatedRow
                icon={<WorkflowIcon className="ui-icon-14" />}
                label="工作流"
                title={item.workflow?.name ?? item.title}
                onOpen={() => openRun(workflows, item.run)}
              />
            )}
            {item.look && (
              <RelatedRow
                icon={<BotIcon className="ui-icon-14" />}
                label="Supervisor"
                title="最近一次查看"
                onOpen={() => void run(openLookChat(item))}
              />
            )}
          </div>
        </Field>
      )}
      <Field label="过程">
        <Trace item={item} />
      </Field>
    </>
  );
}

function RelatedRow({
  icon,
  label,
  title,
  onOpen,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly title: string;
  readonly onOpen: () => void;
}) {
  return (
    <NavigationRow onClick={onOpen}>
      <span className="shrink-0 text-ink-mute">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-ui-caption">{title}</span>
      <span className="shrink-0 text-ui-sm text-ink-mute">{label}</span>
      <ChevronRightIcon className="ui-icon-14 shrink-0 text-ink-mute" />
    </NavigationRow>
  );
}

/** 平时只列最近几条：先看现在怎样，要追查时再往前翻。 */
const recentTrace = 6;

function Trace({ item }: { readonly item: FollowUp }) {
  const [isFull, setFull] = useState(false);
  const { trace } = item;
  const hidden =
    isFull || trace.length <= recentTrace + 1 ? 0 : trace.length - recentTrace;
  return (
    <>
      {hidden > 0 && (
        <div className="mb-1.5 text-ui-caption">
          <TextLink onClick={() => setFull(true)}>更早的 {hidden} 条</TextLink>
        </div>
      )}
      <ol className="flex flex-col gap-1.5 border-l border-line pl-3 text-ui-caption">
        {trace.slice(hidden).map((entry, index) => (
          <li key={hidden + index} className="flex items-baseline gap-2">
            <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
              {time(entry.at)}
            </span>
            {/* 人和 Supervisor 做的决定看得清，例行的变化退后。 */}
            <span
              className={`min-w-0 whitespace-pre-line [overflow-wrap:anywhere] ${entry.kind === "user" || entry.kind === "supervisor" ? "text-ink" : "text-ink-mute"}`}
            >
              {/* 结果和证据已经写在上面，不重复。 */}
              {item.result?.isReported && entry.text === resultText(item.result)
                ? "汇报结果"
                : entry.text}
            </span>
            {entry.isIntervention && (
              <span className="shrink-0">
                <Badge compact>介入</Badge>
              </span>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div>
      <div className={`mb-1.5 ${fieldLabelClass}`}>{label}</div>
      {children}
    </div>
  );
}

const ReadText = ({ children }: { readonly children: ReactNode }) => (
  <div className="text-ui-base whitespace-pre-line text-ink [overflow-wrap:anywhere]">
    {children}
  </div>
);
