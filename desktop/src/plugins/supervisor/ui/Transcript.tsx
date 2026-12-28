/** 存在本机的对话内容，只读：会话还没接上时先看它，换过一段的也用它接在前面。 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import type { SessionRecordTurn } from "../../host/types.ts";
import type { Matter } from "../matters/model.ts";
import {
  segmentReason,
  type SeedTurn,
  type Segment,
  type ThreadSeed,
} from "../threads/threads.ts";
import { timeText, useSupervisor } from "./supervisorHooks.ts";

function useTranscripts(segments: readonly Segment[]) {
  const { threads } = useSupervisor();
  const [read, setRead] = useState<
    Readonly<Record<string, readonly SessionRecordTurn[]>>
  >({});
  const wanted = segments.map(({ sessionId }) => sessionId).join(" ");
  useEffect(() => {
    let isCurrent = true;
    for (const segment of segments)
      void threads.transcript(segment).then(
        (turns) => {
          if (isCurrent)
            setRead((all) => ({ ...all, [segment.sessionId]: turns }));
        },
        () => {
          if (isCurrent)
            setRead((all) => ({ ...all, [segment.sessionId]: [] }));
        },
      );
    return () => {
      isCurrent = false;
    };
    // 几段的内容只跟着是哪几段变。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, wanted]);
  return {
    read,
    isReading: segments.some(({ sessionId }) => !read[sessionId]),
  };
}

function Divider({ at, text }: { readonly at: number; readonly text: string }) {
  return (
    <p className="flex items-center gap-3 text-ui-sm text-ink-mute">
      <span className="h-px flex-1 bg-line" />
      {timeText(at)} · {text}
      <span className="h-px flex-1 bg-line" />
    </p>
  );
}

/** 从这里起是新的一段，写明为什么换。 */
function SegmentLine({ segment }: { readonly segment: Segment }) {
  return segment.reason ? (
    <Divider at={segment.at} text={segmentReason(segment.reason)} />
  ) : null;
}

/** 说过的几轮，只会在后面增加，用位置区分。 */
function Turns({ turns }: { readonly turns: readonly SeedTurn[] }) {
  return turns.map((turn, index) => (
    <div key={index} className="flex flex-col gap-3">
      {turn.user && turn.isNotice && (
        <p className="text-ui-base text-ink-mute">{turn.user}</p>
      )}
      {turn.user && !turn.isNotice && (
        <p className="ml-auto max-w-[85%] rounded-popover bg-raised px-3.5 py-2 text-ui-base whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
          {turn.user}
        </p>
      )}
      {turn.assistant && <MarkdownView text={turn.assistant} />}
    </div>
  ));
}

/** 接在现在这段前面的：换了一段，看到的仍是同一个对话；再早的点了才读。 */
export function EarlierSegments({
  earlier,
  current,
  origin,
}: {
  /** 旧的在前，至少一段。 */
  readonly earlier: readonly Segment[];
  readonly current: Segment;
  /** 第一段前面的内容。 */
  readonly origin?: ReactNode;
}) {
  const [isAll, setAll] = useState(false);
  const shown = isAll ? earlier : earlier.slice(-1);
  const { read, isReading } = useTranscripts(shown);
  return (
    <section aria-label="以前的对话" className="flex flex-col gap-5">
      {shown.length < earlier.length ? (
        <TextLink
          className="self-center text-ui-sm text-ink-mute"
          onClick={() => setAll(true)}
        >
          更早的对话
        </TextLink>
      ) : (
        origin
      )}
      {shown.map((segment) => (
        <Fragment key={segment.sessionId}>
          <SegmentLine segment={segment} />
          <Turns turns={read[segment.sessionId] ?? []} />
        </Fragment>
      ))}
      {isReading && (
        <Spinner className="ui-icon-14 self-center text-ink-mute" />
      )}
      <SegmentLine segment={current} />
    </section>
  );
}

/** 用户提出这件事时的原话；定时任务和它自己发现的没有。 */
function askedText({ origin: { kind, text } }: Matter): string {
  if (kind === "schedule" || kind === "found") return "";
  if (kind !== "legacy") return text;
  // 旧版把来由写成一句话。
  const said = "你说：";
  return text.startsWith(said) ? text.slice(said.length) : "";
}

/** 事项对话的开头：这件事当时是怎么谈的。 */
export function MatterOrigin({
  matter,
  seed,
}: {
  readonly matter: Matter;
  readonly seed?: ThreadSeed;
}) {
  const asked = askedText(matter);
  return (
    <section aria-label="这件事的来由" className="flex flex-col gap-5">
      <Turns
        turns={seed?.turns ?? (asked ? [{ user: asked, assistant: "" }] : [])}
      />
      <Divider at={matter.createdAt} text="记成了事项" />
    </section>
  );
}

export function Transcript({
  lead,
  segments,
  footer,
}: {
  readonly lead?: ReactNode;
  readonly segments: readonly Segment[];
  readonly footer?: ReactNode;
}) {
  const { read, isReading } = useTranscripts(segments);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 从最近说的看起。
  useEffect(() => {
    const box = scrollRef.current;
    if (!isReading && box) box.scrollTop = box.scrollHeight;
  }, [isReading]);
  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-5">
        {lead}
        {segments.map((segment) => (
          <section key={segment.sessionId} className="flex flex-col gap-5">
            <SegmentLine segment={segment} />
            <Turns turns={read[segment.sessionId] ?? []} />
          </section>
        ))}
        {isReading && (
          <Spinner className="ui-icon-14 self-center text-ink-mute" />
        )}
        {footer}
      </div>
    </div>
  );
}
