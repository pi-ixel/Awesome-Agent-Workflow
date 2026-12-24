/** 界面各处共用的小块。 */
import { useMemo, type ReactNode } from "react";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { Spinner, StatusDot } from "../../../shared/ui/controls.tsx";
import { FolderGlyph } from "../../../shared/ui/icons.tsx";
import { markdownPlainText } from "../../../shared/ui/markdown/plainText.ts";
import { statusOf, statusText, type Matter } from "../matters/model.ts";
import { useAsking, useIsThinking, useProjects } from "./supervisorHooks.ts";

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

/** 事项现在怎么样；在动的转圈，要用户处理的亮起来。 */
export function MatterMark({
  matter,
  hasText = true,
}: {
  readonly matter: Matter;
  readonly hasText?: boolean;
}) {
  const isThinking = useIsThinking(matter.id);
  const isAsking = useAsking().includes(matter.id);
  const label = statusText(matter, isThinking, isAsking);
  const status = statusOf(matter);
  const isMoving =
    !isAsking &&
    (isThinking ||
      (status === "active" &&
        matter.works.some((work) => work.status === "running")));
  const tone = isAsking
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
    <h3 className="text-ui-caption font-medium text-ink-soft" data-hint={hint}>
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
