/** 对话停着、活还在做的时候，说清正在做什么、为什么又改一次、已经多久；点开就是那个会话。 */
import { useStore } from "zustand";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import { workDoingText, type Matter, type Work } from "../matters/model.ts";
import {
  useDoing,
  useElapsed,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

export function WorkDoing({ matter }: { readonly matter: Matter }) {
  const works = matter.works.filter(
    ({ status, isReplaced }) => status === "running" && !isReplaced,
  );
  if (!works.length) return null;
  return (
    <ul
      aria-label="正在做"
      className="-ml-2 flex max-w-full min-w-0 flex-col self-stretch"
    >
      {works.map((work) => (
        <DoingRow key={work.id} work={work} />
      ))}
    </ul>
  );
}

function DoingRow({ work }: { readonly work: Work }) {
  const { matters, openMatter, openSession } = useSupervisor();
  const run = useRun();
  const { session, rework } = work;
  const doing = useDoing(session);
  const elapsed = useElapsed(rework?.at ?? work.startedAt);
  const child = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === work.matterId),
  );
  const { title, reason } = workDoingText(work);
  const beside = [doing?.step, elapsed].filter(Boolean).join(" · ");
  return (
    <li className="flex min-w-0">
      <NavigationRow
        layout="compound"
        disabled={!session && !child}
        data-hint={child ? "看它那边怎么做的" : "打开会话"}
        className="min-h-8 min-w-0 flex-1 items-start gap-2 px-2 py-1.5 text-ui-caption text-ink-mute disabled:cursor-default! disabled:opacity-100!"
        onClick={() => {
          if (child) openMatter(child.id);
          else if (session) void run(openSession(session));
        }}
      >
        <span className="flex h-lh items-center">
          <Spinner />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ink">{title}</span>
          {reason && <span className="[overflow-wrap:anywhere]">{reason}</span>}
        </span>
        <span className="max-w-1/2 min-w-0 shrink-0 truncate tabular-nums">
          {beside}
        </span>
      </NavigationRow>
    </li>
  );
}
