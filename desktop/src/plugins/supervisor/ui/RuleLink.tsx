/** 在结果上授权：这类事以后它自己定，或以后要问人。带出它写的类别，人改一句后确认。 */
import { useState } from "react";
import { useStore } from "zustand";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { decisionRules } from "../ledger/ledger.ts";
import type { FollowUp } from "../followUps/state.ts";
import { MessageForm } from "./ReplyForm.tsx";
import { useIsReadonly, useSupervisor } from "./supervisorHooks.ts";

export function RuleLink({
  item,
  category,
  isAsk,
}: {
  readonly item: FollowUp;
  readonly category: string;
  /** 以后要问人；否则以后它自己定。 */
  readonly isAsk: boolean;
}) {
  const { ledger } = useSupervisor();
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const isReadonly = useIsReadonly();
  const [isOpen, setOpen] = useState(false);
  // 人改过类别再确认的，和原来写的对不上，也算定过了。
  const [isDone, setDone] = useState(false);
  const label = isAsk ? "这类以后问我" : "这类以后你定";
  const { allowed, asks } = decisionRules(permissions);
  const isSet = (isAsk ? asks : allowed).some(
    ({ action }) => action === category,
  );
  if (isSet || isDone || isReadonly) return null;
  if (!isOpen)
    return (
      <div className="flex justify-end text-ui-sm">
        <TextLink
          onClick={(event) => {
            event.stopPropagation();
            setOpen(true);
          }}
        >
          {label}
        </TextLink>
      </div>
    );
  return (
    <div className="mt-1 flex flex-col gap-1">
      <span className="text-ui-sm text-ink-mute">{label}</span>
      <MessageForm
        draft={`rule:${item.id}:${isAsk ? "ask" : "allow"}`}
        suggested={category}
        label={label}
        placeholder="哪类事"
        onSend={(text) =>
          ledger.allow({
            scope: "decision",
            ...(isAsk ? { isAsk: true as const } : {}),
            action: text.trim(),
            project: null,
            reason: `来自「${item.title}」`,
          })
        }
        onSent={() => {
          setOpen(false);
          setDone(true);
        }}
        onClose={() => setOpen(false)}
        submit="确认"
      />
    </div>
  );
}
