import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { NavigationRow } from "./NavigationRow.tsx";
import { CapabilityCardEdge } from "./CapabilityCardEdge.tsx";

export const capabilityGridClass =
  "grid grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] gap-2.5";

export function CapabilityCard({
  name,
  description,
  icon,
  toggle,
  isEnabled,
  actions,
  metadata,
  status,
  onDetail,
  detailLabel,
  detailDisabled,
}: {
  readonly name: string;
  readonly description?: string;
  readonly icon: ReactNode;
  readonly toggle?: ReactNode;
  readonly isEnabled: boolean;
  readonly actions?: ReactNode;
  readonly metadata?: string;
  readonly status?: string;
  readonly onDetail?: (button: HTMLButtonElement) => void;
  readonly detailLabel?: string;
  readonly detailDisabled?: boolean;
}) {
  const viewport = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);
  const [isReading, setIsReading] = useState(false);
  useLayoutEffect(() => {
    const clip = viewport.current;
    const content = text.current;
    if (!isReading || !clip || !content) return;
    const measure = () =>
      setOverflow(Math.max(0, content.offsetWidth - clip.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(clip);
    observer.observe(content);
    return () => observer.disconnect();
  }, [description, isReading]);
  const animation = {
    "--description-offset": `-${overflow}px`,
    "--description-duration": `${Math.max(1200, overflow * 28)}ms`,
  } as CSSProperties;
  const heading = (
    <span className="capability-card-content flex min-w-0 items-center gap-2">
      <span className="grid size-7 shrink-0 place-items-center rounded-control bg-skill-reference-lilac/10 text-skill-reference-lilac">
        {icon}
      </span>
      <span
        className="min-w-0 truncate text-ui-base font-semibold"
        data-hint={name}
      >
        {name}
      </span>
    </span>
  );
  return (
    <article
      aria-label={name}
      onMouseEnter={() => setIsReading(true)}
      onMouseLeave={(event) =>
        setIsReading(event.currentTarget.contains(document.activeElement))
      }
      onFocus={() => setIsReading(true)}
      onBlur={(event) =>
        setIsReading(
          event.currentTarget.contains(event.relatedTarget) ||
            event.currentTarget.matches(":hover"),
        )
      }
      className="capability-card-motion group/capability-card grid h-full min-w-0 grid-rows-[auto_auto_auto] gap-1.5 rounded-popover border border-line bg-surface px-3 py-2.5 transition-colors hover:border-line-strong focus-within:border-line-strong"
    >
      {isEnabled && <CapabilityCardEdge />}
      <div className="flex min-w-0 items-center gap-2">
        {onDetail ? (
          <NavigationRow
            layout="compound"
            className="items-center gap-2"
            aria-label={detailLabel ?? `查看 ${name} 详情`}
            onClick={(event) => onDetail(event.currentTarget)}
            disabled={detailDisabled}
          >
            {heading}
          </NavigationRow>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {heading}
          </div>
        )}
        {toggle && <div className="flex shrink-0 items-center">{toggle}</div>}
      </div>
      <span
        ref={viewport}
        className="block h-[1lh] min-w-0 overflow-hidden whitespace-nowrap text-ui-caption text-ink-mute"
      >
        <span
          ref={text}
          style={overflow > 0 ? animation : undefined}
          className={
            overflow > 0
              ? "inline-block whitespace-nowrap motion-safe:group-hover/capability-card:translate-x-(--capability-description-x) motion-safe:group-has-[button:focus-visible]/capability-card:translate-x-(--capability-description-x) transition-[--capability-description-x] duration-0 ease-linear motion-safe:group-hover/capability-card:[--capability-description-x:var(--description-offset)] motion-safe:group-hover/capability-card:duration-(--description-duration) motion-safe:group-has-[button:focus-visible]/capability-card:[--capability-description-x:var(--description-offset)] motion-safe:group-has-[button:focus-visible]/capability-card:duration-(--description-duration)"
              : "inline-block whitespace-nowrap"
          }
        >
          {description}
        </span>
      </span>
      <div className="flex min-h-6 min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-ui-caption text-ink-mute">
          {metadata && (
            <span className="truncate" data-hint={metadata}>
              {metadata}
            </span>
          )}
          {status && (
            <span
              className="min-w-0 max-w-full shrink-0 truncate text-warn-ink"
              data-hint={status}
            >
              {status}
            </span>
          )}
        </div>
        {actions && <div className="flex shrink-0 items-center">{actions}</div>}
      </div>
    </article>
  );
}
