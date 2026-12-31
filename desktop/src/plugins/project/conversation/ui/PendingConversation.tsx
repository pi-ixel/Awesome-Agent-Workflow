/**
 * 会话还没接上时的会话页：内容和输入框都在原处，照样能打字、能发。
 *
 * 输入框和 ChatInput 同一个样子、同一份草稿，接上后换成真正的会话视图，字还在。
 * 带着引用、附件的草稿要由真正的输入框来发，这里只能先改字。
 */
import { useEffect, useRef, useState } from "react";
import { ArrowUpIcon } from "../../../../shared/ui/icons.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { composerFieldClass } from "../../../../shared/ui/inputStyles.ts";
import { readDraft, writeDraft } from "../../composer/draftStore.ts";
import {
  readFileReferenceDraft,
  writeFileReferenceDraft,
} from "../../composer/fileReferences.ts";
import { composerScopeKey } from "../../composer/scope.ts";
import {
  readSkillReferences,
  withSkillReferences,
} from "../../composer/skillReferences.ts";
import type {
  PendingConversationProps,
  ProjectAnnotationDrafts,
} from "../../service.ts";
import type { ProjectComposer } from "../../composer/types.ts";
import { useProjectPreferences } from "../../ui/preferencesView.tsx";
import { chatWidthClassOf, queryRailInsetClass } from "./chatWidth.ts";
import { ChatWidthToggle } from "./ChatWidthToggle.tsx";
import "./composerDecoration.css";

/** 草稿里的字和带着的引用；改字时引用原样留着。 */
function parseDraft(key: string) {
  const { text: rest, files } = readFileReferenceDraft(readDraft(key));
  const { text, references } = readSkillReferences(rest);
  return {
    text,
    hasReferences: files.length > 0 || references.length > 0,
    save: (next: string) =>
      writeDraft(
        key,
        writeFileReferenceDraft(withSkillReferences(next, references), files),
      ),
  };
}

