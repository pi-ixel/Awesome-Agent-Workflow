import { settingsInputClass } from "../../../shared/ui/inputStyles.ts";
import { useState, useRef, useEffect } from "react";
import { ActionButton, Checkbox } from "../../../shared/ui/controls.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import type { ProjectGitQuery } from "../types.ts";
type Props = {
  paths: readonly string[];
  query: (path: string) => ProjectGitQuery;
  busy?: (path: string) => boolean;
};
export function GitBatch({ paths, query, busy }: Props) {
  const [rows, setRows] = useState<Map<string, ProjectGitQuery>>();
  const [selected, select] = useState<string[]>([]);
  const [results, update] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  type Mode = "Fetch" | "Push" | "预览" | "Pull" | "切换分支";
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
        if (!q.isTrusted?.()) throw new Error("请先在审查中信任此项目");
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
          await q.execute({ kind: "fetch", remote, prune: false });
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
    setRows(undefined);
    select([]);
    reset();
  };
  return (
    <>
      <ActionButton
        tone="ghost"
        size="compact"
        onClick={() =>
          setRows(new Map(paths.map((path) => [path, query(path)])))
        }
      >
        批量操作
      </ActionButton>
      {rows && (
        <ModalShell label="批量 Git 操作" size="default" onDismiss={close}>
          <div className="flex flex-col gap-3 p-4 text-ui-sm">
            <h2>批量 Git 操作</h2>
            {Object.keys(results).length > 0 && (
              <span role="status">
                已处理{" "}
                {
                  selected.filter(
                    (p) =>
                      results[p] && !["执行中", "等待中"].includes(results[p]),
                  ).length
                }{" "}
                / {selected.length}
              </span>
            )}
            {Array.from(rows, ([path, q]) => {
              const data = q.getSnapshot().data;
              return (
                <div key={path} className="flex min-w-0 items-center gap-2">
                  <Checkbox
                    label=""
                    accessibleName={path}
                    disabled={pending}
                    checked={selected.includes(path)}
                    onChange={(e) => {
                      reset();
                      select(
                        e
                          ? [...selected, path]
                          : selected.filter((p) => p !== path),
                      );
                    }}
                  />
                  <span className="min-w-0 flex-1 break-all">
                    {path} · {data?.branch} →{" "}
                    {selected.includes(path) &&
                    (confirm === "切换分支" ||
                      (!confirm && last === "切换分支" && results[path]))
                      ? branch.trim()
                      : data?.upstream || "origin/" + (data?.branch || "—")}
                  </span>
                  {data?.repoRoot && q.authorize && !q.isTrusted?.() && (
                    <ActionButton
                      tone="secondary"
                      size="compact"
                      onClick={() => {
                        q.authorize?.();
                        setRevision((v) => v + 1);
                      }}
                    >
                      信任仓库
                    </ActionButton>
                  )}
                  <span className="min-w-0 max-w-[45%] break-all">
                    {results[path]}
                  </span>
                </div>
              );
            })}
            <div className="flex flex-wrap justify-end gap-2">
              <ActionButton tone="secondary" onClick={close}>
                {pending ? "取消后续操作" : "关闭"}
              </ActionButton>
              <label>
                目标分支
                <input
                  className={settingsInputClass}
                  disabled={pending}
                  value={branch}
                  onChange={(e) => {
                    reset();
                    setBranch(e.target.value);
                  }}
                />
              </label>
              {confirm ? (
                <ActionButton
                  tone="primary"
                  onClick={() => void run(selected, confirm)}
                >
                  确认{confirm === "切换分支" ? "" : " "}
                  {confirm}
                </ActionButton>
              ) : (
                <>
                  <ActionButton
                    tone="secondary"
                    disabled={pending || !selected.length || !branch.trim()}
                    onClick={() => plan("切换分支")}
                  >
                    切换分支
                  </ActionButton>
                  <ActionButton
                    tone="secondary"
                    disabled={pending || !selected.length}
                    onClick={() => plan("Pull")}
                  >
                    Pull
                  </ActionButton>
                  <ActionButton
                    tone="secondary"
                    disabled={pending || !selected.length}
                    onClick={() => void run(selected, "预览")}
                  >
                    预览 Push
                  </ActionButton>
                  {failed.length > 0 && (
                    <ActionButton
                      tone="secondary"
                      disabled={pending}
                      onClick={() =>
                        void run(failed, last === "预览" ? "预览" : last)
                      }
                    >
                      重试失败项
                    </ActionButton>
                  )}
                  <ActionButton
                    tone="primary"
                    disabled={pending || !selected.length}
                    onClick={() => void run(selected)}
                  >
                    执行 Fetch
                  </ActionButton>
                </>
              )}
            </div>
          </div>
        </ModalShell>
      )}
    </>
  );
}
