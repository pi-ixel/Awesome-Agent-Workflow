import { useState, useEffect, useMemo, Fragment } from "react";
import type { GitAction, GitReply } from "../../host/types.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import { ActionButton, Checkbox } from "../../../shared/ui/controls.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { dialogInputClass } from "../../../shared/ui/SettingsPageParts.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  GitBranchIcon,
  FileIcon,
} from "../../../shared/ui/icons.tsx";
import {
  diffAppearance,
  diffSurfaceClass,
} from "../../../shared/ui/diffStyles.ts";
import { GitListActions, GitListHeader } from "./GitList.tsx";
import { GitRowMenu } from "./GitRowMenu.tsx";
import { useGitFilters } from "./useGitFilters.ts";
import {
  savedChanges,
  savedFiles,
  savedTime,
  type SavedChange,
} from "../diff/stash.ts";

type RecordAction = Extract<GitAction, { kind: "stash" }>;
type ReadAction =
  | Extract<GitAction, { kind: "stashes" }>
  | (RecordAction & { step: "preview" });
type WriteAction =
  | Extract<GitAction, { kind: "stashSave" }>
  | (RecordAction & { step: keyof typeof labels });
type Files = ReturnType<typeof savedFiles>;
const columns =
  "grid grid-cols-[minmax(0,1fr)_28%_3.5rem] @min-[510px]:grid-cols-[minmax(0,1fr)_25%_5.5rem_7.5rem] items-center gap-1 px-1 @min-[600px]:gap-2";
const labels = { apply: "恢复并保留", pop: "恢复并移除", drop: "删除记录" };
type Choice = { step: keyof typeof labels; item: SavedChange };

