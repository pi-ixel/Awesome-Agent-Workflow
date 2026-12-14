/** 安排：新建会话、接着用一个旧会话，或从它分出一个。平时只占一行，点开后搜索和选择。 */
import { useEffect, useId, useRef, useState } from "react";
import { describeUnknownError } from "../../../shared/errors.ts";
import { formatAgo } from "../../../shared/relativeTime.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import {
  keyboardFocusClass,
  rowSelectedClass,
  Spinner,
} from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { useAnchoredPopover } from "../../../shared/ui/controls/useAnchoredPopover.ts";
import {
  ChevronDownIcon,
  CircleHelpIcon,
  CornerDownRightIcon,
  ForkArrowIcon,
  MessageCircleIcon,
  MessageCirclePlusIcon,
  WorkflowIcon,
} from "../../../shared/ui/icons.tsx";
import { sameArrangement, type ArrangedSession } from "../followUps/state.ts";
import { toArranged, type SessionCandidate } from "../sessions/finder.ts";
import { SessionAsk, type ReferenceSelection } from "./SessionAsk.tsx";
import { useProjects, useRun, useSupervisor } from "./supervisorHooks.ts";

/** 除了多久没动之外，判断还能不能接着用的几个事实。 */
export const sessionFacts = (session: SessionCandidate): readonly string[] => [
  ...(session.contextPercent === null
    ? []
    : [`上下文 ${session.contextPercent}%`]),
  ...(session.uncommitted.length
    ? [`${session.uncommitted.length} 个文件未提交`]
    : []),
  ...(session.isArchived ? ["已归档"] : []),
];

