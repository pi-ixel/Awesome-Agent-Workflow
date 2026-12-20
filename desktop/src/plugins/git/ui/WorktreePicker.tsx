import { pathKey, projectFolderPath } from "../../../shared/panelPaths.ts";
import { dialogInputClass } from "../../../shared/ui/SettingsPageParts.tsx";
import { useEffect, useState, useEffectEvent, useRef } from "react";
import type { ProjectGitQuery } from "../types.ts";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ForkArrowIcon,GitBranchIcon } from "../../../shared/ui/icons.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";

export function WorktreePicker({
  query,
  embedded = false,
  remote = false,
  open,
  busy,
  sessions,
}: {
  embedded?: boolean;
  remote?: boolean;
  busy?: (path: string) => boolean;
  sessions?: Readonly<
    Record<
      string,
      readonly { id: string; title: string; updatedAt: string | null }[]
    >
  >;
  query: () => ProjectGitQuery;
  open: (path: string) => void;
}) {
  const [branch, setBranch] = useState("");
  const [root, setRoot] = useState("");
  const [script, setScript] = useState("");
  const [setup, setSetup] = useState<{
    path: string;
    token: string;
    text: string;
  }>();
  async function openTree(path: string) {
    if (!remote) {
      open(path);
      return;
    }
    if (!active?.execute) return;
    setPending(true);
    try {
      const r = await active.execute({ kind: "worktreeOpen", path });
      open(r.text);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  async function initialize(path: string, token = "") {
    if (!active?.execute) return;
    setPending(true);
    setError("");
    setSetup({ path, text: "", token: "" });
    try {
      const reply = await active.execute({
        kind: "worktreeSetup",
        path,
        script: script.trim(),
        token,
      });
      if (token) await openTree(path);
      else setSetup({ path, token: reply.token, text: reply.text });
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  async function create() {
    if (!active?.execute) return;
    setPending(true);
    setError("");
    try {
      active.saveTreeSettings?.({ root: root.trim(), script: script.trim() });
      const result = await active.execute({
        kind: "worktreeAdd",
        branch: branch.trim(),
        root: root.trim(),
      });
      if (script.trim()) await initialize(result.text);
      else await openTree(result.text);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  const [active, setActive] = useState<ProjectGitQuery>();
  useEffect(() => active?.subscribe(() => {}), [active]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [details, update] = useState<Record<string, string>>({});
  const [confirm, ask] = useState("");
  async function inspect(path: string, size: boolean) {
    if (!active?.execute) return;
    setPending(true);
    setError("");
    try {
      const r = await active.execute({ kind: "worktreeInfo", path, size });
      update((old) => ({ ...old, [path]: r.text }));
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  async function remove(path: string) {
    ask("");
    if (!active?.execute || !busy || busy(treeProject(path))) {
      setError("会话运行中或状态不可用，不能移除");
      return;
    }
    setPending(true);
    setError("");
    try {
      await active.execute({ kind: "worktreeRemove", path });
      await load(active);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  const [projects, setProjects] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const treeProject = (path: string) =>
    remote ? (projects[path] ?? "") : path;
  const [trees, setTrees] = useState<string[]>([]);
  const loading = useRef<ProjectGitQuery | null>(null);
  async function load(q: ProjectGitQuery) {
    // The embedded view can mount its effect twice before the first read settles.
    if (loading.current === q) return;
    loading.current = q;
    if (!active) {
      const prefs = q.treeSettings?.();
      setScript(prefs?.script ?? "");
      setRoot(prefs?.root ?? "");
      ask("");
      update({});
      setSetup(undefined);
    }
    setActive(q);
    setPending(true);
    setError("");
    try {
      if (!q.execute) throw new Error("当前项目不支持工作树");
      const reply = await q.execute({ kind: "worktrees" });
      if (loading.current !== q) return;
      setProjects(reply.treeProjects ?? {});
      setTrees(reply.text.split("\0\0").filter(Boolean));
    } catch (e) {
      if (loading.current === q) setError(String(e));
    } finally {
      if (loading.current === q) {
        loading.current = null;
        setPending(false);
      }
    }
  }
  const [creating, createForm] = useState(false);
  const initialLoad = useEffectEvent(() => void load(query()));
  useEffect(() => {
    if (embedded) initialLoad();
  }, [embedded]);
  return (
    <div
      className={
        embedded
          ? "min-h-0 flex-1 overflow-auto p-3 text-ui-sm"
          : "pl-8 text-ui-sm"
      }
    >
      {embedded ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line pb-2">
          <b className="mr-auto">工作树 · {trees.length}</b>
          <ActionButton
            size="compact"
            disabled={pending}
            tone="secondary"
            onClick={() => active && void load(active)}
          >
            刷新
          </ActionButton>
          {active?.execute && (
            <ActionButton
              size="compact"
              tone="primary"
              disabled={pending}
              onClick={() => createForm(!creating)}
            >
              {creating ? "返回列表" : "创建工作树"}
            </ActionButton>
          )}
        </div>
      ) : (
        <IconButton aria-label="工作树" data-hint="工作树" aria-expanded={!!active}
          className={"absolute right-2 top-2 focus-visible:opacity-100 group-hover/project:opacity-100 group-focus-within/project:opacity-100 [@media(hover:none)]:opacity-100 "+(active?"":"opacity-0")}
          disabled={pending}
          onClick={() => (active ? setActive(undefined) : void load(query()))}>
          <ForkArrowIcon className="ui-icon-16"/>
        </IconButton>
      )}
      {pending && <span role="status">正在处理工作树…</span>}
      {active && !pending && (
        <div className="flex flex-col gap-1">
          {error && <p role="alert">{error}</p>}
          {setup ? (
            <div className="flex flex-col gap-2 break-all">
              <p>工作树已创建 · {setup.path}</p>
              <p>初始化脚本 · {script}。仅在信任脚本和项目依赖时执行。</p>
              {setup.token && (
                <pre className="max-h-48 overflow-auto">{setup.text}</pre>
              )}
              <ActionButton size="dialog"
                tone="secondary"
                onClick={() => void openTree(setup.path)}
              >
                跳过并打开
              </ActionButton>
              <ActionButton size="dialog"
                tone="primary"
                onClick={() => void initialize(setup.path, setup.token)}
              >
                {setup.token ? "授权执行一次" : "重新预览"}
              </ActionButton>
            </div>
          ) : (
            !creating &&
            trees.map((record, index) => {
              const fields = record.split("\0");
              const path = fields[0]!.slice(9);
              const branch = fields
                .find((s) => s.startsWith("branch refs/heads/"))
                ?.slice(18);

              const related = Object.entries(sessions ?? {})
                .filter(
                  ([p]) =>
                    pathKey(projectFolderPath(p)) ===
                    pathKey(treeProject(path)),
                )
                .flatMap(([, rows]) => rows)
                .sort((a, b) =>
                  (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
                );
              return (
                <div
                  key={path}
                  className="flex min-w-0 flex-col gap-1 border-b border-line py-2"
                >
                  {embedded && (
                    <div className="flex gap-2 text-ink-mute">
                      <span>{index === 0 ? "主工作树" : "关联工作树"}</span>
                      {busy?.(treeProject(path)) && (
                        <span className="text-warn-ink">会话运行中</span>
                      )}
                      {fields.some((v) => v.startsWith("locked")) && (
                        <span>已锁定</span>
                      )}
                    </div>
                  )}
                  {embedded ? (
                    <NavigationRow
                      layout="compound"
                      className="w-full! gap-2 py-2"
                      onClick={() => void openTree(path)}
                    >
                      <GitBranchIcon className="ui-icon-16" />
                      <span className="min-w-0 flex-1">
                        <b>{branch || "分离 HEAD"}</b>
                        <span
                          className="block truncate text-ink-mute"
                          data-hint={path}
                        >
                          {path}
                        </span>
                      </span>
                      <span>打开</span>
                    </NavigationRow>
                  ) : (
                    <ActionButton
                      size="compact"
                      align="start"
                      className="break-all"
                      tone="ghost"
                      onClick={() => void openTree(path)}
                    >
                      {(branch || "分离 HEAD") + " · " + path}
                    </ActionButton>
                  )}
                  {related.length > 0 && (
                    <div className="break-all text-ink-mute">
                      关联会话 · {related.map((r) => r.title).join("、")}{" "}
                      {related[0]?.updatedAt &&
                        " · 最近活动 " +
                          new Date(related[0].updatedAt).toLocaleString()}
                    </div>
                  )}
                  {details[path] && <span>{details[path]}</span>}
                  <div className="flex flex-wrap gap-1">
                    <ActionButton
                      tone="secondary"
                      size="compact"
                      onClick={() => void inspect(path, false)}
                    >
                      查看状态
                    </ActionButton>
                    <ActionButton
                      tone="secondary"
                      size="compact"
                      onClick={() => void inspect(path, true)}
                    >
                      统计大小
                    </ActionButton>
                    {index > 0 &&
                      busy &&
                      !fields.some(
                        (v) =>
                          v.startsWith("locked") || v.startsWith("prunable"),
                      ) &&
                      (confirm === path ? (
                        <>
                          <p className="break-all">
                            将删除目录 {path}，保留分支和会话记录。
                          </p>
                          <ActionButton size="dialog"
                            tone="secondary"
                            onClick={() => ask("")}
                          >
                            取消
                          </ActionButton>
                          <ActionButton size="dialog"
                            tone="danger"
                            onClick={() => void remove(path)}
                          >
                            确认移除
                          </ActionButton>
                        </>
                      ) : (
                        <ActionButton
                          tone="danger"
                          size="compact"
                          disabled={busy(treeProject(path))}
                          onClick={() => ask(path)}
                        >
                          移除工作树
                        </ActionButton>
                      ))}
                  </div>
                </div>
              );
            })
          )}
          {(!embedded || creating) && !setup && active.execute && (
            <>
              <label className="grid min-w-0 gap-1.5">
                初始化脚本（可选）
                <input
                  className={dialogInputClass}
                  value={script}
                  placeholder="工作树内的相对路径，如 scripts/setup.sh"
                  onChange={(e) => setScript(e.target.value)}
                />
              </label>
              <label className="grid min-w-0 gap-1.5">
                新分支
                <input
                  className={dialogInputClass}
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                />
              </label>
              <label className="grid min-w-0 gap-1.5">
                工作树根目录
                <input
                  className={dialogInputClass}
                  placeholder="默认使用 AAW 工作树目录"
                  value={root}
                  onChange={(e) => setRoot(e.target.value)}
                />
              </label>
              <ActionButton size="dialog"
                tone="primary"
                disabled={!branch.trim()}
                onClick={() => void create()}
              >
                创建并打开
              </ActionButton>
            </>
          )}
        </div>
      )}
    </div>
  );
}
