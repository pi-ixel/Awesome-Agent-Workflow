/** 现在在做什么：哪个会话在做哪一步、Supervisor 在不在看、做了多久、接着会怎样。 */
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import {
  BotIcon,
  CheckIcon,
  MessageCircleIcon,
  SquareIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { stanceOf } from "../ledger/ledger.ts";
import { isOpen, nextSteps, type Matter, type Work } from "../matters/model.ts";
import type { SessionDoing } from "../../project/service.ts";
import { iconClass, MarkdownLine, ProjectTag } from "./parts.tsx";
import {
  useDoing,
  useElapsed,
  useIsThinking,
  useRun,
  useSupervisor,
  useThreadTarget,
} from "./supervisorHooks.ts";

/** 一行说完在做什么：说过的那句比命令好懂，没说话时写在做的那一步。 */
const briefDoing = (doing: SessionDoing | undefined) =>
  doing?.said || doing?.step || "";

const workDoing = (work: Work) =>
  work.status === "running" ? work.session : undefined;

function Line({
  mark,
  label,
  text,
  since,
}: {
  readonly mark: ReactNode;
  readonly label: string;
  readonly text: string;
  readonly since: number | null | undefined;
}) {
  const elapsed = useElapsed(since);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-ui-sm text-ink-soft">
      <span className="flex size-4 shrink-0 items-center justify-center text-ink-mute">
        {mark}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {label}
        {text && (
          <span className="text-ink-mute">
            ：<MarkdownLine text={text} />
          </span>
        )}
      </span>
      {elapsed && (
        <span className="shrink-0 text-ink-mute tabular-nums">{elapsed}</span>
      )}
    </span>
  );
}

/** 简报里的一行：某个会话在做什么。 */
export function WorkLine({ work }: { readonly work: Work }) {
  const doing = useDoing(workDoing(work));
  return (
    <Line
      mark={<Spinner className="ui-icon-12" />}
      label={work.title}
      text={briefDoing(doing) || work.note}
      since={doing?.since ?? work.startedAt}
    />
  );
}

/** 简报里的一行：Supervisor 自己在看。 */
export function SupervisorLine({ matterId }: { readonly matterId: string }) {
  const doing = useDoing(useThreadTarget(matterId));
  return (
    <Line
      mark={<BotIcon className="ui-icon-14" />}
      label="Supervisor 在看"
      text={briefDoing(doing)}
      since={doing?.since}
    />
  );
}

/** 事项最上面的一块。没有在动的就不出现。 */
export function NowCard({ matter }: { readonly matter: Matter }) {
  const { settings, ledger } = useSupervisor();
  const isAuto = useStore(settings.store, (state) => state.isAuto);
  const stance = useStore(ledger.store, ({ permissions }) =>
    stanceOf(permissions),
  );
  const isThinking = useIsThinking(matter.id);
  const works = matter.works.filter(
    ({ status, outbox }) => status === "running" || outbox,
  );
  if (!isOpen(matter) || !matter.approved || (!works.length && !isThinking))
    return null;
  const next = nextSteps(matter, {
    isAuto,
    endsWithUser: stance === "ask",
  });
  return (
    <section
      aria-label="现在"
      className="flex flex-col gap-3 rounded-popover border border-line bg-surface px-3.5 py-3"
    >
      {isThinking && <SupervisorNow matterId={matter.id} />}
      {works.map((work) => (
        <WorkNow key={work.id} matter={matter} work={work} />
      ))}
      <p className="border-t border-line pt-2 text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
        接着：{next.join(" → ")}
      </p>
    </section>
  );
}

const Said = ({ text }: { readonly text: string }) => (
  <p className="line-clamp-2 text-ui-caption text-ink-soft [overflow-wrap:anywhere]">
    <MarkdownLine text={text} />
  </p>
);

/** 在哪个项目、多久了、手上是哪一步，一行写完。 */
function Meta({
  project,
  elapsed,
  step,
}: {
  readonly project?: string;
  readonly elapsed: string;
  readonly step: string | undefined;
}) {
  if (!project && !elapsed && !step) return null;
  return (
    <div className="flex min-w-0 items-center gap-2.5 text-ui-sm text-ink-mute">
      {project && (
        <span className="inline-flex max-w-1/2 shrink-0">
          <ProjectTag path={project} />
        </span>
      )}
      {elapsed && <span className="shrink-0 tabular-nums">{elapsed}</span>}
      {step && <span className="min-w-0 truncate">{step}</span>}
    </div>
  );
}

function SupervisorNow({ matterId }: { readonly matterId: string }) {
  const doing = useDoing(useThreadTarget(matterId));
  const elapsed = useElapsed(doing?.since);
  return (
    <div className="flex items-start gap-2">
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-ink-mute">
        <BotIcon className="ui-icon-14" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui-caption font-medium text-ink">
          Supervisor 在看
        </span>
        <Meta elapsed={elapsed} step={doing?.step} />
        {doing?.said && <Said text={doing.said} />}
      </div>
    </div>
  );
}

function WorkNow({
  matter,
  work,
}: {
  readonly matter: Matter;
  readonly work: Work;
}) {
  const { runner, openSession, matters } = useSupervisor();
  const run = useRun();
  const doing = useDoing(workDoing(work));
  const isRunning = work.status === "running";
  const elapsed = useElapsed(
    isRunning ? (doing?.since ?? work.startedAt) : undefined,
  );
  const { session, outbox } = work;
  return (
    <div className="flex items-start gap-2">
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-ink-mute">
        {isRunning && <Spinner className="ui-icon-12" />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-start gap-1">
          <span className="min-w-0 flex-1 text-ui-caption font-medium text-ink [overflow-wrap:anywhere]">
            {work.title}
          </span>
          <div className="-my-0.5 flex shrink-0 items-center gap-0.5">
            {isRunning && (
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
        <Meta project={work.project} elapsed={elapsed} step={doing?.step} />
        {(doing?.said || work.note) && <Said text={doing?.said || work.note} />}
        {outbox && (
          <div className="mt-1 flex items-start gap-2 rounded-control bg-raised py-1 pr-1 pl-2.5">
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
      </div>
    </div>
  );
}
