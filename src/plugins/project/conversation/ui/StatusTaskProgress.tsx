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

const smooth = (t: number) => t * t * (3 - 2 * t);

function trajectory(from: number, velocity: number, target: number) {
  const delta = target - from;
  const duration = 380 * Math.max(0.32, Math.sqrt(Math.abs(delta)));
  // Carry momentum through a reversal, keeping the cubic inside [0, 1].
  const slope =
    Math.sign(velocity) *
    Math.min(
      Math.abs(velocity * duration),
      3 * (velocity > 0 ? 1 - from : from),
    );
  return {
    duration,
    position: (u: number) =>
      from + delta * smooth(u) + slope * u * (1 - u) ** 2,
    velocity: (u: number) =>
      (6 * delta * u * (1 - u) + slope * (1 - u) * (1 - 3 * u)) / duration,
  };
}

type Motion = { animations: Animation[]; path: ReturnType<typeof trajectory> };

function stop(motion: Motion | null) {
  motion?.animations.forEach((animation) => animation.cancel());
}

function deal(panel: HTMLElement, opening: boolean, previous: Motion | null) {
  const elapsed = Number(previous?.animations[0]?.currentTime ?? 0);
  const u = previous ? Math.min(1, elapsed / previous.path.duration) : 0;
  const path = trajectory(
    previous?.path.position(u) ?? (opening ? 0 : 1),
    previous?.path.velocity(u) ?? 0,
    opening ? 1 : 0,
  );
  // Measure untransformed rows and replace the old motion before the next paint.
  stop(previous);
  const list = panel.firstElementChild;
  if (
    !list ||
    !panel.animate ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return null;
  const box = list.getBoundingClientRect();
  if (!box.height) return null;
  const visible = [];
  for (const row of list.querySelectorAll<HTMLElement>(
    "[data-task-row],button",
  )) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= box.bottom) break;
    if (rect.bottom > box.top && rect.height)
      visible.push({ row, dy: box.top - rect.top - rect.height / 2 });
  }
  // Sample one shared timeline so the frame and cards stay in sync.
  const steps = Math.ceil(path.duration / 8);
  const progress = Array.from({ length: steps + 1 }, (_, i) =>
    path.position(i / steps),
  );
  const timing = { duration: path.duration, fill: "both" as const };
  const height = panel.animate(
    progress.map((x) => ({ height: box.height * smooth(x) + "px" })),
    timing,
  );
  const gap = 0.21 / Math.max(2, visible.length - 1);
  const rows = visible.map(({ row, dy }, index) => {
    const delay = (visible.length - 1 - index) * gap;
    return row.animate(
      progress.map((x) => {
        const t = Math.min(1, Math.max(0, (x - delay) / 0.79));
        const p = smooth(t);
        const y = dy * (1 - p) ** 2;
        return {
          transform:
            p >= 0.99999
              ? "none"
              : `translateY(${y}px) scale(${0.64 + 0.36 * p},${0.06 + 0.94 * p})`,
          opacity: Math.min(1, t * 3),
          backgroundColor:
            p === 0 || p === 1
              ? "transparent"
              : `color-mix(in srgb, var(--color-selected) ${Math.sin(Math.PI * p) * 80}%, transparent)`,
        };
      }),
      timing,
    );
  });
  return { animations: [height, ...rows], path };
}

export function StatusTaskProgress({ model }: { model: Model }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [mounted, mount] = useState(false);
  const [completedOpen, setCompletedOpen] = useState(
    () => ("tasks" in model ? model.tasks.length : model.total) <= 6,
  );
  const panel = useRef<HTMLDivElement>(null);
  const motion = useRef<Motion | null>(null);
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
  useLayoutEffect(() => () => stop(motion.current), []);
  useLayoutEffect(() => {
    if (!mounted || !panel.current) {
      stop(motion.current);
      motion.current = null;
      return;
    }
    motion.current = deal(panel.current, open, motion.current);
    const finish = () => {
      // Keep the zero-height fill until React has removed the rows.
      if (!open) return mount(false);
      stop(motion.current);
      motion.current = null;
    };
    const first = motion.current?.animations[0];
    if (first) first.addEventListener("finish", finish);
    else finish();
    return () => {
      first?.removeEventListener("finish", finish);
    };
  }, [mounted, open]);
  if (!total) return null;
  const toggle = () => {
    mount(true);
    setOpen((v) => !v);
  };
  return (
    <section data-status-rows="" data-task-progress="">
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
