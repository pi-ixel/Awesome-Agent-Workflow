import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { useRef, useState } from "react";
import { useSessionValue } from "../../ui/bindings/conversationView.ts";
import { useProjectComposer } from "../../ui/bindings/composerView.ts";
import { useSessionCommands } from "./useSessionCommands.ts";
import {
  isSteerOutboxEntry,
  isVisibleQueuedPrompt,
  queuedText,
  queuedAttachments,
  queuedSkillOptions,
} from "../queuedPrompt.ts";
import { promptWithEditableSkills } from "../../composer/skillReferences.ts";
import { decodeAnnotationMessage } from "../../composer/annotationMessage.ts";
import {
  ArrowUpFromLineIcon,
  GripVerticalIcon,
  PencilIcon,
  TrashIcon,
} from "../../../../shared/ui/icons.tsx";

export function QueueDock(): React.JSX.Element | null {
  const composer = useProjectComposer();
  const queuedPrompts = useSessionValue((state) => state.queuedPrompts);
  const directSteering = useSessionValue((state) => state.directSteering);
  const steerEditableId = useSessionValue((state) => state.steerEditableId);
  const activeSteerIds = useSessionValue((state) => state.activeSteerIds);
  const queued = queuedPrompts.filter((item) =>
    isVisibleQueuedPrompt(item, { directSteering, steerEditableId, activeSteerIds }),
  );
  const hasOrdinary = queued.some((item) => !isSteerOutboxEntry(item));
  const paused = useSessionValue((state) => state.queuePaused);
  // 立即发送要先停止当前轮，只在引导流程能接手时提供；同一时间只进行一次取消。
  const canSendNow = useSessionValue(
    (state) =>
      state.supportsSteer === true &&
      !state.directSteering &&
      state.isAgentRunning &&
      state.turnState === "running" &&
      !state.isAwaitingUser &&
      !state.isConnecting &&
      !state.operationsBlocked &&
      !state.handoff &&
      !state.steerPhase &&
      !state.activeSteerIds?.length,
  );
  const {
    resumeQueue,
    clearQueue,
    removeQueuedPromptById,
    moveQueuedPrompt,
    promoteQueuedPrompt,
  } = useSessionCommands();
  const dragId = useRef<string | null>(null);
  const [notice, setNotice] = useState("");
  const idOf = (item: (typeof queued)[number]) =>
    typeof item === "string" ? undefined : item.id;

  if (queued.length === 0) return null;
  return (
    <section aria-label="排队消息" data-queue-dock="" className="border-b border-line bg-raised/50">
      {/* 引导流程进行中（含立即发送）的暂停是在等它自己收尾，不是等用户放行。 */}
      {paused && hasOrdinary && !activeSteerIds?.length && (
        <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-warn-ink">
          <span>队列已暂停</span>
          <span className="flex-1" />
          <ActionButton
            tone="ghost"
            size="compact"
            type="button"
            onClick={resumeQueue}
          >
            继续队列
          </ActionButton>
          <ActionButton
            tone="ghost"
            size="compact"
            type="button"
            onClick={clearQueue}
          >
            清空
          </ActionButton>
        </div>
      )}
      {notice && (
        <div role="status" className="px-3 py-1 text-xs text-warn-ink">
          {notice}
        </div>
      )}
      <ol className="max-h-36 list-none overflow-y-auto">
        {queued.map((item, index) => {
          const id = idOf(item);
          const steer = isSteerOutboxEntry(item);
          // 被立即发送认领的排队消息留在原位，但和引导消息一样锁定拖动与排序。
          const locked = steer || (!!id && !!activeSteerIds?.includes(id));
          const content = queuedText(item);
          const parsed = decodeAnnotationMessage(content);
          const count = queuedAttachments(item).length;
          return (
            <li
              key={id ?? index}
              className="flex min-h-10 items-center gap-2 border-b border-line/60 px-3 last:border-b-0"
              onDragOver={(event) => {
                if (!locked && dragId.current && id && dragId.current !== id) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }
              }}
              onDrop={(event) => {
                if (locked || !dragId.current || !id) return;
                event.preventDefault();
                const bounds = event.currentTarget.getBoundingClientRect();
                if (
                  moveQueuedPrompt(
                    dragId.current,
                    id,
                    event.clientY > bounds.top + bounds.height / 2
                      ? "after"
                      : "before",
                  )
                )
                  setNotice("队列顺序已调整");
                dragId.current = null;
              }}
            >
              <IconButton iconSize="compact"
                type="button"
                disabled={locked}
                draggable={!!id && !locked}
                aria-label={`调整第 ${index + 1} 条排队消息顺序`}
                data-hint="拖动或使用上下方向键调整顺序"
                className="shrink-0 cursor-grab rounded-control text-ink-faint hover:bg-surface-hover focus-visible:keyboard-focus-marker"
                onDragStart={(event) => {
                  if (!id) {
                    event.preventDefault();
                    return;
                  }
                  dragId.current = id;
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", id);
                }}
                onDragEnd={() => {
                  dragId.current = null;
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                    return;
                  event.preventDefault();
                  const next = event.key === "ArrowUp" ? index - 1 : index + 1;
                  const target = queued[next];
                  const targetId = target && !isSteerOutboxEntry(target) ? idOf(target) : undefined;
                  if (
                    id &&
                    targetId &&
                    moveQueuedPrompt(
                      id,
                      targetId,
                      next < index ? "before" : "after",
                    )
                  )
                    setNotice(`已移动至第 ${next + 1} 条`);
                }}
              >
                <GripVerticalIcon className="ui-icon-16" />
              </IconButton>
              <span
                className="min-w-0 flex-1 truncate text-sm text-ink"
                data-hint={parsed?.text ?? content}
              >
                {(parsed?.text ?? content) ||
                  (parsed?.browserElements.length
                    ? "页面元素引用"
                    : parsed?.files?.length
                      ? "文件与目录"
                      : parsed?.quotes.length
                        ? "回复引用"
                        : "图片")}
                {parsed?.browserElements.length
                  ? ` · ${parsed.browserElements.length} 个页面元素`
                  : ""}
                {parsed?.quotes.length
                  ? ` · 引用 ${parsed.quotes.length} 段回复`
                  : ""}
                {parsed?.files?.length
                  ? ` · ${parsed.files.length} 项引用`
                  : ""}
                {count ? ` · ${count} 张图片` : ""}
              </span>
              {canSendNow &&
              !locked &&
              !steer &&
              typeof item !== "string" &&
              id &&
              !item.waitsForModel ? (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  type="button"
                  leadingIcon={
                    <ArrowUpFromLineIcon
                      className="ui-icon-14"
                      aria-hidden="true"
                    />
                  }
                  data-hint="停止当前轮并立即发送这条消息；其余排队消息在它结束后继续"
                  className="shrink-0"
                  onClick={() => promoteQueuedPrompt(id)}
                >
                  立即发送
                </ActionButton>
              ) : null}
              <IconButton iconSize="compact"
                type="button"
                disabled={locked && steerEditableId !== id}
                aria-label={`编辑第 ${index + 1} 条排队消息`}
                data-hint="编辑"
                className="shrink-0 rounded-control text-ink-faint hover:bg-surface-hover hover:text-ink focus-visible:keyboard-focus-marker"
                onClick={() => {
                  if (!id) return;
                  if (
                    composer?.prefill(
                      promptWithEditableSkills(
                        content,
                        queuedSkillOptions(item)?.skillReferences,
                      ),
                      queuedAttachments(item),
                      {
                        ifEmpty: true,
                      },
                    )
                  ) {
                    removeQueuedPromptById(id);
                    setNotice("");
                  } else
                    setNotice("请先处理输入框中的草稿或附件，再编辑排队消息。");
                }}
              >
                <PencilIcon className="ui-icon-16" />
              </IconButton>
              <IconButton iconSize="compact"
                type="button"
                disabled={locked && steerEditableId !== id}
                aria-label={`删除第 ${index + 1} 条排队消息`}
                data-hint="删除"
                className="shrink-0 rounded-control text-ink-faint hover:bg-surface-hover hover:text-danger-ink focus-visible:keyboard-focus-marker"
                onClick={() => {
                  if (id) removeQueuedPromptById(id);
                }}
              >
                <TrashIcon className="ui-icon-16" />
              </IconButton>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
