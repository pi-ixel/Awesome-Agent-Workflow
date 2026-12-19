import { parseRemoteProjectPath } from "../../../shared/panelPaths.ts";
import { useEffect, useRef, useState } from "react";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { settingsInputClass } from "../../../shared/ui/SettingsPageParts.tsx";
import type { CloneRepository } from "../../git/types.ts";
export function CloneProject({
  remoteParents = [],
  clone,
  pick,
  open,
}: {
  remoteParents?: readonly string[];
  clone: CloneRepository;
  pick: () => Promise<string | null>;
  open: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [parent, setParent] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [progress, report] = useState("");
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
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
    <section className="mb-3 flex flex-col gap-2 text-ui-sm">
      <ActionButton
        tone="secondary"
        disabled={pending}
        onClick={() => setExpanded(!expanded)}
      >
        从 Git 克隆
      </ActionButton>
      {expanded && (
        <fieldset disabled={pending} className="flex min-w-0 flex-col gap-2">
          <label>
            仓库地址
            <input
              className={settingsInputClass}
              placeholder="HTTPS / SSH"
              value={url}
              onChange={(e) => {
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
          <label>
            目录名
            <input
              className={settingsInputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            分支
            <input
              className={settingsInputClass}
              placeholder="默认分支"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
            />
          </label>
          <ActionButton
            tone="secondary"
            onClick={() =>
              void pick().then(
                (dir) => {
                  if (dir) setParent(dir);
                },
                (e) => setError(String(e)),
              )
            }
          >
            选择父目录
          </ActionButton>
          {remoteParents.map((path) => (
            <ActionButton
              key={path}
              title={path}
              tone="secondary"
              onClick={() => setParent(path)}
            >
              SSH · {parseRemoteProjectPath(path)?.remotePath}
            </ActionButton>
          ))}
          <span className="break-all">{parent}</span>
          {error && <p role="alert">{error}</p>}
          <ActionButton
            tone="primary"
            disabled={!parent || !name.trim() || !url.trim()}
            onClick={() => void submit()}
          >
            {pending ? "正在克隆…" : "克隆"}
          </ActionButton>
        </fieldset>
      )}
      {pending && (
        <div className="flex items-center justify-between">
          <span role="status">{progress}</span>
          <ActionButton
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
