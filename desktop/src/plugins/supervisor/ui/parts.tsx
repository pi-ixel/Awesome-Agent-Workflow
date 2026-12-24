/** 界面各处共用的小块。 */
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { Spinner, StatusDot } from "../../../shared/ui/controls.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { FolderGlyph } from "../../../shared/ui/icons.tsx";
import { markdownPlainText } from "../../../shared/ui/markdown/plainText.ts";
import { statusOf, statusText, type Matter } from "../matters/model.ts";
import { hasNotice, isUnread } from "./notice.ts";
import {
  useAsking,
  useIsThinking,
  useProjects,
  useSupervisor,
} from "./supervisorHooks.ts";

export const iconClass =
  "rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink";

/** Agent 写的内容在一两行的预览里去掉标记，点开再按格式显示。 */
export const MarkdownLine = ({ text }: { readonly text: string }) =>
  useMemo(() => markdownPlainText(text), [text]);

export function ProjectTag({ path }: { readonly path: string }) {
  const projects = useProjects();
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1 text-ui-sm text-ink-mute"
      {...hintTooltipProps(path)}
    >
      <FolderGlyph
        isExpanded={false}
        className="ui-icon-12 shrink-0 text-ink-mute"
      />
      <span className="min-w-0 truncate">{projects.name(path)}</span>
    </span>
  );
}

/** 长内容先显示几行，放不下时能展开，不悄悄截掉。 */
export function Clamped({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);
  const [isLong, setLong] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || isOpen) return;
    const measure = () =>
      setLong(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [children, isOpen]);
  return (
    <div className="flex flex-col items-start gap-0.5">
      <div
        ref={ref}
        className={`w-full ${isOpen ? "" : "max-h-32 overflow-hidden"} ${isLong && !isOpen ? "[mask-image:linear-gradient(to_bottom,black_70%,transparent)]" : ""}`}
      >
        {children}
      </div>
      {isLong && (
        <TextLink className="text-ui-sm" onClick={() => setOpen(!isOpen)}>
          {isOpen ? "收起" : "展开"}
        </TextLink>
      )}
    </div>
  );
}

/**
 * 事项现在怎么样；在动的转圈。
 * 带文字的是状态本身；侧栏里只有一个点，亮不亮看有没有没看过的新情况。
 */
export function MatterMark({
  matter,
  hasText = true,
}: {
  readonly matter: Matter;
  readonly hasText?: boolean;
}) {
  const isThinking = useIsThinking(matter.id);
  const isAsking = useAsking().includes(matter.id);
  const { threads } = useSupervisor();
  const isLit = useStore(threads.store, (state) => hasNotice(state, matter));
  const isReplied = useStore(threads.store, (state) =>
    isUnread(state, matter.id),
  );
  const label = statusText(matter, isThinking, isAsking);
  const status = statusOf(matter);
  const isMoving =
    !isAsking &&
    (isThinking ||
      (status === "active" &&
        matter.works.some((work) => work.status === "running")));
  const statusTone = isAsking
    ? "warn"
    : status === "waiting"
      ? matter.waiting?.kind === "failed"
        ? "danger"
        : matter.waiting?.kind === "stopped"
          ? "neutral"
          : "warn"
      : status === "ended" && matter.outcome === "completed"
        ? "ok"
        : status === "idea"
          ? "info"
          : "neutral";
  const tone =
    hasText || status === "ended"
      ? statusTone
      : isLit
        ? statusTone === "neutral" && isReplied
          ? "info"
          : statusTone
        : "neutral";
  return (
    <span
      role="status"
      aria-label={label}
      className="flex shrink-0 items-center gap-1.5 text-ui-sm text-ink-soft"
      {...(hasText ? {} : hintTooltipProps(label))}
    >
      {isMoving ? (
        <Spinner className="ui-icon-12 text-ink-mute" />
      ) : (
        <StatusDot tone={tone} />
      )}
      {hasText && label}
    </span>
  );
}

export const SectionTitle = ({
  label,
  count,
  hint,
  children,
}: {
  readonly label: string;
  readonly count?: ReactNode;
  readonly hint?: string;
  readonly children?: ReactNode;
}) => (
  <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2">
    <h3 className="text-ui-caption font-semibold text-ink" data-hint={hint}>
      {label}
      {count !== undefined && (
        <span className="ml-1.5 font-normal text-ink-mute tabular-nums">
          {count}
        </span>
      )}
    </h3>
    {children && (
      <div className="flex shrink-0 items-center gap-0.5">{children}</div>
    )}
  </div>
);
