/** 在跟进项上回会话一句：回答它的问题、说还差什么，或纠正 Supervisor 的回答。不用打开会话。 */
import { useState } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { ArrowUpIcon, CheckIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { composerFieldClass } from "../../../shared/ui/inputStyles.ts";
import { canReply, type FollowUp } from "../followUps/state.ts";
import { useRun, useSupervisor } from "./supervisorHooks.ts";

/** 写到一半的内容：卡片换了分组、打开详情时接着写。会话换了问题就不再沿用。 */
const drafts = new Map<string, string>();
const draftKey = (item: FollowUp) =>
  `${item.id}\n${item.isAsking ? item.note : (item.result?.text ?? "")}`;

export function useIsReplying(item: FollowUp): boolean {
  const { store } = useSupervisor();
  return (
    useStore(store, (state) => state.replying === item.id) && canReply(item)
  );
}

export function ReplyForm({ item }: { readonly item: FollowUp }) {
  const { store, engine } = useSupervisor();
  const close = () => store.setState({ replying: null });
  return (
    <MessageForm
      draft={draftKey(item)}
      suggested={item.suggestedReply}
      label={item.isAsking ? "回答" : "回复"}
      placeholder={item.isAsking ? "写下你的决定" : "还差什么，要怎么改"}
      onSend={(text) => engine.reply(item.id, text)}
      onSent={() => {
        if (store.getState().replying === item.id) close();
      }}
      onClose={close}
    />
  );
}

/** 一行会自己长高的输入框：Enter 发出，Shift+Enter 换行，Esc 收起。 */
export function MessageForm({
  draft,
  suggested,
  label,
  placeholder,
  onSend,
  onSent,
  onClose,
  submit,
}: {
  /** 草稿按它保存。 */
  readonly draft: string;
  /** 没动过时显示的内容，例如 Supervisor 拟好的回答。 */
  readonly suggested?: string;
  readonly label: string;
  readonly placeholder: string;
  readonly onSend: (text: string) => Promise<unknown>;
  readonly onSent: () => void;
  readonly onClose: () => void;
  /** 不是发给会话时，确认按钮写什么。 */
  readonly submit?: string;
}) {
  const run = useRun();
  const [typed, setTyped] = useState(() => drafts.get(draft));
  const [isSending, setSending] = useState(false);
  // 没动过时跟着拟好的走：它可能在输入框打开之后才写好。
  const text = typed ?? suggested ?? "";
  const send = () => {
    if (!text.trim() || isSending) return;
    setSending(true);
    void run(onSend(text)).then((isSent) => {
      setSending(false);
      if (!isSent) return;
      drafts.delete(draft);
      onSent();
    });
  };
  return (
    <div
      onClick={(event) => event.stopPropagation()}
      className="flex w-full items-end gap-1 rounded-control border border-line-strong bg-base py-1.5 pr-1.5 pl-2.5"
    >
      <textarea
        autoFocus
        rows={1}
        aria-label={label}
        placeholder={placeholder}
        value={text}
        disabled={isSending}
        onFocus={({ currentTarget }) =>
          currentTarget.setSelectionRange(text.length, text.length)
        }
        onChange={({ currentTarget: { value } }) => {
          drafts.set(draft, value);
          setTyped(value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            send();
          }
        }}
        className={`${composerFieldClass} field-sizing-content max-h-40 min-h-6 flex-1 resize-none self-center leading-6`}
      />
      <IconButton
        iconSize="compact"
        type="button"
        aria-label="取消"
        {...hintTooltipProps("取消")}
        onClick={onClose}
        className="shrink-0 rounded-control text-ink-mute hover:bg-surface-hover hover:text-ink"
      >
        <XIcon className="ui-icon-14" />
      </IconButton>
      <IconButton
        iconSize="compact"
        type="button"
        aria-label={submit ?? "发送"}
        {...hintTooltipProps(submit ?? "发给会话，接着做")}
        disabled={!text.trim() || isSending}
        onClick={send}
        className="shrink-0 rounded-control bg-brand text-foreground-inverse hover:opacity-90 disabled:opacity-40"
      >
        {submit ? (
          <CheckIcon className="ui-icon-14" />
        ) : (
          <ArrowUpIcon className="ui-icon-14" />
        )}
      </IconButton>
    </div>
  );
}
