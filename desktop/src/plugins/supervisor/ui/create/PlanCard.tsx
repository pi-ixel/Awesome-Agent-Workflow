/**
 * 新建 Bot 的稿子：一句话说它是干什么的，下面分块，一次展开一块。
 * 哪里不对就在哪里写，回车去下一处拿不准的；写完一起交给 Supervisor 改。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { TextSpot } from "../../../../shared/ui/TextSpot.tsx";
import { fieldSurfaceClass } from "../../../../shared/ui/inputStyles.ts";
import {
  ChevronRightIcon,
  PencilIcon,
  PlusIcon,
} from "../../../../shared/ui/icons.tsx";
import {
  addedTo,
  editsOf,
  findPlace,
  freshParts,
  nextUnsure,
  piecesOf,
  placeOf,
  plainOf,
  sectionsOf,
  unsureOf,
  type BotPlan,
  type PlanLine,
  type PlanSection,
} from "../../bots/plan.ts";
import { FacePicker } from "../settings/FacePicker.tsx";
import { useIsThinking, useRun, useSupervisor } from "../supervisorHooks.ts";

/** 点哪处、写完去哪，由整份稿子管。 */
interface Editing {
  readonly plan: BotPlan;
  /** 正在写的那一处。 */
  readonly at: string | null;
  readonly open: (place: string) => void;
  /** 写完一处；goOn 时接着去下一处拿不准的。text 为 null 是不改。 */
  readonly finish: (place: string, text: string | null, goOn: boolean) => void;
}

export function PlanCard({ threadId }: { readonly threadId: string }) {
  const { plans } = useSupervisor();
  const plan = useStore(plans.store, (state) => state.plans[threadId]);
  // 换了一版，从头展开。
  return plan?.status === "open" ? <Card key={plan.at} plan={plan} /> : null;
}

const isField = (target: unknown): target is HTMLTextAreaElement =>
  target instanceof HTMLTextAreaElement;

/** 刚交来时展开哪一块：改稿之后是动过的，否则是第一块。 */
const firstOpen = (sections: readonly PlanSection[]) =>
  Math.max(
    0,
    sections.findIndex(({ lines }) =>
      lines.some(({ was }) => was !== undefined),
    ),
  );

function Card({ plan }: { readonly plan: BotPlan }) {
  const { plans, creation } = useSupervisor();
  const { threadId } = plan;
  const run = useRun();
  const isThinking = useIsThinking(threadId);
  const [isWorking, setWorking] = useState(false);
  const sections = sectionsOf(plan);
  const [open, setOpen] = useState<number | null>(() => firstOpen(sections));
  const [at, setAt] = useState<string | null>(null);
  const isBusy = isThinking || isWorking;
  const unsure = unsureOf(plan);
  const edits = editsOf(plan);

  const go = (to: { readonly place: string; readonly section: number }) => {
    setOpen(to.section);
    setAt(to.place);
  };
  const finish: Editing["finish"] = (place, text, goOn) => {
    setAt(null);
    // 空着要填的、自己加的，没写就当没动过。
    const isBlank = text === "" && !findPlace(plan, place)?.original;
    if (text !== null) plans.note(threadId, place, isBlank ? undefined : text);
    const now = plans.get(threadId);
    const next = goOn && now ? nextUnsure(now, place) : undefined;
    // 空着没填的那处不来回打转。
    if (next && next.place !== place) go(next);
  };
  /** 写过的先改，没有要改的就建；刚写完的那处也算。 */
  const act = () => {
    const hasEdits = editsOf(plans.get(threadId) ?? plan).length > 0;
    setWorking(true);
    void run(
      hasEdits ? creation.submit(threadId) : creation.make(threadId),
    ).finally(() => setWorking(false));
  };
  const countIn = (
    items: readonly { readonly section: number }[],
    section: number,
  ) => items.filter((item) => item.section === section).length;

  return (
    <section
      aria-label={`「${plan.name}」的稿子`}
      aria-busy={isBusy}
      className="w-full rounded-popover border border-line-strong bg-surface"
      // 正写着一处时点别处：松手之后才收起输入框，不然这一下会因为卡片变矮点空。
      onMouseDown={(event) => {
        if (at !== null && !isField(event.target)) event.preventDefault();
      }}
      onClickCapture={(event) => {
        if (isField(document.activeElement) && !isField(event.target))
          document.activeElement.blur();
      }}
    >
      <header className="flex items-start gap-3 px-6 pt-5 pb-4">
        <FacePicker
          look={plan.look}
          isMain={false}
          size="shelf"
          onChange={(look) => plans.setLook(threadId, look)}
        />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-ui-base font-semibold text-ink">
            {plan.name}
          </h3>
          <p className="text-ui-base leading-relaxed [overflow-wrap:anywhere] text-ink-soft">
            {plan.duty}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!isBusy && unsure.length > 0 && (
            <ActionButton
              tone="ghost"
              size="dialog"
              data-hint="去下一处"
              onClick={() => {
                const next = nextUnsure(plans.get(threadId) ?? plan);
                if (next) go(next);
              }}
            >
              {unsure.length} 处拿不准
            </ActionButton>
          )}
          <ActionButton
            tone="primary"
            size="dialog"
            disabled={isBusy}
            onClick={act}
          >
            {edits.length ? "照我写的改" : "创建"}
          </ActionButton>
        </div>
      </header>
      <div
        className={`transition-opacity ${isBusy ? "pointer-events-none opacity-50" : ""}`}
      >
        {sections.map((section, index) => (
          <Section
            key={section.name}
            section={section}
            index={index}
            isOpen={open === index}
            unsure={countIn(unsure, index)}
            edited={countIn(edits, index)}
            editing={{ plan, at, open: (place) => setAt(place), finish }}
            onToggle={() => {
              setAt(null);
              setOpen(open === index ? null : index);
            }}
          />
        ))}
      </div>
    </section>
  );
}

