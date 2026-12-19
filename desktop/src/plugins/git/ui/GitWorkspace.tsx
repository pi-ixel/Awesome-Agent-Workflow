import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { useState, type ReactNode, type RefObject } from "react";
import { Checkbox, ActionButton } from "../../../shared/ui/controls.tsx";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { ChevronDownIcon, ArrowUpIcon } from "../../../shared/ui/icons.tsx";
import { settingsTextareaClass } from "../../../shared/ui/inputStyles.ts";
import type { GitChange, GitAction } from "../../host/types.ts";
import { changeKey } from "../review/review.ts";
import type { ReviewSelection, useReviewCommit } from "./useReviewCommit.ts";
import { GitLineStats } from "./GitLineStats.tsx";

export type WorkspaceView = { render: (controls: ReviewControls) => ReactNode };
export type ReviewControls = {
  selection: ReviewSelection;
  composer: ReactNode;
  narrow: boolean;
  drawer: boolean;
  toggle: (open: boolean) => void;
  zoom?: () => void;
};
export function PickFiles({
  selection,
  files,
  name,
  inline = false,
}: {
  inline?: boolean;
  selection: ReviewSelection;
  files: GitChange[];
  name: string;
}) {
  const { picks, pending, block, update } = selection;
  const eligible = files.filter((c) => !block(c));
  const checked =
    eligible.length > 0 &&
    eligible.every((c) => picks.get(changeKey(c)) === null);
  const mixed = !checked && eligible.some((c) => picks.has(changeKey(c)));
  return (
    <span
      className={
        inline
          ? "inline-flex shrink-0 items-center"
          : "absolute left-[calc(var(--ui-icon-unit)*12+2px)] z-10 inline-flex items-center"
      }
      data-hint={!eligible.length && files[0] ? block(files[0]) : undefined}
    >
      <Checkbox
        label={null}
        appearance="tree"
        className="inline-flex min-h-6 items-center justify-center px-[3px]"
        accessibleName={name}
        checked={checked}
        mixed={mixed}
        disabled={pending || !eligible.length}
        onChange={(on) => {
          const next = new Map(picks);
          for (const file of eligible) {
            if (on) next.set(changeKey(file), null);
            else next.delete(changeKey(file));
          }
          update(next);
        }}
      />
    </span>
  );
}