export function PendingConversation({
  workspacePath,
  draftOwner,
  placeholder,
  composerDecoration,
  hasHistory = false,
  status,
  onCaret,
  children,
  onSend,
  onComposing,
  composer,
  annotationDrafts,
}: PendingConversationProps & {
  readonly composer: Pick<ProjectComposer, "subscribePrefill" | "imageDrafts">;
  readonly annotationDrafts: Pick<ProjectAnnotationDrafts, "getState">;
}) {
  const key = composerScopeKey(workspacePath, null, undefined, draftOwner);
  const widthClass = chatWidthClassOf(useProjectPreferences().values.chatWidth);
  const inset = hasHistory ? queryRailInsetClass : "";
  const [text, setText] = useState(() => parseDraft(key).text);
  const [hasImages, setImages] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const isShown = useRef(true);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);
  useEffect(() => {
    let isCurrent = true;
    void composer.imageDrafts.load().then(
      (drafts) => isCurrent && setImages(Boolean(drafts[key]?.length)),
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [composer, key]);

  const change = (next: string) => {
    setText(next);
    parseDraft(key).save(next);
  };
  /** 接在已经写的后面。 */
  const append = (more: string) => {
    const { text: current, save } = parseDraft(key);
    const next = [current, more].filter(Boolean).join("\n\n");
    save(next);
    if (isShown.current) setText(next);
  };
  useEffect(
    () =>
      composer.subscribePrefill((more, attachments, options) => {
        if (attachments.length || options?.target) return false;
        if (options?.ifEmpty && parseDraft(key).text.trim()) return false;
        append(more);
        field.current?.focus();
        return true;
      }),
    // append 只用到 key。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [composer, key],
  );

  const quoted = annotationDrafts.getState().drafts[key];
  const isPlain =
    !hasImages &&
    !parseDraft(key).hasReferences &&
    !quoted?.quotes.length &&
    !quoted?.annotations.length &&
    !quoted?.browserElements.length;
  const send = () => {
    const said = text.trim();
    if (!said || !isPlain) return;
    change("");
    void onSend(said).then((isSent) => {
      if (!isSent) append(said);
    });
  };
  const remember = () => {
    const input = field.current;
    if (input)
      onCaret?.(
        document.activeElement === input
          ? { start: input.selectionStart, end: input.selectionEnd }
          : null,
      );
  };

  // 从最近说的看起；内容是后读出来的，长出来时跟到底。
  useEffect(() => {
    const box = scroll.current;
    const content = box?.firstElementChild;
    if (!box || !content || typeof ResizeObserver === "undefined") return;
    let isAtEnd = true;
    const track = () => {
      isAtEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    };
    const observer = new ResizeObserver(() => {
      if (isAtEnd) box.scrollTop = box.scrollHeight;
    });
    observer.observe(content);
    box.addEventListener("scroll", track);
    return () => {
      observer.disconnect();
      box.removeEventListener("scroll", track);
    };
  }, []);

  return (
    <section
      aria-label="会话"
      aria-busy="true"
      className="workspace-session @container-size relative flex min-h-0 flex-1 flex-col"
    >
      <ChatWidthToggle />
      <div
        ref={scroll}
        className="conversation-scroll relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-5 [scrollbar-gutter:stable_both-edges]"
      >
        <div className={`min-h-full ${inset}`}>
          <div
            className={`mx-auto flex min-h-full flex-col gap-5 ${widthClass}`}
          >
            {children}
          </div>
        </div>
      </div>
      <div
        data-chat-input=""
        data-composer-dock="bottom"
        className={`shrink-0 ${inset}`}
      >
        <div
          className="relative"
          style={{ padding: "0 16px var(--composer-bottom-inset, 16px)" }}
        >
          {composerDecoration && (
            <div
              className={`composer-decoration pointer-events-none absolute inset-x-4 top-0 mx-auto ${widthClass}`}
            >
              <div className="composer-decoration-slot">
                {composerDecoration}
              </div>
            </div>
          )}
          <div
            className={`composer-card relative @container/composer mx-auto w-full overflow-hidden rounded-composer bg-surface [--composer-inline-inset:13px] ${widthClass}`}
          >
            {/* 卡片是三行网格，第一行留给引用和附件，这里没有。 */}
            <div />
            <div className="composer-editor relative flex min-w-0 ps-[var(--composer-inline-inset)] pe-0.5 pt-3 [--composer-line-height:max(20px,calc(var(--ui-font-size)*1.35))]">
              <textarea
                ref={field}
                rows={1}
                aria-label="消息输入框"
                placeholder={placeholder}
                value={text}
                onChange={(event) => {
                  change(event.target.value);
                  remember();
                }}
                onSelect={remember}
                onFocus={remember}
                onBlur={remember}
                onCompositionStart={() => onComposing?.(true)}
                onCompositionEnd={() => onComposing?.(false)}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    event.shiftKey ||
                    event.nativeEvent.isComposing
                  )
                    return;
                  event.preventDefault();
                  send();
                }}
                className={`${composerFieldClass} min-h-10 w-full resize-none overflow-y-auto rounded-control leading-[var(--composer-line-height)] placeholder:relative placeholder:start-[3px] placeholder:top-0.5`}
              />
            </div>
            <div className="mt-3 flex items-end gap-1.5 px-[9px] pb-[9px]">
              <span className="flex min-h-7 min-w-0 flex-1 items-center pl-1">
                {status}
              </span>
              <span
                className="flex"
                data-hint={
                  isPlain ? undefined : "带着引用或附件，连接后才能发送"
                }
              >
                <IconButton
                  type="button"
                  aria-label="发送"
                  disabled={!text.trim() || !isPlain}
                  className="flex shrink-0 items-center justify-center rounded-pill bg-conversation-send text-conversation-send-ink transition-colors disabled:pointer-events-none disabled:opacity-50"
                  onClick={send}
                >
                  <ArrowUpIcon className="ui-icon-16" />
                </IconButton>
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