export function StashPanel({
  execute,
  inline,
  branch,
  pending,
  run,
  error,
  reset,
}: {
  execute: (action: ReadAction) => Promise<GitReply>;
  inline: boolean;
  branch: string;
  pending: boolean;
  run: (action: WriteAction) => void;
  error: string;
  reset: () => void;
}) {
  const filter = useGitFilters("stash", inline);
  const [items, setItems] = useState<SavedChange[]>();
  const [revision, refresh] = useState(0);
  const [failure, fail] = useState("");
  const [oldest, sort] = useState(false);
  const [expanded, expand] = useState<string | null>(null);
  const [index, inspect] = useState<number>();
  const [dialog, open] = useState<"save" | Choice>();
  const [note, setNote] = useState("");
  const [untracked, include] = useState(false);
  useEffect(() => {
    let live = true;
    void execute({ kind: "stashes" }).then(
      (result) => {
        if (!live) return;
        const records = savedChanges(result.text);
        setItems(records);
        expand(records[0]?.id ?? null);
        fail("");
      },
      (e) => {
        if (live) fail(describeUnknownError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [execute, revision]);
  const ordered = useMemo(
    () =>
      [...(items ?? [])].sort((a, b) =>
        oldest ? a.time - b.time : b.time - a.time,
      ),
    [items, oldest],
  );
  const rows = ordered.filter((r) => filter.matches(r.message, r.branch));
  const selected = rows.find((r) => r.id === expanded);
  const id = selected?.id;
  const [preview, load] = useState<{
    id: string;
    files: Files;
    raw: string;
    error?: string;
  }>();
  useEffect(() => {
    if (!id) return;
    let live = true;
    void execute({ kind: "stash", step: "preview", id }).then(
      (result) => {
        if (live)
          load({ id, files: savedFiles(result.text), raw: result.text });
      },
      (e) => {
        if (live)
          load({ id, files: [], raw: "", error: describeUnknownError(e) });
      },
    );
    return () => {
      live = false;
    };
  }, [execute, id, items]);
  const current = preview?.id === id ? preview : undefined;
  function choose(item: SavedChange, step: Choice["step"]) {
    if (!pending) {
      reset();
      open({ item, step });
    }
  }
  function actions(item: SavedChange) {
    return (
      <div className="flex shrink-0 items-center justify-end gap-1">
        <div className="hidden @min-[510px]:contents">
          <ActionButton
            size="compact"
            tone="secondary"
            disabled={pending}
            onClick={() => choose(item, "apply")}
          >
            恢复并保留
          </ActionButton>
        </div>
        <div className="contents @min-[510px]:hidden">
          <IconButton
            aria-label="恢复并保留"
            data-hint="恢复并保留"
            iconSize="compact"
            disabled={pending}
            onClick={() => choose(item, "apply")}
          >
            <ArchiveRestoreIcon className="ui-icon-16" />
          </IconButton>
        </div>
        <GitRowMenu
          label={item.message + " 更多操作"}
          entries={[
            ...(index === undefined
              ? [
                  {
                    id: "preview",
                    label: "预览差异",
                    onSelect: () => {
                      expand(item.id);
                      inspect(0);
                    },
                  },
                ]
              : []),
            {
              id: "apply",
              label: labels.apply,
              disabled: pending,
              onSelect: () => choose(item, "apply"),
            },
            {
              id: "pop",
              label: labels.pop,
              disabled: pending,
              onSelect: () => choose(item, "pop"),
            },
            { type: "separator" },
            {
              id: "drop",
              label: labels.drop,
              danger: true,
              disabled: pending,
              onSelect: () => choose(item, "drop"),
            },
          ]}
        />
      </div>
    );
  }
  const message = !current ? (
    <p role="status" className="p-3 text-ink-mute">
      正在读取差异…
    </p>
  ) : current.error ? (
    <p role="alert" className="p-3 text-danger-ink">
      {current.error}
    </p>
  ) : !current.files.length ? (
    <pre className="p-3 whitespace-pre-wrap break-all">
      {current.raw || "没有可显示的差异"}
    </pre>
  ) : null;
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const alert = error && (
    <p role="alert" className="break-all text-danger-ink">
      {error}
    </p>
  );
  return (
    <div>
      <GitListActions
        inline={inline}
        label="保存当前修改"
        disabled={pending}
        refresh={() => {
          inspect(undefined);
          refresh((n) => n + 1);
        }}
        add={() => {
          reset();
          open("save");
        }}
      />
      {failure && (
        <p role="alert" className="text-danger-ink">
          {failure}
        </p>
      )}
      {!dialog && alert}
      {index !== undefined && selected ? (
        <>
          <div className="sticky top-0 z-10 flex min-h-10 items-center gap-2 border-b border-line bg-base">
            <ActionButton
              size="compact"
              tone="ghost"
              leadingIcon={<ArrowLeftIcon className="ui-icon-14" />}
              onClick={() => inspect(undefined)}
            >
              返回
            </ActionButton>
            <b className="min-w-0 flex-1 truncate">{selected.message}</b>
            {actions(selected)}
          </div>
          {message ??
            (current && (
              <SavedDiff
                files={current.files}
                index={index}
                inspect={inspect}
              />
            ))}
        </>
      ) : (
        <>
          <GitListHeader
            labels={["备注", "来源分支"]}
            columns={columns}
            filter={filter}
            count={rows.length}
            total={ordered.length}
            values={(col) => ordered.map((r) => (col ? r.branch : r.message))}
            beforeActions={
              <div className="hidden justify-end @min-[510px]:flex">
                <ActionButton
                  size="compact"
                  tone="ghost"
                  aria-label={oldest ? "按时间从新到旧" : "按时间从旧到新"}
                  onClick={() => sort(!oldest)}
                  trailingIcon={
                    oldest ? (
                      <ArrowUpIcon className="ui-icon-14" />
                    ) : (
                      <ArrowDownIcon className="ui-icon-14" />
                    )
                  }
                >
                  时间
                </ActionButton>
              </div>
            }
          />
          {!failure && !rows.length && (
            <p className="py-5 text-center text-ink-mute">
              {!items
                ? "正在读取记录…"
                : items.length
                  ? "没有匹配的记录"
                  : "暂无临时保存的修改"}
            </p>
          )}
          {rows.map((item) => {
            const active = item === selected;
            return (
              <Fragment key={item.id}>
                <div
                  className={
                    columns +
                    " min-h-[38px] border-b border-line " +
                    (active ? "bg-accent-ink/10" : "hover:bg-surface-hover")
                  }
                >
                  <NavigationRow
                    layout="compound"
                    aria-expanded={active}
                    data-hint={item.message}
                    className="h-full items-center gap-1.5"
                    onClick={() => expand(active ? null : item.id)}
                  >
                    <ChevronRightIcon
                      className={
                        "ui-icon-12 shrink-0 text-ink-mute transition-transform " +
                        (active ? "rotate-90" : "")
                      }
                    />
                    <ArchiveIcon
                      className={
                        "ui-icon-14 shrink-0 " +
                        (active ? "text-accent-ink" : "text-ink-mute")
                      }
                    />
                    <span
                      className={active ? "truncate font-semibold" : "truncate"}
                    >
                      {item.message}
                    </span>
                  </NavigationRow>
                  <span
                    className="flex min-w-0 items-center gap-1.5 text-ink-soft"
                    data-hint={item.branch}
                  >
                    <GitBranchIcon className="ui-icon-14 shrink-0 text-ink-mute @max-[510px]:hidden" />
                    <span className="truncate">{item.branch}</span>
                  </span>
                  <span
                    className="hidden truncate text-right tabular-nums text-ink-mute @min-[510px]:block"
                    data-hint={
                      item.time
                        ? new Date(item.time).toLocaleString()
                        : undefined
                    }
                  >
                    {savedTime(item.time, now)}
                  </span>
                  {actions(item)}
                </div>
                {active && (
                  <div className="border-b border-line py-1">
                    <div className="ml-3 border-l border-line pl-2">
                      {message ??
                        (current && (
                          <SavedFiles
                            files={current.files}
                            inspect={(i) => {
                              expand(item.id);
                              inspect(i);
                            }}
                          />
                        ))}
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}
        </>
      )}
      {dialog === "save" ? (
        <ConfirmationDialog
          label="保存当前修改"
          title="保存当前修改"
          tone="neutral"
          confirmLabel="保存"
          cancelDisabled={pending}
          confirmDisabled={pending}
          onCancel={() => {
            if (!pending) {
              reset();
              open(undefined);
            }
          }}
          onConfirm={() =>
            run({ kind: "stashSave", message: note.trim(), untracked })
          }
        >
          <p className="break-all">
            保存 {branch || "当前工作区"} 的修改，并将这些文件还原到上次提交。
          </p>
          <input
            aria-label="临时保存备注"
            placeholder="备注（可选）"
            className={dialogInputClass}
            value={note}
            disabled={pending}
            onChange={(e) => setNote(e.target.value)}
          />
          <Checkbox
            label="包含未跟踪文件"
            checked={untracked}
            onChange={include}
            disabled={pending}
          />
          {alert}
        </ConfirmationDialog>
      ) : (
        dialog && (
          <ConfirmationDialog
            label={labels[dialog.step]}
            title={labels[dialog.step]}
            confirmLabel={labels[dialog.step]}
            tone={dialog.step === "apply" ? "neutral" : "danger"}
            cancelDisabled={pending}
            confirmDisabled={pending}
            onCancel={() => {
              if (!pending) {
                reset();
                open(undefined);
              }
            }}
            onConfirm={() =>
              run({ kind: "stash", step: dialog.step, id: dialog.item.id })
            }
          >
            <p className="break-all">
              {dialog.item.message} · {dialog.item.branch} ·{" "}
              {dialog.item.id.slice(0, 8)}
            </p>
            <p className="break-all">
              {dialog.step === "drop"
                ? "删除后无法从此列表恢复，工作区不会改变。"
                : "将修改恢复到 " +
                  (branch || "当前工作区") +
                  (dialog.step === "apply"
                    ? "，并保留这条记录。"
                    : "，仅在恢复成功后移除这条记录。")}
            </p>
            {alert}
          </ConfirmationDialog>
        )
      )}
    </div>
  );
}

function SavedFiles({
  files,
  index,
  inspect,
}: {
  files: Files;
  index?: number;
  inspect: (i: number) => void;
}) {
  return files.map((file, i) => (
    <NavigationRow
      layout="tree"
      key={file.path}
      aria-current={index === i}
      data-hint={file.path}
      onClick={() => inspect(i)}
      className="min-h-[30px]"
    >
      <span
        className={
          file.status === "A"
            ? diffAppearance.add.ink
            : file.status === "D"
              ? diffAppearance.del.ink
              : "text-accent-ink"
        }
      >
        {file.status}
      </span>
      <FileIcon className="ui-icon-14 shrink-0" />
      <span className="truncate">{file.name}</span>
      <span className="min-w-0 flex-1 truncate text-ink-mute @max-sm:hidden">
        {file.dir}
      </span>
      <span className={"ml-auto " + diffAppearance.add.ink}>+{file.adds}</span>
      <span className={diffAppearance.del.ink}>−{file.dels}</span>
      <ChevronRightIcon className="ui-icon-12 shrink-0 text-ink-mute" />
    </NavigationRow>
  ));
}

function SavedDiff({
  files,
  index,
  inspect,
}: {
  files: Files;
  index: number;
  inspect: (i: number) => void;
}) {
  const file = files[index]!;
  const [limit, more] = useState(500);
  return (
    <>
      <div className="flex min-h-10 items-center gap-1">
        <FileIcon className="ui-icon-14 shrink-0" />
        <b className="min-w-0 flex-1 truncate">{file.name}</b>
        <IconButton
          aria-label="上一个文件"
          data-hint="上一个文件"
          disabled={!index}
          onClick={() => inspect(index - 1)}
        >
          <ArrowLeftIcon className="ui-icon-14" />
        </IconButton>
        {index + 1} / {files.length}
        <IconButton
          aria-label="下一个文件"
          data-hint="下一个文件"
          disabled={index + 1 === files.length}
          onClick={() => inspect(index + 1)}
        >
          <ArrowRightIcon className="ui-icon-14" />
        </IconButton>
      </div>
      <p className="break-all border-y border-line bg-surface-subtle p-2 text-ink-soft">
        {file.path}
      </p>
      <div
        key={file.path}
        className={diffSurfaceClass + " max-h-80 shrink-0 overflow-auto py-1"}
      >
        {file.rows.length ? (
          <div className="min-w-max">
            {file.rows.slice(0, limit).map((row, i) => (
              <div
                key={i}
                className={"flex gap-2 px-2 " + diffAppearance[row.kind].row}
              >
                <span className="w-8 select-none text-right text-ink-mute">
                  {row.old}
                </span>
                <span className="w-8 select-none text-right text-ink-mute">
                  {row.next}
                </span>
                <span className="whitespace-pre">{row.text}</span>
              </div>
            ))}
          </div>
        ) : (
          <pre>{file.raw}</pre>
        )}
        {file.rows.length > limit && (
          <ActionButton
            size="compact"
            tone="secondary"
            onClick={() => more(limit + 500)}
          >
            继续显示
          </ActionButton>
        )}
      </div>
      <p className="mt-3 border-y border-line bg-surface-subtle p-2 text-ink-mute">
        变更文件 {files.length}
      </p>
      <SavedFiles files={files} index={index} inspect={inspect} />
    </>
  );
}
