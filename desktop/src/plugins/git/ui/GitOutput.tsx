import { useState, useEffect, useMemo } from "react";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { diffAppearance } from "../../../shared/ui/diffStyles.ts";
import { reviewModel } from "../review/review.ts";
import { fileStats, type FileStat } from "../review/historyPresentation.ts";
import { savedFiles } from "../diff/stash.ts";
import type { ProjectGitQuery } from "../types.ts";
import { GitReviewDiff } from "./GitReviewDiff.tsx";

export function PatchBody({
  patch,
  fragment = false,
}: {
  patch: string;
  fragment?: boolean;
}) {
  const model = useMemo(() => {
    const data = reviewModel({ patch, notice: null });
    // 分块可能从变更中间开始，遇到下一个块头前用 0 标记未知行号。
    if (fragment) {
      for (const row of data.rows) {
        if (
          /^(?:diff --git |@@ |index |--- |[+]{3} |Binary files |GIT binary patch)/.test(
            row.text,
          )
        )
          break;
        if (!row.text || row.text.startsWith("\\ ")) continue;
        row.kind = row.text.startsWith("+")
          ? "add"
          : row.text.startsWith("-")
            ? "del"
            : "context";
        if (!/^[ +-]/.test(row.text)) row.text = " " + row.text;
        row.old = row.kind === "add" ? null : 0;
        row.next = row.kind === "del" ? null : 0;
      }
    }
    return data;
  }, [patch, fragment]);
  const binary = /^(Binary files |GIT binary patch)/m.test(patch);
  return (
    <div className="min-w-0 overflow-auto rounded-control border border-line bg-base">
      {model.rows.some((r) => r.kind !== "meta") ? (
        <GitReviewDiff responsive model={model} />
      ) : (
        <div className="p-2 text-ink-mute">
          {binary ? "二进制文件，无法显示文本差异" : "没有可显示的文本差异"}
        </div>
      )}
    </div>
  );
}

function PreviewFile({
  file,
  base,
  target,
  query,
}: {
  file: FileStat;
  base: string;
  target: string;
  query?: ProjectGitQuery;
}) {
  const [open, setOpen] = useState(false);
  const [patch, setPatch] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || patch !== undefined) return;
    let active = true;
    void (
      query?.inspect?.({ kind: "compare", base, target, path: file.path }) ??
      Promise.reject(new Error("当前仓库无法读取差异"))
    ).then(
      (value) => {
        if (active) setPatch(value);
      },
      (e) => {
        if (active) setError(String(e));
      },
    );
    return () => {
      active = false;
    };
  }, [open, base, target, query, file.path, patch]);
  return (
    <Disclosure
      layout="row"
      onOpenChange={(next) => {
        setError("");
        setOpen(next);
      }}
      summary={
        <span className="flex min-w-0 flex-1 items-center gap-2 tabular-nums">
          <span className="truncate" data-hint={file.path}>
            {file.path}
          </span>
          {file.binary ? (
            "二进制"
          ) : (
            <>
              <span className={diffAppearance.add.ink}>+{file.added}</span>
              <span className={diffAppearance.del.ink}>−{file.removed}</span>
            </>
          )}
        </span>
      }
    >
      {open &&
        (error ? (
          <span role="alert">{error}</span>
        ) : patch === undefined ? (
          "正在读取差异…"
        ) : (
          <PatchBody patch={patch} />
        ))}
    </Disclosure>
  );
}
const states: Record<string, string> = {
  A: "新增",
  M: "修改",
  D: "删除",
  R: "重命名",
  C: "复制",
  T: "类型变化",
  U: "冲突",
  "??": "未跟踪",
};
function SummaryRows({
  text,
  dirty = false,
}: {
  text: string;
  dirty?: boolean;
}) {
  return (
    <>
      {text.split(/\r?\n/).map((line, i) => {
        if (!line) return null;
        const match = /^([AMDRCTU])\d*\s+(.+)$/.exec(line);
        const code = dirty ? line.slice(0, 2).trim() : match?.[1];
        const label =
          code &&
          (states[code] ?? Array.from(code, (c) => states[c] ?? c).join(" / "));
        const path = dirty ? line.slice(3) : match?.[2];
        const commit = /^([a-f0-9]{4,64}) (.+)$/.exec(line);
        return (
          <div key={i} className="flex gap-2 break-all py-1">
            {code && path ? (
              <>
                <span className="shrink-0 text-ink-mute">{label}</span>
                {path.replace("\t", " → ")}
              </>
            ) : commit ? (
              <>
                <span className="font-mono text-ink-mute">{commit[1]}</span>
                <span>{commit[2]}</span>
              </>
            ) : (
              <span className={line.includes("强推") ? "text-danger-ink" : ""}>
                {line}
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}

export function GitOutput({
  text,
  query,
}: {
  text: string;
  query?: ProjectGitQuery;
}) {
  const [limit, setLimit] = useState(50);
  const [kind, base, target, log, status, ...records] = text.split("\0");
  const files = kind === "reset-v1" ? fileStats(records) : undefined;
  const patches =
    kind !== "reset-v1" && /^diff --git /m.test(text) ? savedFiles(text) : [];
  return (
    <div className="max-h-64 min-w-0 space-y-1 overflow-auto overscroll-contain text-ui-sm">
      {kind === "reset-v1" ? (
        !files || !base || !target ? (
          <span role="alert">回退预览不完整，请重新预览</span>
        ) : (
          <>
            {status && (
              <section>
                <strong>当前未提交的修改</strong>
                <SummaryRows dirty text={status} />
              </section>
            )}
            {log?.trim() && (
              <Disclosure
                summary={
                  "将移出当前分支的提交 · " + log.trim().split("\n").length
                }
              >
                <SummaryRows text={log} />
              </Disclosure>
            )}
            <div className="border-b border-line py-1 font-semibold">
              提交间差异 · {files.length} 个文件
            </div>
            {files.slice(0, limit).map((file) => (
              <PreviewFile
                key={base + target + file.path}
                file={file}
                base={base}
                target={target}
                query={query}
              />
            ))}
            {files.length > limit && (
              <ActionButton
                tone="ghost"
                size="compact"
                onClick={() => setLimit((n) => n + 50)}
              >
                显示更多文件
              </ActionButton>
            )}
          </>
        )
      ) : patches.length ? (
        patches.map((file) => (
          <section key={file.path}>
            <div className="flex gap-2 py-1">
              <span className="truncate">{file.path}</span>
              <span className={diffAppearance.add.ink}>+{file.adds}</span>
              <span className={diffAppearance.del.ink}>−{file.dels}</span>
            </div>
            <PatchBody patch={file.raw} />
          </section>
        ))
      ) : /^@@ -/m.test(text) ? (
        <PatchBody patch={text} />
      ) : (
        <SummaryRows text={text.replaceAll("\0", "\n")} />
      )}
    </div>
  );
}
