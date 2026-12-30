import { useContext, useRef, useState } from "react";
import type { AnnotationAnchor } from "../../../../shared/ui/AnnotationPopover.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { PencilIcon, QuoteIcon, XIcon } from "../../../../shared/ui/icons.tsx";
import type { ReplyQuote } from "../../composer/replyQuotes.ts";
import { ReplyQuoteNavigation } from "./replyQuoteView.ts";
import { ReplyQuotePopover } from "./ReplyQuotePopover.tsx";

const HINT_LENGTH = 400;
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const excerpt = (text: string) =>
  text.length > HINT_LENGTH ? `${text.slice(0, HINT_LENGTH)}…` : text;

/** 输入框上方待发送的引用：点文字回到原文，可改意见、可去掉。 */
export function ComposerReplyQuotes({
  quotes,
  onChange,
}: {
  readonly quotes: readonly ReplyQuote[];
  /** 返回没存下的原因。 */
  readonly onChange: (quotes: readonly ReplyQuote[]) => string | null;
}) {
  const jump = useContext(ReplyQuoteNavigation);
  const root = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{
    readonly id: string;
    readonly anchor: AnnotationAnchor;
  } | null>(null);
  if (!quotes.length) return null;
  const edited = quotes.find((quote) => quote.id === editing?.id);
  return (
    <div
      ref={root}
      role="group"
      aria-label="回复引用"
      className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto px-3 pt-3"
    >
      {quotes.map((item) => (
        <span
          key={item.id}
          className="inline-flex max-w-full items-center rounded-pill bg-ink/5 pr-1 text-ui-caption text-ink hover:bg-ink/10"
        >
          <ActionButton
            tone="ghost"
            type="button"
            aria-label={`回到原文：${flat(item.quote).slice(0, 60)}`}
            data-hint={excerpt(
              item.comment ? `${item.quote}\n\n${item.comment}` : item.quote,
            )}
            disabled={!jump}
            className={`min-w-12 max-w-64 gap-1.5 rounded-pill! px-2 py-1 hover:bg-transparent! ${item.comment ? "text-ink-mute" : ""}`}
            labelOverflow="truncate"
            leadingIcon={
              <QuoteIcon className="ui-icon-14 shrink-0 text-ink-mute" />
            }
            onClick={() => jump?.(item)}
          >
            {flat(item.quote)}
          </ActionButton>
          {item.comment && (
            <span className="max-w-56 min-w-12 truncate pr-1">
              {flat(item.comment)}
            </span>
          )}
          <IconButton
            iconSize="compact"
            aria-label={item.comment ? "修改意见" : "补充意见"}
            data-hint={item.comment ? "修改意见" : "补充意见"}
            className="flex shrink-0 items-center justify-center rounded-pill text-ink-mute hover:bg-ink/10 hover:text-ink"
            onClick={(event) => {
              const chip = event.currentTarget.parentElement!;
              const { left, width, top, bottom } = chip.getBoundingClientRect();
              setEditing({
                id: item.id,
                anchor: { x: left + width / 2, top, bottom },
              });
            }}
          >
            <PencilIcon className="ui-icon-12" />
          </IconButton>
          <IconButton
            iconSize="compact"
            aria-label="去掉这条引用"
            data-hint="去掉这条引用"
            className="flex shrink-0 items-center justify-center rounded-pill text-ink-mute hover:bg-ink/10 hover:text-ink"
            onClick={() =>
              onChange(quotes.filter((quote) => quote.id !== item.id))
            }
          >
            <XIcon className="ui-icon-12" />
          </IconButton>
        </span>
      ))}
      {editing && edited && (
        <ReplyQuotePopover
          key={edited.id}
          root={root}
          anchor={editing.anchor}
          quote={edited.quote}
          initialComment={edited.comment}
          saveLabel="保存"
          onClose={() => setEditing(null)}
          onSave={(comment) => {
            const error = onChange(
              quotes.map((quote) =>
                quote.id === edited.id ? { ...quote, comment } : quote,
              ),
            );
            if (error === null) setEditing(null);
            return error;
          }}
        />
      )}
    </div>
  );
}

/** 已发出的引用：排在用户气泡正文之前，意见就是用户说的话，和正文同样显示。 */
export function SentReplyQuotes({
  quotes,
}: {
  readonly quotes: readonly ReplyQuote[];
}) {
  const jump = useContext(ReplyQuoteNavigation);
  return quotes.map((item) => {
    // 竖线画在文字上，外层留给点击和焦点。
    const preview = (
      <span className="line-clamp-2 border-l-2 border-ink/30 pl-2.5">
        {flat(item.quote)}
      </span>
    );
    const tone = "text-ui-sm leading-relaxed text-ink/75";
    return (
      <div key={item.id} className="space-y-1">
        {jump ? (
          <NavigationRow
            layout="compound"
            aria-label={`回到原文：${flat(item.quote).slice(0, 60)}`}
            className={`w-full ${tone} hover:text-ink`}
            onClick={() => jump(item)}
          >
            {preview}
          </NavigationRow>
        ) : (
          <blockquote className={tone}>{preview}</blockquote>
        )}
        {item.comment && (
          <p className="whitespace-pre-wrap break-words">{item.comment}</p>
        )}
      </div>
    );
  });
}
