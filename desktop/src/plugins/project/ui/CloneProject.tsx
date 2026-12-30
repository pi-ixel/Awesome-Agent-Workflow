import { ChevronDownIcon, FolderGlyph } from "../../../shared/ui/icons.tsx";
import { BranchSelect } from "../../../shared/ui/BranchSelect.tsx";
import { parseRemoteProjectPath } from "../../../shared/panelPaths.ts";
import { useEffect, useRef, useState } from "react";
import { ActionButton, Listbox } from "../../../shared/ui/controls.tsx";
import { dialogInputClass } from "../../../shared/ui/SettingsPageParts.tsx";
import type { CloneLocations, CloneRepository } from "../../git/types.ts";
export function CloneProject({
  remoteParents = [],
  locations,
  cancel,
  clone,
  pick,
  open,
}: {
  remoteParents?: readonly string[];
  locations?: CloneLocations;
  cancel?: () => void;
  clone: CloneRepository;
  pick: () => Promise<string | null>;
  open: (path: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [parent, setParent] = useState(() => locations?.recall("local") ?? "");
  const [names, setNames] = useState<string[]>();
  const [loading, loadingSet] = useState(false);
  const read = useRef(0);
  const hostOf = (path: string) =>
    parseRemoteProjectPath(path) ? locations?.host(path) : "local";
  const hosts = new Map<string, string[]>();
  for (const path of remoteParents) {
    const host = hostOf(path);
    if (host) hosts.set(host, [...(hosts.get(host) ?? []), path]);
  }
  const active = hostOf(parent);
  function clear() {
    read.current++;
    loadingSet(false);
    setBranch("");
    setNames(undefined);
    setError("");
  }
  function choose(path: string) {
    clear();
    setParent(path);
    const host = hostOf(path);
    if (host) locations?.remember(host, path);
  }
  const validUrl =
    /^(?:https:\/\/[^/@\s]+\/|ssh:\/\/(?:[\w.-]+@)?[^/@\s]+\/|[\w.-]+@[\w.-]+:)[^\s]+$/.test(
      url.trim(),
    );
  async function load() {
    if (!locations || loading || !parent || !validUrl) return;
    const current = ++read.current;
    loadingSet(true);
    setError("");
    try {
      const next = await locations.heads(parent, url.trim());
      if (read.current !== current) return;
      setNames(next);
      if (!next.includes(branch)) setBranch("");
    } catch {
      if (read.current === current) {
        setNames(undefined);
        setBranch("");
        setError(
          "无法读取远程分支，请检查仓库地址、网络或访问权限。可重试或使用默认分支。",
        );
      }
    } finally {
      if (read.current === current) loadingSet(false);
    }
  }
  const remote = parseRemoteProjectPath(parent);
  const dest = remote?.remotePath ?? parent;
  const validName =
    !!name.trim() &&
    !/[\\/:*?"<>|]/.test(name) &&
    !/^[-]|[.]$/.test(name.trim());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [progress, report] = useState("");
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
      read.current++;
      controller.current?.abort();
    },
    [],
  );
  async function submit() {
    const current = ++generation.current;
    const task = new AbortController();
    controller.current = task;
    report("正在连接远程仓库");
    setPending(true);
    setError("");
    try {
      const path = await clone(
        parent,
        url.trim(),
        name.trim(),
        branch.trim(),
        task.signal,
        report,
      );
      if (current === generation.current && !task.signal.aborted) open(path);
    } catch (e) {
      if (current === generation.current)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (current === generation.current) setPending(false);
    }
  }
  return (
    <section className="flex flex-col gap-2 text-ui-sm">
      <fieldset disabled={pending} className="flex min-w-0 flex-col gap-4">
        <label className="grid min-w-0 gap-1.5">
          仓库地址
          <input
            className={dialogInputClass}
            placeholder="HTTPS / SSH"
            value={url}
            onChange={(e) => {
              clear();
              setUrl(e.target.value);
              setName(
                e.target.value
                  .trim()
                  .split(/[/:]/)
                  .pop()
                  ?.replace(/\.git$/, "") ?? "",
              );
            }}
          />
        </label>
        <div>
          <div className="mb-1.5">父目录</div>
          <div className="grid min-w-0 gap-2">
            {hosts.size > 0 && (
              <Listbox
                size="field"
                label="克隆位置"
                value={active ?? "local"}
                options={[
                  { value: "local", label: "此电脑" },
                  ...Array.from(hosts.keys(), (host) => ({
                    value: host,
                    label: "SSH · " + host,
                  })),
                ]}
                onChange={(host) => {
                  const last = locations?.recall(host) ?? "";
                  const paths = hosts.get(host);
                  choose(
                    paths
                      ? paths.includes(last)
                        ? last
                        : (paths[0] ?? "")
                      : last,
                  );
                }}
              />
            )}
            {remote && active && hosts.has(active) ? (
              <Listbox
                size="field"
                label="SSH 父目录"
                value={parent}
                options={(hosts.get(active) ?? []).map((p) => ({
                  value: p,
                  label: parseRemoteProjectPath(p)?.remotePath ?? p,
                }))}
                onChange={choose}
              />
            ) : (
              <ActionButton
                tone="secondary"
                size="field"
                aria-label="选择父目录"
                align="start"
                labelOverflow="truncate"
                data-hint={dest || undefined}
                leadingIcon={<FolderGlyph className="ui-icon-14" />}
                trailingIcon={
                  <ChevronDownIcon className="ml-auto ui-icon-12" />
                }
                onClick={() =>
                  void pick().then(
                    (dir) => {
                      if (dir) choose(dir);
                    },
                    (e) => setError(String(e)),
                  )
                }
              >
                {dest || "选择父目录"}
              </ActionButton>
            )}
            {!locations &&
              remoteParents.map((path) => (
                <ActionButton
                  size="dialog"
                  key={path}
                  tone="secondary"
                  onClick={() => choose(path)}
                >
                  SSH · {parseRemoteProjectPath(path)?.remotePath}
                </ActionButton>
              ))}
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-2 items-end gap-2.5">
          <label className="grid min-w-0 gap-1.5">
            目录名
            <input
              className={dialogInputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="grid min-w-0 gap-1.5">
            分支
            <BranchSelect
              key={parent + url}
              label="克隆分支"
              side="top"
              placeholder="远程默认分支"
              value={branch}
              options={["", ...(names ?? [])]}
              loading={loading}
              onChange={setBranch}
              disabled={!locations || !parent || !validUrl || pending}
              load={() => void load()}
            />
          </div>
        </div>
        {parent && validName && (
          <div className="break-all rounded-popover bg-selected/60 p-3">
            <div className="mb-1 text-ui-caption text-ink-mute">将克隆到</div>
            {remote ? "SSH · " + active + " · " : ""}
            {dest.replace(/[\\/]+$/, "")}
            {dest.includes("\\") ? "\\" : "/"}
            {name.trim()}
          </div>
        )}
        {error && (
          <p className="text-danger-ink" role="alert">
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          {cancel && (
            <ActionButton size="dialog" tone="secondary" onClick={cancel}>
              取消
            </ActionButton>
          )}
          <ActionButton
            size="dialog"
            tone="primary"
            disabled={
              !parent ||
              !validName ||
              !validUrl ||
              loading ||
              (!!branch && !names?.includes(branch))
            }
            onClick={() => void submit()}
          >
            {pending ? "正在克隆…" : "克隆并打开"}
          </ActionButton>
        </div>
      </fieldset>
      {pending && (
        <div className="flex items-center justify-between">
          <span role="status">{progress}</span>
          <ActionButton
            size="dialog"
            tone="secondary"
            onClick={() => {
              report("正在取消…");
              controller.current?.abort();
            }}
          >
            取消克隆
          </ActionButton>
        </div>
      )}
    </section>
  );
}
