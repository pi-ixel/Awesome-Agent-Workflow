import { settingsInputClass } from "../../../shared/ui/SettingsPageParts.tsx";
import { useEffect, useState } from "react";
import type { ProjectGitQuery } from "../../git/types.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";

export function WorktreePicker({
  query,
  open,
}: {
  query: () => ProjectGitQuery;
  open: (path: string) => void;
}) {
  const [branch, setBranch] = useState("");
  const [root, setRoot] = useState("");
  async function create() {
    if (!active?.execute) return;
    setPending(true);
    setError("");
    try {
      const result = await active.execute({
        kind: "worktreeAdd",
        branch: branch.trim(),
        root: root.trim(),
      });
      open(result.text);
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
  const [trees, setTrees] = useState<string[]>([]);
  async function load(q: ProjectGitQuery, trust = false) {
    setActive(q);
    setPending(true);
    setError("");
    try {
      if (!q.execute) throw new Error("当前项目不支持工作树");
      if (!q.isTrusted?.()) {
        await q.refresh();
        if (!trust) return;
        q.authorize?.();
      }
      const reply = await q.execute({ kind: "worktrees" });
      setTrees(reply.text.split("\0\0").filter(Boolean));
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="pl-8 text-ui-sm">
      <ActionButton
        size="compact"
        tone="ghost"
        disabled={pending}
        onClick={() => (active ? setActive(undefined) : void load(query()))}
      >
        工作树
      </ActionButton>
      {active && !pending && (
        <div className="flex flex-col gap-1">
          {error && <p role="alert">{error}</p>}
          {!active.isTrusted?.() ? (
            <ActionButton
              tone="secondary"
              onClick={() => void load(active, true)}
            >
              信任此项目并查看工作树
            </ActionButton>
          ) : (
            trees.map((record) => {
              const fields = record.split("\0");
              const path = fields[0]!.slice(9);
              const branch = fields
                .find((s) => s.startsWith("branch refs/heads/"))
                ?.slice(18);
              return (
                <ActionButton
                  key={path}
                  tone="ghost"
                  onClick={() => open(path)}
                >
                  {(branch || "分离 HEAD")+" · "+path}
                </ActionButton>
              );
            })
          )}
          {active.isTrusted?.() && (
            <>
              <label>
                新分支
                <input
                  className={settingsInputClass}
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                />
              </label>
              <label>
                工作树根目录
                <input
                  className={settingsInputClass}
                  placeholder="默认使用 AAW 工作树目录"
                  value={root}
                  onChange={(e) => setRoot(e.target.value)}
                />
              </label>
              <ActionButton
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
