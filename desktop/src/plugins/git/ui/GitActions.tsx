import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import {
  useCallback,
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from "react";
import type {
  GitAction,
  GitReply,
  GitSnapshot,
  GitSelection,
} from "../../host/types.ts";
import type { GitOperation, ProjectGitQuery } from "../types.ts";
import {
  ActionButton,
  Checkbox,
  Listbox,
} from "../../../shared/ui/controls.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import {
  settingsInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import { BranchList } from "./GitEntry.tsx";
import type { GitReviewReveal } from "./reviewNavigation.ts";

const labels = {
  commit: "提交",
  push: "推送",
  pull: "拉取",
  fetch: "获取",
  branch: "分支管理",
  remote: "远程仓库",
  init: "初始化 Git 仓库",
} as const;
export function GitActions({
  query,
  project,
  data,
  busy,
  notify,
  request,
}: {
  query: ProjectGitQuery;
  project: string;
  data: GitSnapshot;
  busy?: (path: string) => boolean;
  notify?: (message: string, error: boolean) => void;
  request?: GitReviewReveal;
}) {
  const [op, setOp] = useState<GitOperation>();
  const [seen, setSeen] = useState<number>();
  const [expanded, expand] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, fail] = useState("");
  const [info, show] = useState("");
  const [preview, setPreview] = useState<GitReply>();
  const [remote, setRemote] = useState(
    data.upstream?.split("/")[0] || "origin",
  );
  const [branch, setBranch] = useState(
    data.upstream?.split("/").slice(1).join("/") || data.branch,
  );
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [strategy, setStrategy] = useState("default");
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState<GitSelection[]>([]);
  const [lines, setLines] = useState<Set<number>>();
  const [amend, setAmend] = useState(false);
  const [force, setForce] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [remotes, setRemotes] = useState<string[]>([]);
  const [trusted, trust] = useState(query.isTrusted?.() ?? false);
  const [automatic, setAutomatic] = useState(query.autoFetch?.() ?? true);
  const [confirm, setConfirm] = useState<GitAction>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const execute = query.execute;
  function reset() {
    fail("");
    show("");
    setBlocked(false);
    setPreview(undefined);
    setLines(undefined);
    setConfirm(undefined);
    setForce(false);
  }
  const start = useCallback(
    (next?: GitOperation) => {
      reset();
      setOp(next);
      expand(next !== "commit");
      setName("");
      setBranch(
        next === "branch"
          ? data.branch
          : data.upstream?.split("/").slice(1).join("/") || data.branch,
      );
    },
    [data.branch, data.upstream],
  );
  useEffect(() => {
    if (request && request.revision !== seen && !pending) {
      setSeen(request.revision);
      const source = request.source;
      if (
        source === "changes" ||
        source === "untracked" ||
        source === "history" || source === "branches"
      )
        start();
      else start(source);
    }
  }, [request, seen, pending, start]);
  useEffect(() => {
    if (
      !execute ||
      !op ||
      !trusted ||
      !["fetch", "pull", "push", "remote"].includes(op)
    )
      return;
    let active = true;
    void execute({ kind: "remotes" }).then(
      (result) => {
        if (!active) return;
        const list = result.text.split(/\r?\n/).filter(Boolean);
        setRemotes(list);
        setRemote((r) => (list.includes(r) ? r : list[0] || "origin"));
      },
      (e) => {
        if (active) fail(describeUnknownError(e));
      },
    );
    return () => {
      active = false;
    };
  }, [execute, op, trusted]);
  if (!execute) return null;
  async function run(action: GitAction, nextPush = false) {
    if (!execute || pending || !trusted) return;
    if (
      ["pull", "switch", "rename", "delete"].includes(action.kind) &&
      (!busy || busy(project) || (data.repoRoot && busy(data.repoRoot)))
    ) {
      fail("当前目录有运行中的会话或状态不可用，请稍后重试。");
      return;
    }
    setPending(true);
    fail("");
    show("");
    try {
      const result = await execute(action);
      if (!alive.current) return;
      if (action.kind === "preview" || action.kind === "previewPush") {
        setPreview(result);
        setLines(undefined);
        return;
      }
      if (action.kind === "compare") {
        show(result.text || "没有差异");
        return;
      }
      notify?.(result.text, false);
      if (action.kind === "commit") {
        setMessage("");
        setSelected([]);
        setAmend(false);
      }
      start(nextPush ? "push" : undefined);
    } catch (e) {
      const reason = describeUnknownError(e);
      fail(reason);
      notify?.(reason, true);
      setBlocked(
        action.kind === "switch" &&
          action.carry === "safe" &&
          /overwritten|local changes|would be lost/i.test(reason),
      );
      setConfirm(undefined);
    } finally {
      if (alive.current) setPending(false);
    }
  }
  function action(
    title: string,
    a: GitAction,
    danger = false,
    disabled = false,
  ) {
    return (
      <ActionButton
        tone={danger ? "danger" : "secondary"}
        disabled={pending || disabled}
        onClick={() => (danger ? setConfirm(a) : void run(a))}
      >
        {title}
      </ActionButton>
    );
  }
  const input = (title: string, value: string, set: (v: string) => void) => (
    <label className="block min-w-0 flex-1 text-ui-sm">
      {title}
      <input
        className={settingsInputClass}
        value={value}
        onChange={(e) => {
          reset();
          set(e.target.value);
        }}
      />
    </label>
  );
  const ops: GitOperation[] = data.repoRoot
    ? ["commit", "push", "pull", "fetch", "branch", "remote"]
    : ["init"];
  const remoteSelect = (
    <div className="flex items-center gap-2">
      <span>远程</span>
      {remotes.length ? (
        <Listbox
          label="远程仓库"
          value={remote}
          options={remotes.map((r) => ({ value: r, label: r }))}
          onChange={(v) => {
            reset();
            setRemote(v);
          }}
        />
      ) : (
        <span>未配置远程仓库</span>
      )}
      <ActionButton tone="ghost" onClick={() => start("remote")}>
        管理远程
      </ActionButton>
    </div>
  );
  let body: ReactNode;
  if (!trusted)
    body = (
      <>
        <p>Git 操作可能运行仓库配置的脚本和 Hooks。仅在信任此项目时继续。</p>
        <p className="break-all text-ink-mute">{data.repoRoot || project}</p>
        <ActionButton
          tone="primary"
          onClick={() => {
            query.authorize?.();
            trust(true);
          }}
        >
          信任此项目并继续
        </ActionButton>
      </>
    );
  else if (confirm)
    body = (
      <>
        <p className="text-danger-ink">确认执行此操作？</p>
        <div className="break-all">
          {confirm.kind === "push"
            ? `带租约强推到 ${confirm.remote}/${confirm.branch}，覆盖预览时的远程历史 ${preview?.remoteOid || "新分支"}`
            : confirm.kind === "delete"
              ? "删除本地分支 " + confirm.branch
              : confirm.kind === "removeRemote"
                ? "删除远程配置 " + confirm.remote
                : "确认修改仓库"}
        </div>
        <div className="flex gap-2">
          <ActionButton tone="secondary" onClick={() => setConfirm(undefined)}>
            返回
          </ActionButton>
          <ActionButton tone="danger" onClick={() => void run(confirm)}>
            确认执行
          </ActionButton>
        </div>
      </>
    );
  else if (op === "init") body = action("初始化 Git 仓库", { kind: "init" });
  else if (op === "commit") {
    const changes = data.changes.filter(
      (c) => c.source !== "branch" && c.source !== "conflict" && !c.oldPath,
    );
    const patch = preview?.text.split("\n") ?? [];
    const partial =
      selected.length === 1 &&
      !patch.some((l) =>
        /^(new file|deleted file|old mode|Binary files|\\\\ )/.test(l),
      );
    const first = patch.findIndex((l) => l.startsWith("@@ "));
    const eligible = (k: number) =>
      partial && first >= 0 && k > first && /^[+-]/.test(patch[k] ?? "");
    const indices = patch.map((_, i) => i).filter(eligible);
    const toggle = (keys: number[], v: boolean) => {
      const copy = new Set(lines ?? indices);
      keys.forEach((k) => (v ? copy.add(k) : copy.delete(k)));
      setLines(copy.size === indices.length ? undefined : copy);
    };
    const files = selected.map((f) => ({
      ...f,
      lines: lines ? [...lines] : undefined,
    }));
    const submit = (push: boolean) =>
      void run(
        { kind: "commit", message, files, amend, token: preview?.token ?? "" },
        push,
      );
    const disabled = !message.trim() || !preview || lines?.size === 0;
    body = (
      <div className={expanded ? "flex min-h-0 flex-wrap gap-3" : "space-y-2"}>
        <div className={expanded ? "min-w-0 flex-1 space-y-2" : "space-y-2"}>
          <div className="max-h-44 overflow-auto">
            {changes.length
              ? changes.map((c) => {
                  const staged = c.source === "staged",
                    has = (s: GitSelection) =>
                      s.path === c.path && s.staged === staged;
                  return (
                    <div key={c.source + c.path} className="py-1">
                      <Checkbox
                        checked={selected.some(has)}
                        label={
                          <span className="break-all">
                            {staged ? "已暂存" : c.status} · {c.path}
                          </span>
                        }
                        onChange={(v) => {
                          reset();
                          setSelected(
                            v
                              ? [...selected, { path: c.path, staged }]
                              : selected.filter((s) => !has(s)),
                          );
                        }}
                      />
                    </div>
                  );
                })
              : "没有可提交的文件"}
          </div>
          {data.changes.some((c) => c.oldPath || c.source === "conflict") && (
            <p>重命名或冲突文件请先单独处理。</p>
          )}
          {action(
            "预览所选变更",
            { kind: "preview", files: selected },
            false,
            !selected.length,
          )}
          <textarea
            aria-label="提交信息"
            placeholder="填写提交信息…"
            className={settingsTextareaClass}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <Checkbox
            label={"修订上次提交 " + (preview?.head.slice(0, 8) ?? "")}
            checked={amend}
            onChange={setAmend}
          />
          <div className="flex flex-wrap gap-2">
            <ActionButton
              tone="primary"
              disabled={disabled}
              onClick={() => submit(false)}
            >
              提交
            </ActionButton>
            <ActionButton
              tone="secondary"
              disabled={disabled}
              onClick={() => submit(true)}
            >
              提交并推送
            </ActionButton>
          </div>
        </div>
        {preview && (
          <div
            className={
              expanded
                ? "max-h-[60vh] min-w-0 flex-[2] overflow-auto"
                : "max-h-52 overflow-auto"
            }
          >
            {patch.length > 2000 ? (
              <p>变更超过 2000 行，请在变更页审查，当前仅支持整文件提交。</p>
            ) : (
              patch.map((l, k) => {
                const hunk = partial && l.startsWith("@@ ");
                const end = hunk
                  ? patch.findIndex((s, j) => j > k && s.startsWith("@@ "))
                  : -1;
                const keys = hunk
                  ? indices.filter((j) => j > k && (end < 0 || j < end))
                  : [k];
                const label = (
                  <span className="whitespace-pre font-mono">{l}</span>
                );
                return (
                  <div
                    key={k}
                    className={
                      eligible(k)
                        ? l.startsWith("+")
                          ? "text-success-ink"
                          : "text-danger-ink"
                        : "text-ink-mute"
                    }
                  >
                    {hunk || eligible(k) ? (
                      <Checkbox
                        label={label}
                        checked={!lines || keys.every((j) => lines.has(j))}
                        onChange={(v) => toggle(keys, v)}
                      />
                    ) : (
                      label
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    );
  } else if (op === "push") {
    const push: GitAction = {
      kind: "push",
      remote,
      branch,
      token: preview?.token ?? "",
      force,
    };
    body = (
      <>
        {remoteSelect}
        {input("目标分支", branch, setBranch)}
        {!preview ? (
          action(
            "预览推送",
            { kind: "previewPush", remote, branch },
            false,
            !remotes.length,
          )
        ) : (
          <>
            <p>
              {preview.head} → {remote}/{branch}{" "}
              {preview.remoteOid ? "" : "· 创建并设置上游"}
            </p>
            <pre className="max-h-60 overflow-auto">
              {preview.text || "没有待推送的提交"}
            </pre>
            <Disclosure summary="更多选项">
              <Checkbox
                label="带租约强推"
                checked={force}
                onChange={setForce}
              />
            </Disclosure>
            {action(force ? "强制推送…" : "推送", push, force)}
          </>
        )}
      </>
    );
  } else if (op === "pull")
    body = (
      <>
        {remoteSelect}
        {input("拉取分支", branch, setBranch)}
        <p>合入当前分支 {data.branch}</p>
        <Listbox
          label="拉取策略"
          value={strategy}
          options={[
            { value: "default", label: "仓库配置" },
            { value: "merge", label: "合并" },
            { value: "rebase", label: "变基" },
          ]}
          onChange={setStrategy}
        />
        {action(
          "拉取更新",
          {
            kind: "pull",
            branch,
            remote,
            strategy:
              strategy === "merge"
                ? "merge"
                : strategy === "rebase"
                  ? "rebase"
                  : "default",
          },
          false,
          !remotes.length,
        )}
      </>
    );
  else if (op === "fetch")
    body = (
      <>
        {remoteSelect}
        <Checkbox
          label="此项目活跃时每 10 分钟自动获取"
          checked={automatic}
          onChange={(v) => {
            setAutomatic(v);
            query.setAutoFetch?.(v);
          }}
        />
        {action(
          "获取远程更新",
          { kind: "fetch", remote, prune: false },
          false,
          !remotes.length,
        )}
        {action(
          "获取并清理失效引用",
          { kind: "fetch", remote, prune: true },
          false,
          !remotes.length,
        )}
      </>
    );
  else if (op === "remote")
    body = (
      <>
        <div className="flex flex-wrap gap-2">
          {remotes.map((r) => (
            <ActionButton
              key={r}
              tone="secondary"
              onClick={() => {
                setRemote(r);
                setUrl("");
              }}
            >
              {r}
            </ActionButton>
          ))}
        </div>
        {input("远程名称", remote, setRemote)}
        {input("HTTPS / SSH 地址", url, setUrl)}
        <div className="flex gap-2">
          {action(
            remotes.includes(remote) ? "更新地址" : "添加远程",
            { kind: "saveRemote", remote, url, edit: remotes.includes(remote) },
            false,
            !url.trim(),
          )}
          {remotes.includes(remote) &&
            action("移除", { kind: "removeRemote", remote }, true)}
        </div>
      </>
    );
  else if (op === "branch")
    body = (
      <>
        <div className="max-h-52 overflow-auto">
          <BranchList
            query={query}
            choose={(v) => {
              reset();
              setBranch(v);
            }}
          />
        </div>
        {input("目标分支", branch, setBranch)}
        <div className="flex flex-wrap gap-2">
          {action("切换", { kind: "switch", branch, carry: "safe" })}
          {action("比较", { kind: "compare", branch })}
          {action(
            "删除",
            { kind: "delete", branch },
            true,
            branch === data.branch,
          )}
        </div>
        {blocked && (
          <div className="flex flex-wrap gap-2">
            {action("搁置后切换", { kind: "switch", branch, carry: "stash" })}
            {action("智能携带修改", { kind: "switch", branch, carry: "smart" })}
          </div>
        )}
        {input("新名称或上游分支", name, setName)}
        <div className="flex flex-wrap gap-2">
          {action(
            "从当前分支新建",
            { kind: "create", branch: name },
            false,
            !name,
          )}
          {action("重命名", { kind: "rename", branch, name }, false, !name)}
          {action(
            "设置上游",
            { kind: "upstream", branch, upstream: name },
            false,
            !name,
          )}
        </div>
      </>
    );
  const content = op && (
    <div className="flex min-h-0 flex-col gap-2 overflow-auto p-3 text-ui-sm">
      <div className="flex items-center gap-2">
        <b className="min-w-0 flex-1 truncate">
          {labels[op]} · {data.branch || project}
        </b>
        {op === "commit" && (
          <ActionButton
            tone="ghost"
            disabled={pending}
            onClick={() => expand(!expanded)}
          >
            {expanded ? "还原" : "放大"}
          </ActionButton>
        )}
        <ActionButton tone="ghost" disabled={pending} onClick={() => start()}>
          关闭
        </ActionButton>
      </div>
      <fieldset disabled={pending} className="min-w-0 space-y-2">
        {body}
      </fieldset>
      {pending && <p role="status">正在执行 Git 操作…</p>}
      {info && <pre className="overflow-auto">{info}</pre>}
      {error && (
        <p
          className="whitespace-pre-wrap break-all text-danger-ink"
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
  return (
    <>
      <div className="flex shrink-0 flex-wrap gap-1 border-b border-line px-2 py-1">
        {ops.map((o) => (
          <ActionButton
            tone="ghost"
            disabled={pending}
            key={o}
            onClick={() => start(o)}
          >
            {labels[o]}
          </ActionButton>
        ))}
      </div>
      {op &&
        (expanded ? (
          <ModalShell
            size={op === "commit" ? "preview" : "default"}
            label={labels[op]}
            onDismiss={() => {
              if (!pending) start();
            }}
          >
            {content}
          </ModalShell>
        ) : (
          <div className="max-h-[65%] overflow-auto border-b border-line">
            {content}
          </div>
        ))}
    </>
  );
}
