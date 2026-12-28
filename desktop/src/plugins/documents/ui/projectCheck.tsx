import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { useLayoutEffect, useRef, useState } from "react";
import { problemSourceKey } from "../editor/workbenchBindings.ts";
import type { Shortcuts } from "../../workbench/service.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { LocationButton } from "../codeNavigation/NavigationPopup.tsx";
import type { DocumentEditor } from "../types.ts";
import type { EditorIntelligence } from "../editor/intelligence.ts";
import { providerReason } from "./assistancePopups.ts";

type Job = {
  abort: AbortController;
  owner: EditorIntelligence;
  path: string;
};
type Row = { message: string; path: string; line: number };
type Page = {
  job: Job;
  rows: Row[];
  message: string;
  reason?: string;
  current: () => boolean;
  index: number;
  next?: () => void;
  confirm(file: string): Promise<boolean>;
};

export function useProjectCheck(
  provider: EditorIntelligence | undefined,
  editor: DocumentEditor | undefined,
  path: string | undefined,
  onOpen: ((file: string, line?: number) => void) | undefined,
  close: () => void,
  shortcuts?: Shortcuts,
  panel?: object,
  fileReason?: string,
) {
  const running = useRef<Job | undefined>(undefined);
  const [filter, setFilter] = useState("");
  const visit = useRef(0);
  useLayoutEffect(() => {
    // Closing or changing the panel invalidates navigation, not the inspection.
    visit.current++;
  }, [panel]);
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState<Job>();
  const [error, setError] = useState<string>();
  useLayoutEffect(() => {
    const stop = () => {
      running.current?.abort.abort();
      running.current = undefined;
    };
    const changed = () => {
      if (!running.current) return;
      stop();
      setBusy(undefined);
      setPage(undefined);
      setError("项目已变化，请重新检查");
    };
    const off = provider?.subscribeInvalidation?.(changed);
    const release = editor?.subscribeDraft((file) => {
      if (file === path) changed();
    });
    return () => {
      off?.();
      release?.();
      stop();
      setBusy(undefined);
      setPage(undefined);
      setError(undefined);
    };
  }, [provider, editor, path]);
  if (
    !editor ||
    !path ||
    !provider ||
    !onOpen ||
    !provider.operations.includes("diagnostics")
  )
    return null;
  const active =
    page?.job.owner === provider && page.job.path === path && page.current()
      ? page
      : undefined;
  const checking =
    busy?.owner === provider &&
    busy.path === path &&
    !busy.abort.signal.aborted;
  async function navigate(row: Row) {
    if (!active?.current() || !onOpen) return;
    const attempt = ++visit.current;
    const allowed = await active.confirm(row.path);
    if (attempt !== visit.current || !active.current()) return;
    if (!allowed) {
      setError("目标已变化，请重新检查");
      return;
    }
    close();
    onOpen(row.path, row.line);
  }
  function start(backTo?: number) {
    if (!editor || !path || !provider?.current()) return;
    const doc = editor.snapshot(path);
    if (!doc || doc.conflict) {
      setError("当前文件无法确认，请先处理冲突");
      return;
    }
    running.current?.abort.abort();
    const job: Job = { abort: new AbortController(), owner: provider, path };
    running.current = job;
    setPage(undefined);
    setError(undefined);
    if (backTo === undefined) setFilter("");
    const id = crypto.randomUUID();
    const seen = new Set<string>();
    let reason: string | undefined;
    let currentPage: (() => boolean) | undefined;
    const valid = () =>
      running.current === job &&
      !job.abort.signal.aborted &&
      job.owner.current() &&
      currentPage?.() !== false;
    const advance = async (cursor?: string, index = 0): Promise<void> => {
      visit.current++;
      if (!valid()) return;
      setError(undefined);
      setBusy(job);
      try {
        while (valid()) {
          const answer = await job.owner.query(
            {
              requestId: id,
              path: job.path,
              docId: doc.docId,
              bufferVersion: doc.bufferVersion,
              text: doc.text,
              action: { op: "diagnostics", scope: "project" },
              cursor,
            },
            job.abort.signal,
          );
          if (
            !valid() ||
            !answer.current?.() ||
            answer.requestId !== id ||
            answer.docId !== doc.docId ||
            answer.bufferVersion !== doc.bufferVersion ||
            typeof answer.complete !== "boolean"
          )
            throw Error();
          currentPage = answer.current;
          const next = answer.nextCursor;
          if (next != null) {
            if (typeof next !== "string" || !next.trim() || seen.has(next))
              throw Error();
            seen.add(next);
          }
          const rows = answer.items.map((item) => {
            if (
              item.op !== "diagnostics" ||
              !item.location.path ||
              !Number.isSafeInteger(item.location.range.start.line) ||
              item.location.range.start.line < 0
            )
              throw Error();
            return {
              path: item.location.path,
              line: item.location.range.start.line + 1,
              message: item.message,
            };
          });
          reason = providerReason(answer.reason ?? undefined) || reason;
          // The host accepts only the next cursor. Walk a fresh inspection on
          // backwards navigation instead of retaining all diagnostic pages.
          if (backTo !== undefined && index < backTo && next) {
            cursor = next;
            index++;
            continue;
          }
          // No matches on a page does not prove the whole project is clean.
          const partial = !!reason || (!answer.complete && !next);
          const summary = rows.length
            ? (next || cursor ? "本页 " : "") + rows.length + " 个问题"
            : next || cursor ? "本页未发现问题"
            : partial ? "已检查范围内未发现问题" : "当前语言未发现问题";
          const message = (partial ? "部分检查 · " : "") + summary +
            (next ? " · 尚有下一页" : "");
          setPage({
            job,
            index,
            rows,
            message,
            reason,
            current: valid,
            confirm: (file) =>
              answer.confirmTarget?.(file) ?? Promise.resolve(false),
            next: next ? () => void advance(next, index + 1) : undefined,
          });
          return;
        }
      } catch {
        if (running.current === job) {
          job.abort.abort();
          setPage(undefined);
          setError("检查未完成，项目已变化或当前语言不支持项目检查");
        }
      } finally {
        if (running.current === job) setBusy(undefined);
      }
    };
    void advance();
  }
  const groups = new Map<string, Row[]>();
  const needle = filter.trim().toLowerCase();
  for (const row of active?.rows ?? []) {
    if (
      needle &&
      !row.path.toLowerCase().includes(needle) &&
      !row.message.toLowerCase().includes(needle)
    )
      continue;
    const group = groups.get(row.path);
    if (group) group.push(row);
    else groups.set(row.path, [row]);
  }
  return (
    <section aria-label="项目检查" aria-busy={checking} className="mb-1 border-b border-line px-2 py-1">
      <div className="flex flex-wrap items-center gap-x-1">
        <strong className="mr-auto font-medium">项目检查</strong>
        <ActionButton
          tone="ghost"
          size="compact"
          onClick={() => {
            if (checking) {
              busy.abort.abort();
              running.current = undefined;
              setBusy(undefined);
              setPage(undefined);
              setError("检查已取消");
            } else start();
          }}
        >
          {checking ? "取消检查" : "检查项目（当前语言）"}
        </ActionButton>
        {!checking && active && active.index > 0 && (
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => {
              if (active.current()) start(active.index - 1);
            }}
          >
            上一页检查结果
          </ActionButton>
        )}
        {!checking && active?.next && (
          <ActionButton tone="ghost" size="compact" onClick={active.next}>
            下一页检查结果
          </ActionButton>
        )}
      </div>
      {(checking || error || active) && (
        <div role="status" className="break-words py-1">
          {checking ? "正在检查…" : error || active?.message}
          {!checking && !error && active?.reason && active.reason !== fileReason && (
            <div className="text-ink-subtle">{active.reason}</div>
          )}
        </div>
      )}
      {!checking && active && active.rows.length > 0 && (
        <>
          <PageFilterSearch
            compact
            className="w-full"
            label="筛选本页项目问题"
            placeholder="筛选本页文件路径或问题"
            value={filter}
            onChange={(value) => {
              visit.current++;
              setFilter(value);
            }}
          />
          {needle && !groups.size && <div role="status">本页无匹配问题</div>}
          {Array.from(groups, ([file, rows]) => (
            <div key={file} role="group" aria-label={file}>
              <div className="break-all font-medium">{file}</div>
              {rows.map((row, i) => (
                <div key={i} className="route-hit">
                  <LocationButton
                    data-hint={row.path + " · " + row.message}
                    onClick={() => void navigate(row)}
                    onKeyDown={(event) => {
                      if (!problemSourceKey(shortcuts, event.nativeEvent))
                        return;
                      event.preventDefault();
                      event.stopPropagation();
                      void navigate(row);
                    }}
                  >
                    <span className="route-file">
                      {row.path.split(/[\\/]/).pop()}:{row.line}
                    </span>
                    <code>{row.message}</code>
                  </LocationButton>
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