const blankLine: PlanLine = { text: "" };
/** 每一行同样大小、同样圆角，悬停时整行变色。 */
const lineClass =
  "min-h-9 w-full rounded-control px-2 py-1 text-ui-base leading-relaxed";

/** 一句占一行：整行都能点，行尾的铅笔说明能改，键盘从它进去。 */
function Row({
  children,
  onEdit,
}: {
  readonly children: ReactNode;
  readonly onEdit: () => void;
}) {
  return (
    <li
      className={`group/line flex cursor-text items-start gap-2 hover:bg-surface-hover ${lineClass} pr-1`}
      onClick={(event) => {
        const { target } = event;
        if (target instanceof Element && !target.closest("button, textarea"))
          onEdit();
      }}
    >
      <div className="min-w-0 flex-1 self-center [overflow-wrap:anywhere] text-ink">
        {children}
      </div>
      <IconButton
        iconSize="compact"
        aria-label="改这一句"
        data-hint="改这一句"
        className="shrink-0 text-ink-ghost! group-hover/line:text-ink! focus-visible:text-ink!"
        onClick={onEdit}
      >
        <PencilIcon className="ui-icon-14" />
      </IconButton>
    </li>
  );
}

function Section({
  section: { name, lines },
  index,
  isOpen,
  unsure,
  edited,
  editing,
  onToggle,
}: {
  readonly section: PlanSection;
  readonly index: number;
  readonly isOpen: boolean;
  readonly unsure: number;
  readonly edited: number;
  readonly editing: Editing;
  readonly onToggle: () => void;
}) {
  const { notes } = editing.plan;
  const added = addedTo(editing.plan, index);
  const changed = lines.filter(({ was }) => was !== undefined).length;
  /** 收着时写第一句，用户写过的按他写的。 */
  const gist =
    notes[placeOf(index, 0)] ||
    piecesOf(lines[0]!.text)
      .map(
        (piece, at) =>
          notes[placeOf(index, 0, at)] ||
          (piece.kind === "ask" ? `（${piece.text}）` : piece.text),
      )
      .join("");
  return (
    <section aria-label={name} className="border-t border-line">
      <NavigationRow
        layout="compound"
        aria-expanded={isOpen}
        className="min-h-11 w-full items-center gap-2 px-6 text-ui-base hover:bg-surface-hover"
        onClick={onToggle}
      >
        <ChevronRightIcon
          aria-hidden={true}
          className={`ui-icon-14 shrink-0 text-ink-mute transition-transform ${isOpen ? "rotate-90" : ""}`}
        />
        <span className="shrink-0 font-semibold text-ink">{name}</span>
        <span className="min-w-0 flex-1 truncate text-ui-sm text-ink-mute">
          {!isOpen && gist}
        </span>
        {edited > 0 && (
          <span className="shrink-0 text-ui-sm text-info-ink">
            你写了 {edited} 处
          </span>
        )}
        {changed > 0 && (
          <span className="shrink-0 text-ui-sm text-ok-ink">
            改了 {changed} 处
          </span>
        )}
        {unsure > 0 && (
          <span className="shrink-0 text-ui-sm text-skill-reference-lilac">
            {unsure} 处拿不准
          </span>
        )}
      </NavigationRow>
      {isOpen && (
        // 画成一个能写字的框：看得出里面的字都能改。
        <ul className="mx-6 mb-4 flex flex-col rounded-control border border-line-strong bg-base p-1">
          {lines.map((line, at) => (
            <Sentence
              key={at}
              line={line}
              place={placeOf(index, at)}
              editing={editing}
            />
          ))}
          {added.places.map((place) => (
            <Sentence
              key={place}
              line={blankLine}
              place={place}
              editing={editing}
            />
          ))}
          {editing.at === added.next ? (
            <li className={lineClass}>
              <Field place={added.next} editing={editing} isLine />
            </li>
          ) : (
            <li>
              <NavigationRow
                layout="compound"
                className={`${lineClass} cursor-text items-center gap-1.5 text-ink-mute hover:bg-surface-hover hover:text-ink`}
                onClick={() => editing.open(added.next)}
              >
                <PlusIcon aria-hidden={true} className="ui-icon-14 shrink-0" />
                加一句
              </NavigationRow>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

function Sentence({
  line: { text, was },
  place,
  editing,
}: {
  readonly line: PlanLine;
  readonly place: string;
  readonly editing: Editing;
}) {
  const { plan, at, open } = editing;
  const plain = plainOf(text);
  const whole = plan.notes[place];
  if (at === place)
    return (
      <li className={lineClass}>
        <Field place={place} editing={editing} isLine />
      </li>
    );
  if (whole !== undefined && whole !== plain)
    return (
      <Row onEdit={() => open(place)}>
        <span
          className={whole ? "text-info-ink" : "text-ink-mute line-through"}
        >
          {whole || plain}
        </span>
      </Row>
    );
  const pieces = piecesOf(text);
  const writing = pieces.find((_, index) => at === `${place}.${index}`);
  return (
    <Row onEdit={() => open(place)}>
      {pieces.map((piece, index) => {
        const key = `${place}.${index}`;
        if (at === key)
          return <Field key={key} place={key} editing={editing} />;
        if (piece.kind === "text")
          return (
            <span key={key} data-hint={was ? `原来：${was}` : undefined}>
              {freshParts(piece.text, was).map((part, at) =>
                part.isFresh ? (
                  <mark
                    key={at}
                    className="rounded-control bg-ok-bg px-1 text-ok-ink"
                  >
                    {part.text}
                  </mark>
                ) : (
                  part.text
                ),
              )}
            </span>
          );
        const note = plan.notes[key];
        const look =
          note !== undefined && note !== piece.text
            ? "border-b-2 border-info-ink text-info-ink"
            : note !== undefined
              ? ""
              : piece.kind === "ask"
                ? "mx-1 first:ml-0 rounded-control border border-dashed border-warn-ink px-2 leading-normal text-warn-ink hover:bg-warn-bg"
                : "border-b-2 border-skill-reference-lilac font-medium hover:bg-skill-reference-lilac/15";
        return (
          <TextSpot
            key={key}
            data-hint={piece.why}
            className={`cursor-text ${look}`}
            onClick={() => open(key)}
          >
            {note || piece.text}
          </TextSpot>
        );
      })}
      {writing && writing.kind !== "text" && (
        <span
          role="note"
          className="mt-0.5 mb-1 block text-ui-sm leading-normal text-ink-mute"
        >
          {writing.why}
        </span>
      )}
    </Row>
  );
}

/** 就地写：打开时选中原来的字，打字就换掉；回车去下一处，Esc 不改。 */
function Field({
  place,
  editing: { plan, finish },
  isLine = false,
}: {
  readonly place: string;
  readonly editing: Editing;
  readonly isLine?: boolean;
}) {
  const original = findPlace(plan, place)?.original ?? "";
  const [text, setText] = useState(() => plan.notes[place] ?? original);
  const field = useRef<HTMLTextAreaElement>(null);
  const isOver = useRef(false);
  useEffect(() => {
    const element = field.current!;
    element.focus({ preventScroll: true });
    const end = element.value.length;
    element.setSelectionRange(isLine ? end : 0, end);
    element.scrollIntoView({ block: "nearest" });
  }, [isLine]);
  const end = (next: string | null, goOn: boolean) => {
    if (isOver.current) return;
    isOver.current = true;
    finish(place, next, goOn);
  };
  const written = () => text.replace(/\s*\n\s*/g, " ").trim();
  return (
    <textarea
      ref={field}
      rows={1}
      aria-label={isLine ? "改这一句" : "改这一处"}
      placeholder={!isLine || !original ? "写在这里" : "清空就是不要这句"}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => end(written(), false)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          end(written(), !isLine);
        } else if (event.key === "Escape") {
          event.stopPropagation();
          end(null, false);
        }
      }}
      className={`${fieldSurfaceClass} field-sizing-content resize-none px-2 py-0.5 align-middle text-ui-base leading-relaxed ${isLine ? "w-full" : "mx-0.5 max-w-full min-w-32"}`}
    />
  );
}
