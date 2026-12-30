import { GitDialogHeader, GitField } from "./GitDialog.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { useEffect, useState } from "react";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { ActionButton, Listbox } from "../../../shared/ui/controls.tsx";
import { dialogInputClass } from "../../../shared/ui/SettingsPageParts.tsx";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { ProjectGitQuery } from "../types.ts";

export function WorktreeDialog({
  active,
  close,
  open,
  remote,
  commit,
}: {
  active: ProjectGitQuery;
  close: (created: boolean) => void;
  open?: (path: string) => void;
  remote: boolean;
  commit?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [setup, setSetup] = useState<{
    path: string;
    text: string;
    token: string;
    done: boolean;
  }>();
  async function finish(path: string) {
    if (remote && open && active.execute)
      path = (await active.execute({ kind: "worktreeOpen", path })).text;
    close(true);
    open?.(path);
  }
  async function initialize(path: string, token: string) {
    if (!active.execute) return;
    const reply = await active.execute({
      kind: "worktreeSetup",
      path,
      script: script.trim(),
      token,
    });
    if (token) {
      setSetup({ path, text: "", token: "", done: true });
      await finish(path);
    } else
      setSetup({ path, token: reply.token, text: reply.text, done: false });
  }
  async function perform(task: () => Promise<void>) {
    setPending(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(describeUnknownError(e));
    } finally {
      setPending(false);
    }
  }
  async function create() {
    if (!active.execute || !ready?.text) return;
    const settings = { root: root.trim(), script: script.trim() };
    const result = await active.execute(
      commit
        ? {
            kind: "fromCommit",
            mode: "worktree",
            target: commit,
            root: settings.root,
            name: branch.trim(),
          }
        : {
            kind: "worktreeAdd",
            root: settings.root,
            branch: branch.trim(),
            ...(start ? { start } : {}),
          },
    );
    const path = result.text;
    setSetup({ path, text: "", token: "", done: !settings.script });
    active.saveTreeSettings?.(settings);
    if (settings.script) await initialize(path, "");
    else await finish(path);
  }
  const [prefs] = useState(() => active.treeSettings?.());
  const [script, setScript] = useState(prefs?.script ?? "");
  const [root, setRoot] = useState(prefs?.root ?? "");
  const [branch, setBranch] = useState("");
  const [start, choose] = useState("");
  const [refs, update] = useState<{ value: string; label: string }[]>([]);
  const [warning, warn] = useState("");
  const [preview, show] = useState<{
    key: string;
    text?: string;
    error?: string;
  }>();
  const key = JSON.stringify([branch.trim(), root.trim()]);
  const ready = key === preview?.key ? preview : undefined;
  const created = !!setup;
  useEffect(() => {
    if (commit) return;
    let live = true;
    void active.branches?.().then(
      (rows) => {
        if (live)
          update(
            rows.map((b) => ({
              value: (b.remote ? "refs/remotes/" : "refs/heads/") + b.name,
              label: b.name + (b.remote ? " · 远程" : ""),
            })),
          );
      },
      (e) => {
        if (live) warn(describeUnknownError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [active, commit]);
  useEffect(() => {
    const [branch, root] = JSON.parse(key) as [string, string];
    if (!branch || created) return;
    let live = true;
    const timer = setTimeout(() => {
      void active.execute?.({ kind: "worktreeTarget", branch, root }).then(
        (r) => {
          if (live) show({ key, text: r.text });
        },
        (e) => {
          if (live) show({ key, error: describeUnknownError(e) });
        },
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, active, created]);
  return (
    <ModalShell
      size="dialog"
      label="创建工作树"
      onDismiss={() => {
        if (!pending) close(created);
      }}
    >
      <div className="space-y-4 overflow-auto p-5 text-ui-sm">
        <GitDialogHeader
          title={setup ? "工作树初始化" : "创建工作树"}
          close={() => close(created)}
          pending={pending}
        />
        {error && (
          <p role="alert" className="break-all text-danger">
            {error}
          </p>
        )}
        <fieldset disabled={pending} className="grid min-w-0 gap-3">
          {setup ? (
            <div className="space-y-3 break-all">
              <p>工作树已创建 · {setup.path}</p>
              {!setup.done && (
                <>
                  <p>初始化脚本 · {script}。仅在信任脚本和项目依赖时执行。</p>
                  {setup.token && (
                    <pre className="max-h-48 overflow-auto">{setup.text}</pre>
                  )}
                </>
              )}
              <div className="flex justify-end gap-2">
                <ActionButton
                  size="dialog"
                  tone="secondary"
                  onClick={() => void perform(() => finish(setup.path))}
                >
                  {setup.done ? "打开工作树" : open ? "跳过并打开" : "跳过"}
                </ActionButton>
                {!setup.done && (
                  <ActionButton
                    size="dialog"
                    tone="primary"
                    onClick={() =>
                      void perform(() => initialize(setup.path, setup.token))
                    }
                  >
                    {setup.token ? "授权执行一次" : "重新预览"}
                  </ActionButton>
                )}
              </div>
            </div>
          ) : (
            <>
              <GitField label="新分支">
                <input
                  aria-label="新分支"
                  className={dialogInputClass}
                  placeholder="例如 feature/search"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                />
              </GitField>
              <GitField label="起点">
                {commit ? (
                  <span className="break-all">{commit}</span>
                ) : (
                  <Listbox
                    label="起点"
                    fullWidth
                    className="min-h-[34px] text-ui-base"
                    value={start}
                    options={[{ value: "", label: "当前提交 (HEAD)" }, ...refs]}
                    onChange={choose}
                  />
                )}
              </GitField>
              {warning && (
                <p className="text-warn-ink">未能读取其他分支 · {warning}</p>
              )}
              <div className="space-y-1 rounded-control bg-surface-subtle p-3">
                <span className="text-ink-mute">将创建到</span>
                <p className="break-all" aria-live="polite">
                  {ready?.text ||
                    ready?.error ||
                    (branch.trim() ? "正在计算目录…" : "填写新分支后显示目录")}
                </p>
              </div>
              <Disclosure
                summary="高级选项"
                layout="row"
                className="space-y-3"
                defaultOpen={!!prefs?.script || !!prefs?.root}
              >
                <GitField label="工作树根目录">
                  <input
                    aria-label="工作树根目录"
                    className={dialogInputClass}
                    placeholder="默认使用 AAW 工作树目录"
                    value={root}
                    onChange={(e) => setRoot(e.target.value)}
                  />
                </GitField>
                <GitField label="初始化脚本">
                  <input
                    aria-label="初始化脚本（可选）"
                    className={dialogInputClass}
                    placeholder="可选，如 scripts/setup.sh"
                    value={script}
                    onChange={(e) => setScript(e.target.value)}
                  />
                </GitField>
              </Disclosure>
              <div className="flex justify-end gap-2">
                <ActionButton
                  size="dialog"
                  tone="secondary"
                  onClick={() => close(false)}
                >
                  取消
                </ActionButton>
                <ActionButton
                  size="dialog"
                  tone="primary"
                  disabled={!ready?.text || pending}
                  onClick={() => void perform(create)}
                >
                  {open ? "创建并打开" : "创建工作树"}
                </ActionButton>
              </div>
            </>
          )}
        </fieldset>
      </div>
    </ModalShell>
  );
}
