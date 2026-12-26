import {
  useId,
  useState,
  useRef,
  useMemo,
  useLayoutEffect,
  useEffect,
} from "react";
import {
  ChevronRightIcon,
  ClockIcon,
  PauseIcon,
  TriangleAlertIcon,
} from "../../../../shared/ui/icons.tsx";
import { ProgressBar, Spinner } from "../../../../shared/ui/controls.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../../shared/ui/TreeMotion.tsx";
import { taskLabel, type TaskProgressSummary } from "../sessionStatusModel.ts";
import type { SessionTask } from "../sessionTasks.ts";
import { EntryStatusIcon } from "./PlanCard.tsx";

export function TaskIndicator({ label }: { label: string }) {
  if (label === "已中断")
    return (
      <TriangleAlertIcon
        aria-label={label}
        className="ui-icon-14 shrink-0 text-danger-ink"
      />
    );
  if (label === "已暂停")
    return (
      <PauseIcon
        aria-label={label}
        className="ui-icon-14 shrink-0 text-ink-mute"
      />
    );
  if (label === "等待继续")
    return (
      <ClockIcon
        aria-label={label}
        className="ui-icon-14 shrink-0 text-ink-mute"
      />
    );
  if (label === "进行中")
    return (
      <span
        role="status"
        aria-label="进行中"
        className="flex ui-icon-14 shrink-0 items-center justify-center text-info-ink"
      >
        <Spinner className="ui-icon-12" />
      </span>
    );
  if (label === "已完成") return <EntryStatusIcon status="completed" />;
  return (
    <span
      role="img"
      aria-label="待办"
      className="flex ui-icon-14 shrink-0 items-center justify-center"
    >
      <span className="ui-icon-12 rounded-pill border border-ink-mute" />
    </span>
  );
}

type Model =
  TaskProgressSummary | { tasks: readonly SessionTask[]; label: string };

function TaskRows({ tasks }: { tasks: readonly SessionTask[] }) {
  const [limit, setLimit] = useState(32);
  const tail = useRef<HTMLLIElement>(null);
  const more =
    limit < tasks.length && typeof IntersectionObserver !== "undefined";
  useEffect(() => {
    if (!more || !tail.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setLimit((n) => n + 32);
      },
      {
        root: tail.current.closest("[data-task-scroll]"),
        rootMargin: "160px 0px",
      },
    );
    observer.observe(tail.current);
    return () => observer.disconnect();
  }, [more, limit]);
  if (!tasks.length) return null;
  return (
    <ol className="px-2">
      {(more ? tasks.slice(0, limit) : tasks).map((task, i) => (
        <li
          ref={more && i === limit - 1 ? tail : undefined}
          key={task.id}
          data-task-row=""
          className="flex items-start gap-2 rounded-control py-1 text-ui-sm leading-[round(nearest,1.625em,1px)]"
        >
          <span className="flex h-[1lh] items-center">
            <TaskIndicator label={taskLabel(task)} />
          </span>
          <span
            className={`line-clamp-2 min-w-0 break-words ${task.status === "completed" ? "text-ink-mute line-through" : "text-ink-soft"}`}
          >
            {task.subject}
          </span>
        </li>
      ))}
    </ol>
  );
}

// Only measure during an explicit toggle. Read geometry before starting any animation.
function deal(panel: HTMLElement, opening: boolean) {
  const list = panel.firstElementChild;
  if (
    !list ||
    !panel.animate ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return [];
  const box = list.getBoundingClientRect();
  if (!box.height) return [];
  const visible = [];
  for (const row of list.querySelectorAll<HTMLElement>(
    "[data-task-row],button",
  )) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= box.bottom) break;
    if (rect.bottom > box.top && rect.height)
      visible.push({ row, dy: box.top - rect.top - rect.height / 2 });
  }
  const gap = Math.min(68, 400 / Math.max(1, visible.length - 1));
  const duration = 360 + gap * Math.max(0, visible.length - 1);
  const timing = {
    fill: "both" as const,
    direction: opening ? ("normal" as const) : ("reverse" as const),
  };
  const height = panel.animate(
    [
      { height: "0px" },
      { height: box.height + "px", offset: 0.82 },
      { height: box.height + "px" },
    ],
    { ...timing, duration, easing: "cubic-bezier(.19,.86,.25,1)" },
  );
  return [
    height,
    ...visible.map(({ row, dy }, index) => {
      const delay = (opening ? visible.length - 1 - index : index) * gap;
      return row.animate(
        [
          { transform: `translateY(${dy}px) scale(.64,.06)`, opacity: 0 },
          {
            transform: `translateY(${dy * 0.8}px) scale(.86,.48)`,
            opacity: 0.96,
            backgroundColor: "var(--color-selected)",
            offset: 0.22,
          },
          {
            transform: "none",
            opacity: 1,
            backgroundColor: "transparent",
            offset: 0.82,
          },
          { transform: "none", opacity: 1, backgroundColor: "transparent" },
        ],
        {
          ...timing,
          duration: 360,
          delay,
          endDelay: Math.max(0, duration - 360 - delay),
          easing: "cubic-bezier(.24,.6,.31,1)",
        },
      );
    }),
  ];
}