export function SessionPicker({
  project,
  value,
  exceptId,
  disabled = false,
  isField = false,
  references,
  onChange,
}: {
  /** 只列这个项目的会话；还没选项目时列出全部。 */
  readonly project: string | null;
  readonly value: ArrangedSession | null;
  readonly exceptId?: string;
  readonly disabled?: boolean;
  /** 在表单里时画成输入项；默认是卡片上的一行小字。 */
  readonly isField?: boolean;
  /** 问会话得到的回答加到哪里。 */
  readonly references: ReferenceSelection;
  readonly onChange: (session: ArrangedSession | null) => void;
}) {
  const [isOpen, setOpen] = useState(false);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useAnchoredPopover(isOpen, containerRef, panelRef, {
    heightLimit: 400,
    align: "start",
  });

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [isOpen]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const choose = (session: ArrangedSession | null) => {
    close();
    if (!sameArrangement(session, value)) onChange(session);
  };
  const Icon = !value
    ? MessageCirclePlusIcon
    : value.isFork
      ? ForkArrowIcon
      : MessageCircleIcon;
  return (
    <div
      ref={containerRef}
      className="inline-flex max-w-full min-w-0"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (!isOpen || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <NavigationRow
        layout="compound"
        ref={triggerRef}
        aria-label={
          value
            ? `${value.isFork ? "从会话分出" : "接着用会话"}：${value.title}`
            : "新建会话"
        }
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        disabled={disabled}
        {...hintTooltipProps(
          value
            ? value.isFork
              ? "从这个会话分出新会话"
              : "接着用这个会话"
            : "换成旧会话",
        )}
        onClick={() => setOpen(!isOpen)}
        className={`items-center gap-1 ${isField ? "min-h-7 border border-line-strong bg-surface px-2.5 py-1 text-ui-sm text-ink enabled:hover:border-ink-faint" : "min-h-6 px-1.5 text-ui-caption text-ink-soft enabled:hover:bg-surface-hover enabled:hover:text-ink"}`}
      >
        <Icon className="ui-icon-12 shrink-0 text-ink-mute" />
        <span className="min-w-0 truncate">{value?.title ?? "新建会话"}</span>
        {value?.updatedAt && (
          <span className="shrink-0 text-ink-mute">
            · {formatAgo(value.updatedAt)}
          </span>
        )}
        <ChevronDownIcon className="ui-icon-12 shrink-0 text-ink-faint" />
      </NavigationRow>
      {isOpen && (
        <div
          ref={panelRef}
          id={panelId}
          popover={
            typeof HTMLElement.prototype.showPopover === "function"
              ? "manual"
              : undefined
          }
          role="group"
          aria-label="选择会话"
          className="absolute z-40 flex w-[26rem] flex-col overflow-hidden rounded-popover border border-line-strong bg-surface p-1.5 text-ink shadow-floating selection-popup"
        >
          <SessionChoices
            project={project}
            value={value}
            exceptId={exceptId}
            references={references}
            onChoose={choose}
          />
        </div>
      )}
    </div>
  );
}

function SessionChoices({
  project,
  value,
  exceptId,
  references,
  onChoose,
}: {
  readonly project: string | null;
  readonly value: ArrangedSession | null;
  readonly exceptId: string | undefined;
  readonly references: ReferenceSelection;
  readonly onChoose: (session: ArrangedSession | null) => void;
}) {
  const { finder } = useSupervisor();
  const [query, setQuery] = useState("");
  const [sessions, setSessions] = useState<readonly SessionCandidate[]>();
  const [error, setError] = useState("");
  const [asking, setAsking] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => searchRef.current?.focus(), []);
  useEffect(() => {
    let isCurrent = true;
    const timer = setTimeout(
      () =>
        void finder.find({ query, project, exceptId, limit: 20 }).then(
          (found) => {
            if (!isCurrent) return;
            setSessions(byRun(found));
            setError("");
          },
          (cause: unknown) => {
            if (isCurrent) setError(describeUnknownError(cause));
          },
        ),
      query ? 200 : 0,
    );
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [finder, query, project, exceptId]);
  return (
    <>
      <NavigationRow
        aria-pressed={value === null}
        className="shrink-0"
        onClick={() => onChoose(null)}
      >
        <MessageCirclePlusIcon className="ui-icon-14 shrink-0 text-ink-mute" />
        新建会话
      </NavigationRow>
      <PageFilterSearch
        compact
        label="搜索会话"
        placeholder="搜索标题、对话和改过的文件"
        value={query}
        onChange={setQuery}
        className="my-1.5 shrink-0"
        inputProps={{ ref: searchRef }}
      />
      {error ? (
        <p role="alert" className="px-2 py-3 text-ui-sm text-danger-ink">
          {error}
        </p>
      ) : !sessions ? (
        <p role="status" aria-label="正在查找" className="px-2 py-3">
          <Spinner className="ui-icon-14" />
        </p>
      ) : !sessions.length ? (
        <p className="px-2 py-3 text-ui-sm text-ink-mute">没有找到会话</p>
      ) : (
        <ul aria-label="会话" className="flex min-h-0 flex-col overflow-y-auto">
          {sessions.map((session, index) => (
            <li key={`${session.agentId}:${session.sessionId}`}>
              {session.run &&
                session.run.title !== sessions[index - 1]?.run?.title && (
                  <div className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-ui-caption text-ink-mute">
                    <WorkflowIcon className="ui-icon-12 shrink-0" />
                    <span className="min-w-0 truncate">
                      {session.run.title}
                    </span>
                  </div>
                )}
              <Choice
                session={session}
                isSelected={
                  session.sessionId === value?.sessionId && !value.isFork
                }
                isForkSelected={
                  session.sessionId === value?.sessionId &&
                  value.isFork === true
                }
                hasProject={project === null}
                isAsking={asking === session.sessionId}
                onAsk={() =>
                  setAsking(
                    asking === session.sessionId ? "" : session.sessionId,
                  )
                }
                onChoose={(isFork) => onChoose(toArranged(session, isFork))}
              />
              {asking === session.sessionId && (
                <SessionAsk
                  session={toArranged(session)}
                  followUpId={exceptId ?? null}
                  references={references}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** 同一次工作流运行的会话挨在一起，位置取其中最靠前的。 */
function byRun(
  sessions: readonly SessionCandidate[],
): readonly SessionCandidate[] {
  const groups = new Map<string, SessionCandidate[]>();
  for (const session of sessions) {
    const key = session.run
      ? `run:${session.run.title}`
      : `${session.agentId}:${session.sessionId}`;
    groups.set(key, [...(groups.get(key) ?? []), session]);
  }
  return [...groups.values()].flat();
}

const rowActionClass = `mt-0.5 flex shrink-0 items-center justify-center rounded-control text-ink-mute ${keyboardFocusClass}`;

function Choice({
  session,
  isSelected,
  isForkSelected,
  hasProject,
  isAsking,
  onAsk,
  onChoose,
}: {
  readonly session: SessionCandidate;
  readonly isSelected: boolean;
  readonly isForkSelected: boolean;
  readonly hasProject: boolean;
  readonly isAsking: boolean;
  readonly onAsk: () => void;
  readonly onChoose: (isFork: boolean) => void;
}) {
  const { openArranged } = useSupervisor();
  const run = useRun();
  const projects = useProjects();
  const { blocked, forkBlocked } = session;
  const facts = [
    ...(hasProject ? [projects.name(session.workspacePath)] : []),
    ...(session.updatedAt ? [formatAgo(session.updatedAt)] : []),
    ...sessionFacts(session),
  ];
  return (
    <div className="flex items-start gap-1">
      <NavigationRow
        layout="choice"
        aria-pressed={isSelected}
        aria-disabled={Boolean(blocked) || undefined}
        onClick={() => {
          if (!blocked) onChoose(false);
        }}
        className={`flex-col !gap-0.5 ${blocked ? "cursor-not-allowed" : ""}`}
      >
        <span
          className={`flex w-full min-w-0 items-baseline gap-2 text-ui-sm ${blocked ? "text-ink-mute" : "text-ink"}`}
        >
          <span className="min-w-0 truncate">{session.title}</span>
          {session.run && (
            <span className="shrink-0 text-ui-caption text-ink-mute">
              {session.run.step}
            </span>
          )}
        </span>
        {session.snippet && (
          <span className="line-clamp-2 text-ui-caption text-ink-soft [overflow-wrap:anywhere]">
            {session.snippet}
          </span>
        )}
        <span className="text-ui-caption text-ink-mute tabular-nums">
          {blocked && <span className="text-ink-soft">{blocked}</span>}
          {blocked && facts.length > 0 && " · "}
          {facts.join(" · ")}
        </span>
      </NavigationRow>
      <IconButton
        iconSize="compact"
        aria-label={`问一句：${session.title}`}
        aria-expanded={isAsking}
        {...hintTooltipProps("问一句")}
        onClick={onAsk}
        className={`${rowActionClass} hover:bg-surface-hover hover:text-ink ${isAsking ? `${rowSelectedClass} text-ink` : ""}`}
      >
        <CircleHelpIcon className="ui-icon-14" />
      </IconButton>
      <IconButton
        iconSize="compact"
        aria-label={`分出新会话：${session.title}`}
        aria-pressed={isForkSelected}
        aria-disabled={Boolean(forkBlocked) || undefined}
        {...hintTooltipProps(forkBlocked || "分出新会话，原会话不变")}
        onClick={() => {
          if (!forkBlocked) onChoose(true);
        }}
        className={`${rowActionClass} ${forkBlocked ? "cursor-not-allowed opacity-50" : "hover:bg-surface-hover hover:text-ink"} ${isForkSelected ? `${rowSelectedClass} text-ink` : ""}`}
      >
        <ForkArrowIcon className="ui-icon-14" />
      </IconButton>
      <IconButton
        iconSize="compact"
        aria-label={`打开会话：${session.title}`}
        {...hintTooltipProps("打开会话")}
        onClick={() => void run(openArranged(session))}
        className={`${rowActionClass} hover:bg-surface-hover hover:text-ink`}
      >
        <CornerDownRightIcon className="ui-icon-14" />
      </IconButton>
    </div>
  );
}
