/** 在选择会话的列表里直接问一句，回答可以带给要执行的会话。 */
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import { keyboardFocusClass, Spinner } from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { ArrowUpIcon, CheckIcon, PlusIcon } from "../../../shared/ui/icons.tsx";
import type { ArrangedSession, Reference } from "../followUps/state.ts";
import { toReference } from "../sessions/consult.ts";
import { useRun, useSupervisor } from "./supervisorHooks.ts";

export interface ReferenceSelection {
  readonly value: readonly Reference[];
  readonly onChange: (references: readonly Reference[]) => void;
}

const actionClass = `flex shrink-0 items-center justify-center rounded-control text-ink-mute enabled:hover:bg-surface-hover enabled:hover:text-ink disabled:opacity-50 ${keyboardFocusClass}`;

export function SessionAsk({
  session,
  followUpId,
  references,
}: {
  readonly session: ArrangedSession;
  readonly followUpId: string | null;
  readonly references: ReferenceSelection;
}) {
  const { consultant } = useSupervisor();
  const run = useRun();
  const [question, setQuestion] = useState("");
  // 只留最近一次；关掉再打开还在。
  const asked = useStore(consultant.store, ({ items }) =>
    items.find((item) => item.session.sessionId === session.sessionId),
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  // 列表不高：展开和得到回答时都让这一块露全。
  useEffect(() => {
    void containerRef.current?.scrollIntoView({ block: "nearest" });
  }, [asked?.id, asked?.status]);
  const isAsking = asked?.status === "asking";
  const isAdded = references.value.some(({ id }) => id === asked?.id);
  const ask = () => {
    if (!question.trim() || isAsking) return;
    void run(
      Promise.resolve().then(() => {
        consultant.ask({ session, question, by: "user", followUpId });
        setQuestion("");
      }),
    );
  };
  return (
    <div ref={containerRef} className="flex flex-col gap-1.5 px-2 pt-0.5 pb-2">
      <div className="flex items-center gap-1">
        <input
          autoFocus
          aria-label={`问「${session.title}」`}
          placeholder="问一件它知道的事"
          value={question}
          onChange={(event) => setQuestion(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            ask();
          }}
          className={`${fieldSurfaceClass} min-h-7 flex-1 px-2 text-ui-caption`}
        />
        <IconButton
          iconSize="compact"
          aria-label="提问"
          disabled={!question.trim() || isAsking}
          {...hintTooltipProps("提问，原会话不变")}
          onClick={ask}
          className={actionClass}
        >
          <ArrowUpIcon className="ui-icon-14" />
        </IconButton>
      </div>
      {asked && (
        <div
          role="status"
          aria-label="回答"
          className="flex items-start gap-1 text-ui-caption"
        >
          <div className="min-w-0 flex-1">
            <p className="text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
              {asked.question}
            </p>
            {isAsking ? (
              <Spinner className="ui-icon-14 mt-1" />
            ) : asked.status === "failed" ? (
              <p className="mt-0.5 text-ink-soft">没有得到回答：{asked.note}</p>
            ) : (
              <>
                <p className="mt-0.5 max-h-40 overflow-y-auto whitespace-pre-line text-ink [overflow-wrap:anywhere]">
                  {asked.answer}
                </p>
                {asked.source === "record" && (
                  <p className="mt-0.5 text-ui-sm text-ink-mute">
                    来自会话记录 · {asked.note}
                  </p>
                )}
              </>
            )}
          </div>
          {asked.status === "answered" && (
            <IconButton
              iconSize="compact"
              aria-label="加为参考"
              aria-pressed={isAdded}
              {...hintTooltipProps(
                isAdded ? "已加为参考，点击移除" : "加为参考，开始时一起带上",
              )}
              onClick={() =>
                references.onChange(
                  isAdded
                    ? references.value.filter(({ id }) => id !== asked.id)
                    : [...references.value, toReference(asked)],
                )
              }
              className={actionClass}
            >
              {isAdded ? (
                <CheckIcon className="ui-icon-14 text-ink" />
              ) : (
                <PlusIcon className="ui-icon-14" />
              )}
            </IconButton>
          )}
        </div>
      )}
    </div>
  );
}