export type LinePick = {
  selection: ReviewSelection;
  file: GitChange;
  patch: string;
  stale: boolean;
};
export function CommitForm({
  review,
  message,
  edit,
  submit,
  amend,
  setAmend,
  assist,
  expired,
  input,
}: {
  review: ReturnType<typeof useReviewCommit>;
  message: string;
  edit: (s: string) => void;
  submit: (a: Extract<GitAction, { kind: "commit" }>, push: boolean) => void;
  amend: boolean;
  setAmend: (v: boolean) => void;
  assist: ReactNode;
  expired: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
}) {
  const { selection, selected, preview, ready, issue, retry } = review;
  const [anchor, menu] = useState<HTMLElement>();
  const [height, size] = useState(184);
  const [confirm, ask] = useState<{
    token: string;
    push: boolean;
    message: string;
    files: string;
  }>();
  const disabled =
    !message.trim() ||
    !ready ||
    !preview?.token ||
    !selected.length ||
    selection.pending;
  function commit(push: boolean, confirmed = false) {
    if (disabled || !ready || !preview) return;
    if (amend && !confirmed) {
      ask({
        token: preview.token,
        push,
        message,
        files: JSON.stringify(ready.files),
      });
      return;
    }
    ask(undefined);
    submit(
      {
        kind: "commit",
        files: ready.files,
        message,
        amend,
        token: preview.token,
      },
      push,
    );
  }
  const stats = ready
    ? ready.files.map((f, i) => {
        const c = selected[i]!;
        const lines = f.lines ? selection.picks.get(changeKey(c)) : undefined;
        if (!lines) return c;
        const added = [...lines.included].filter(
          (k) => lines.rows[k]?.kind === "add",
        ).length;
        return { ...c, added, removed: lines.included.size - added };
      })
    : [];
  return (
    <div
      className="relative flex min-h-0 flex-col gap-2 border-t border-line px-3 pb-3 pt-2 text-ui-sm"
      style={{ height, maxHeight: "65%" }}
    >
      <div className="absolute inset-x-0 -top-0.5">
        <ColumnResizer
          axis="y"
          label="调整提交区高度"
          defaultWidthPx={184}
          minPx={155}
          maxPx={450}
          growDirection="start"
          readWidth={() => height}
          onPreviewWidth={size}
          onCommitWidth={size}
        />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-ink-mute">
        <span>已选 {selected.length} 个文件</span>
        {!!stats.length &&
          stats.every(
            (c) => c.added !== undefined && c.removed !== undefined,
          ) && <GitLineStats changes={stats} />}
        {!!selected.length && (
          <ActionButton
            size="compact"
            tone="ghost"
            className="ml-auto"
            onClick={() => selection.update(new Map())}
          >
            清空
          </ActionButton>
        )}
      </div>
      <div className="relative min-h-10 flex-1">
        <textarea
          ref={input}
          aria-label="提交信息"
          className={`${settingsTextareaClass} h-full! min-h-0! w-full resize-none! pr-9!`}
          value={message}
          placeholder="输入提交信息…"
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              (e.ctrlKey || e.metaKey) &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              commit(false);
            }
          }}
        />
        <div className="absolute right-1 top-1">{assist}</div>
      </div>
      {expired && (
        <span role="status" className="text-warn-ink">
          选择已变化，请核对提交信息
        </span>
      )}
      {issue && (
        <div
          role="alert"
          className="max-h-20 overflow-y-auto break-all text-danger-ink"
        >
          {issue}{" "}
          <ActionButton tone="ghost" size="compact" onClick={retry}>
            重试
          </ActionButton>
        </div>
      )}
      {confirm &&
      amend &&
      !disabled &&
      confirm.message === message &&
      confirm.token === preview?.token &&
      confirm.files === JSON.stringify(ready?.files) ? (
        <div className="flex flex-wrap items-center gap-1">
          <span>将改写 {preview.head.slice(0, 8)}</span>
          <ActionButton
            size="compact"
            tone="ghost"
            onClick={() => ask(undefined)}
          >
            取消
          </ActionButton>
          <ActionButton
            size="compact"
            tone="primary"
            onClick={() => commit(confirm.push, true)}
          >
            确认修改
          </ActionButton>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-1">
          <span className="truncate text-ink-faint">
            {amend ? "修改上次提交" : "Ctrl + Enter"}
          </span>
          <div className="flex shrink-0">
            <ActionButton
              size="compact"
              tone="primary"
              className="rounded-r-flat!"
              disabled={disabled}
              onClick={() => commit(false)}
            >
              提交
            </ActionButton>
            <IconButton
              appearance="toolbar"
              iconSize="compact"
              className="flex [block-size:auto]! self-stretch items-center justify-center rounded-l-flat! rounded-r-control border-l border-line-strong bg-ink text-foreground-inverse"
              aria-label="提交选项"
              aria-expanded={!!anchor}
              onClick={(e) => menu(anchor ? undefined : e.currentTarget)}
            >
              <ChevronDownIcon className="ui-icon-14" />
            </IconButton>
          </div>
        </div>
      )}
      {anchor && (
        <ContextMenu
          label="提交方式"
          trigger={anchor}
          placement={{
            x: anchor.getBoundingClientRect().right,
            y: anchor.getBoundingClientRect().top - 4,
            side: "top",
            align: "end",
          }}
          closing={false}
          onDismiss={() => menu(undefined)}
          entries={[
            {
              id: "push",
              label: "提交并推送",
              icon: <ArrowUpIcon className="ui-icon-16" />,
              disabled,
              onSelect: () => commit(true),
            },
            {
              id: "amend",
              label: "修改上次提交",
              checked: amend,
              onSelect: () => {
                ask(undefined);
                setAmend(!amend);
              },
            },
          ]}
        />
      )}
    </div>
  );
}