export function StatusTaskProgress({ model }: { model: Model }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [mounted, mount] = useState(false);
  const [completedOpen, setCompletedOpen] = useState(
    () => ("tasks" in model ? model.tasks.length : model.total) <= 6,
  );
  const panel = useRef<HTMLDivElement>(null);
  const motion = useRef<Animation[]>([]);
  const tasks = "tasks" in model ? model.tasks : undefined;
  const entries = "entries" in model ? model.entries : undefined;
  const { pending, completed } = useMemo(() => {
    const pending: SessionTask[] = [],
      completed: SessionTask[] = [];
    const source =
      tasks ??
      entries?.map((entry, i) => ({
        id: String(i),
        subject: entry.content,
        status: entry.status,
      })) ??
      [];
    for (const task of source)
      (task.status === "completed" ? completed : pending).push(task);
    return { pending, completed };
  }, [tasks, entries]);
  const total = pending.length + completed.length;
  const label =
    "label" in model
      ? model.label
      : model.completed
        ? "已完成"
        : model.current?.status === "in_progress"
          ? "进行中"
          : "待处理";
  const tone =
    label === "已完成"
      ? "text-ok-ink"
      : label === "已中断"
        ? "text-danger-ink"
        : label === "进行中"
          ? "text-info-ink"
          : "text-warn-ink";
  useLayoutEffect(
    () => () => {
      for (const a of motion.current) a.cancel();
      motion.current = [];
    },
    [],
  );
  useLayoutEffect(() => {
    if (!mounted || !panel.current) {
      for (const a of motion.current) a.cancel();
      motion.current = [];
      return;
    }
    const running = motion.current;
    if (running.length) for (const a of running) a.reverse();
    else motion.current = deal(panel.current, open);
    const finish = () => {
      // Keep the zero-height fill until React has removed the rows.
      if (!open) return mount(false);
      for (const a of motion.current) a.cancel();
      motion.current = [];
    };
    const first = motion.current[0];
    if (first) first.onfinish = finish;
    else finish();
    return () => {
      if (first) first.onfinish = null;
    };
  }, [mounted, open]);
  if (!total) return null;
  const toggle = () => {
    mount(true);
    setOpen((v) => !v);
  };
  return (
    <section
      className="border-b border-line py-2 last:border-b-0 last:pb-0"
      data-task-progress=""
    >
      <NavigationRow
        layout="tree"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
        className="text-ink-mute"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={`ui-icon-12 ${treeChevronClass} ${open ? "rotate-90" : ""}`}
        />
        <span>任务进度</span>
        <span className={tone}>
          {completed.length}/{total}
        </span>
        <span className={`ml-auto ${tone}`}>{label}</span>
      </NavigationRow>
      <div className="flex cursor-pointer px-2 py-1.5" onClick={toggle}>
        <ProgressBar
          label="任务完成进度"
          value={completed.length}
          max={total}
          className="h-1 w-full"
        />
      </div>
      <div
        ref={panel}
        id={id}
        inert={!open}
        aria-hidden={!open}
        className="overflow-hidden"
      >
        {mounted && (
          <div
            data-task-scroll=""
            className="max-h-[min(40dvh,18rem)] overflow-y-auto overscroll-contain will-change-transform"
          >
            <TaskRows tasks={pending} />
            {completed.length > 0 &&
              (pending.length === 0 ? (
                <TaskRows tasks={completed} />
              ) : (
                <>
                  <NavigationRow
                    layout="tree"
                    aria-expanded={completedOpen}
                    aria-controls={id + "-done"}
                    onClick={() => setCompletedOpen((v) => !v)}
                    className="text-ink-mute"
                  >
                    <ChevronRightIcon
                      aria-hidden="true"
                      className={`ui-icon-12 ${treeChevronClass} ${completedOpen ? "rotate-90" : ""}`}
                    />
                    <span>已完成 {completed.length} 项</span>
                  </NavigationRow>
                  <TreeBranch id={id + "-done"} open={completedOpen}>
                    <TaskRows tasks={completed} />
                  </TreeBranch>
                </>
              ))}
          </div>
        )}
      </div>
    </section>
  );
}
