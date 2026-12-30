import {GitOutput} from "./GitOutput.tsx";
import { PruneChoice } from "./RemoteFields.tsx";
import { GitDialogHeader, GitField } from "./GitDialog.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";

import { FolderGlyph } from "../../../shared/ui/icons.tsx";
import { pathName } from "../../../shared/panelPaths.ts";
import { BranchSelect } from "../../../shared/ui/BranchSelect.tsx";

import { dialogInputClass } from "../../../shared/ui/inputStyles.ts";
import { type ReactNode, useState, useRef, useEffect, useMemo } from "react";
import { ActionButton, Checkbox } from "../../../shared/ui/controls.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import type { ProjectGitQuery } from "../types.ts";
type Props = {
  trigger?: (open: () => void) => ReactNode;
  paths: readonly string[];
  query: (path: string) => ProjectGitQuery;
  busy?: (path: string) => boolean;
};
export function GitBatch({ paths, query, busy, trigger }: Props) {
  const [rows, setRows] = useState<Map<string, ProjectGitQuery>>();
  const [selected, select] = useState<string[]>([]);
  const [results, update] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  type Mode = "Fetch" | "Push" | "预览" | "Pull" | "切换分支";
  const [mode, setMode] = useState<Exclude<Mode, "预览">>("Fetch");
  const [prune, setPrune] = useState(false);
  const request = useMemo(() => mode === "切换分支" && rows && selected.length
    ? {rows, selected} : undefined, [mode,rows,selected]);
  const [result, setResult] = useState<{request:typeof request;choices:string[];error?:string}>();
  const loading=!!request && result?.request!==request;
  const choices=loading ? [] : result?.choices??[];
  const loadError=loading ? "" : result?.error;
  useEffect(() => {
    if (!request) return;
    let active = true;
    Promise.all(
      request.selected.map(async (path) => {
        const list = await request.rows.get(path)?.branches?.();
        return new Set(list?.filter((b) => !b.remote).map((b) => b.name));
      }),
    )
      .then((sets) => {
        if (active) setResult({request,choices:[...sets[0]!].filter(name=>sets.every(set=>set.has(name)))});
      })
      .catch(() => {
        if (active) setResult({request,choices:[],error:"读取分支失败"});
      });
    return () => { active = false; };
  }, [request]);
  const [confirm, setConfirm] = useState<Mode>();
  const [last, setLast] = useState<Mode>("Fetch");
  const [branch, setBranch] = useState("");
  const leases = useRef(new Map<string, string>());
  const targets = useRef(new Map<string, string>());
  function targetKey(q: ProjectGitQuery) {
    const d = q.getSnapshot().data;
    return JSON.stringify([d?.repoRoot, d?.branch, d?.upstream]);
  }
  function plan(mode: Mode) {
    targets.current = new Map(
      selected.map((p) => [p, targetKey(rows!.get(p)!)]),
    );
    setConfirm(mode);
  }
  function reset() {
    targets.current.clear();
    leases.current.clear();
    setConfirm(undefined);
    update({});
  }
  const [, setRevision] = useState(0);
  const cancel = useRef(false);
  useEffect(() => {
    if (!rows) return;
    const release = Array.from(rows.values(), (q) =>
      q.subscribe(() => setRevision((v) => v + 1)),
    );
    cancel.current = false;
    return () => {
      cancel.current = true;
      release.forEach((off) => off());
    };
  }, [rows]);

  const failed = selected.filter((path) => results[path]?.startsWith("失败"));
  async function run(paths: string[], mode: Mode = "Fetch") {
    setLast(mode);
    setConfirm(undefined);
    if (mode !== "Push" && paths === selected) leases.current.clear();
    if ((mode === "预览" || mode === "Fetch") && paths === selected)
      targets.current.clear();
    cancel.current = false;
    update((old) => ({
      ...old,
      ...Object.fromEntries(paths.map((p) => [p, "等待中"])),
    }));
    setPending(true);
    const report = (path: string, value: string) =>
      update((old) => ({ ...old, [path]: value }));
    for (const path of paths) {
      if (cancel.current) {
        report(path, "已取消");
        continue;
      }
      const q = rows!.get(path)!;
      report(path, "执行中");
      try {
        await q.refresh();
        if (cancel.current) {
          report(path, "已取消");
          continue;
        }
        const { data, error } = q.getSnapshot();
        if (error || !data?.repoRoot || !q.execute)
          throw new Error(error || "仓库不可用");
        if (
          targets.current.has(path) &&
          targets.current.get(path) !== targetKey(q)
        ) {
          leases.current.delete(path);
          report(path, "仓库或目标已变化，请重新确认");
          continue;
        }
        if (mode === "预览") targets.current.set(path, targetKey(q));
        const remote = data.upstream?.split("/")[0] || "origin";
        const target =
          data.upstream?.split("/").slice(1).join("/") || data.branch;
        if (mode === "预览") {
          const reply = await q.execute({
            kind: "previewPush",
            remote,
            branch: target,
          });
          leases.current.set(path, reply.token);
          report(path, reply.text || "已预览");
          continue;
        }
        if (mode === "Push") {
          const token = leases.current.get(path);
          if (!token) throw new Error("请重新预览");
          await q.execute({
            kind: "push",
            remote,
            branch: target,
            token,
            force: false,
          });
        } else if (mode === "Fetch")
          await q.execute({ kind: "fetch", remote, prune });
        else {
          if (!busy || busy(path) || busy(data.repoRoot))
            throw new Error("存在运行中的会话或状态不可用");
          if (mode === "Pull")
            await q.execute({
              kind: "pull",
              remote,
              branch: target,
              strategy: "default",
            });
          else
            await q.execute({
              kind: "switch",
              branch: branch.trim(),
              carry: "safe",
            });
        }
        report(path, "成功");
      } catch (e) {
        const detail = e instanceof Error ? e.message : String(e);
        report(path, detail.includes("结果未知") ? detail : "失败 · " + detail);
      }
    }
    if (
      mode === "预览" &&
      selected.every((path) => leases.current.has(path)) &&
      !cancel.current
    )
      setConfirm("Push");
    setPending(false);
  }
  const close = () => {
    if (pending) {
      cancel.current = true;
      return;
    }
    setMode("Fetch");
    setPrune(false);
    setBranch("");
    setRows(undefined);
    select([]);
    reset();
  };
  return (
    <>
      {trigger ? (
        trigger(() =>
          setRows(new Map(paths.map((path) => [path, query(path)]))),
        )
      ) : (
        <ActionButton
          tone="ghost"
          size="compact"
          onClick={() =>
            setRows(new Map(paths.map((path) => [path, query(path)])))
          }
        >
          批量操作
        </ActionButton>
      )}
      {rows && (
        <ModalShell label="批量 Git 操作" size="dialog" onDismiss={close}>
          <div className="flex flex-col gap-3 p-5 text-ui-sm">
            <GitDialogHeader
              title={confirm ? "确认批量操作" : "批量 Git 操作"}
              close={close}
              pending={pending}
            />
            <fieldset
              disabled={pending}
              className="min-w-0 [&_button]:px-1 [&_button]:whitespace-nowrap"
            >
              <SegmentedControl
                appearance="inset"
                fullWidth
                groupLabel="批量操作类型"
                value={mode}
                options={
                  [
                    { value: "Fetch", label: "获取" },
                    { value: "Pull", label: "拉取" },
                    { value: "Push", label: "推送" },
                    { value: "切换分支", label: "切换分支" },
                  ] as const
                }
                onChange={(v) => {
                  if (v !== mode && !pending) {
                    reset();
                    setMode(v);
                    setBranch("");
                    setPrune(false);
                  }
                }}
              />
            </fieldset>
            <div className="flex items-center justify-between">
              <Checkbox
                appearance="square"
                className="flex items-center gap-2"
                label={"全选仓库 · " + selected.length + " / " + rows.size}
                disabled={pending || !!confirm}
                checked={!!rows.size && selected.length === rows.size}
                mixed={!!selected.length && selected.length < rows.size}
                onChange={(v) => {
                  reset();
                  setBranch("");
                  select(v ? [...rows.keys()] : []);
                }}
              />
              {Object.keys(results).length > 0 && (
                <span role="status">
                  已处理{" "}
                  {
                    selected.filter(
                      (p) =>
                        results[p] &&
                        !["执行中", "等待中"].includes(results[p]),
                    ).length
                  }{" "}
                  / {selected.length}
                </span>
              )}
            </div>
            <div className="max-h-[40dvh] divide-y divide-line overflow-auto rounded-control border border-line">
              {Array.from(rows, ([path, q]) => {
                const d = q.getSnapshot().data;
                const local = d?.branch || "—",
                  upstream = d?.upstream || "origin/" + local;
                const direction =
                  mode === "切换分支"
                    ? selected.includes(path)
                      ? local + " → " + (branch || "请选择目标分支")
                      : local
                    : mode === "Pull"
                      ? upstream + " → " + local
                      : mode === "Push"
                        ? local + " → " + upstream
                        : upstream.split("/")[0] + " · " + local;
                return (
                  <div key={path} className="p-2">
                    <Checkbox
                      appearance="square"
                      className="flex min-w-0 items-center gap-2"
                      accessibleName={path}
                      checked={selected.includes(path)}
                      disabled={pending || !!confirm}
                      onChange={(v) => {
                        reset();
                        setBranch("");
                        select(
                          v
                            ? [...selected, path]
                            : selected.filter((p) => p !== path),
                        );
                      }}
                      label={
                        <span className="grid min-w-0 gap-1" data-hint={path}>
                          <span className="flex items-center gap-2">
                            <FolderGlyph className="ui-icon-14 shrink-0" />
                            <strong className="truncate">
                              {pathName(path) || path}
                            </strong>
                          </span>
                          <span
                            className="truncate text-ink-mute"
                            data-hint={direction}
                          >
                            {direction}
                          </span>
                        </span>
                      }
                    />
                    {results[path] && (
                      <div className="whitespace-pre-wrap break-all pl-6">
                        <GitOutput text={results[path]}/>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {mode === "Fetch" && (
              <fieldset disabled={pending}>
                <PruneChoice
                  checked={prune}
                  onChange={(v) => {
                    reset();
                    setPrune(v);
                  }}
                />
              </fieldset>
            )}
            {mode === "切换分支" && (
              <GitField label="目标分支">
                {selected.every((p) => rows.get(p)?.branches) ? (
                  <BranchSelect
                    label="目标分支"
                    disabled={pending || !!confirm || !selected.length}
                    placeholder="选择共同分支"
                    mixed
                    options={choices}
                    value={branch}
                    loading={loading}
                    empty={loadError || "没有共同分支"}
                    onChange={(v) => {
                      reset();
                      setBranch(v);
                    }}
                  />
                ) : (
                  <input
                    aria-label="目标分支"
                    className={dialogInputClass}
                    disabled={pending || !!confirm}
                    value={branch}
                    onChange={(e) => {
                      reset();
                      setBranch(e.target.value);
                    }}
                  />
                )}
              </GitField>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {failed.length > 0 && !confirm && (
                <ActionButton
                  size="dialog"
                  tone="secondary"
                  disabled={pending}
                  onClick={() => void run(failed, last)}
                >
                  重试失败项
                </ActionButton>
              )}
              <ActionButton
                size="dialog"
                tone="secondary"
                onClick={confirm ? reset : close}
              >
                {pending ? "取消后续操作" : confirm ? "上一步" : "取消"}
              </ActionButton>
              <ActionButton
                size="dialog"
                tone="primary"
                disabled={
                  pending ||
                  !selected.length ||
                  (mode === "切换分支" && !branch.trim())
                }
                onClick={() => {
                  if (confirm) void run(selected, confirm);
                  else if (mode === "Fetch") void run(selected);
                  else if (mode === "Push") void run(selected, "预览");
                  else plan(mode);
                }}
              >
                {confirm
                  ? confirm === "Push"
                    ? "确认推送"
                    : confirm === "Pull"
                      ? "确认拉取"
                      : "确认切换分支"
                  : mode === "Fetch"
                    ? "批量获取"
                    : mode === "Push"
                      ? "预览推送"
                      : mode === "Pull"
                        ? "预览拉取"
                        : "预览切换"}
              </ActionButton>
            </div>
          </div>
        </ModalShell>
      )}
    </>
  );
}
