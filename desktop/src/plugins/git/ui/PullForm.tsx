import { useState, useRef, useEffect, type ReactNode } from "react";
import { BranchSelect } from "../../../shared/ui/BranchSelect.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import {
  ActionButton,
  Checkbox,
  Listbox,
} from "../../../shared/ui/controls.tsx";
import type { GitAction } from "../../host/types.ts";
import type { ProjectGitQuery } from "../types.ts";
type Pull = Extract<GitAction, { kind: "pull" }>;

export function PullForm({
  query,
  current,
  remote,
  upstream,
  available,
  select,
  cancel,
  submit,
}: {
  query: ProjectGitQuery;
  current: string;
  remote: string;
  upstream?: string | null;
  available: boolean;
  select: ReactNode;
  cancel: () => void;
  submit: (a: Pull) => void;
}) {
  const prefix = remote + "/";
  const tracked = upstream?.startsWith(prefix)
    ? upstream.slice(prefix.length)
    : "";
  const [branch, setBranch] = useState(tracked);
  const [names, setNames] = useState<string[]>([]);
  const [error, fail] = useState("");
  const [reading, busy] = useState(false);
  const [strategy, setStrategy] = useState<Pull["strategy"]>("default");
  const [noCommit, skip] = useState(false);
  const [noVerify, verify] = useState(false);
  const seq = useRef(0);
  useEffect(
    () => () => {
      seq.current++;
    },
    [],
  );
  async function read(refresh = false) {
    if (reading || !available) return;
    const id = ++seq.current;
    busy(true);
    fail("");
    try {
      if (refresh)
        await query.execute?.({ kind: "fetch", remote, prune: false });
      const refs = await query.branches?.();
      if (id !== seq.current) return;
      const next =
        refs
          ?.filter(
            (r) =>
              r.remote &&
              r.name.startsWith(prefix) &&
              r.name !== prefix + "HEAD",
          )
          .map((r) => r.name.slice(prefix.length)) ?? [];
      setNames(next);
      setBranch(
        (old) => [old, tracked, current].find((b) => next.includes(b)) ?? "",
      );
      if (!next.length) fail("暂无远程分支，请刷新分支。");
    } catch {
      if (id === seq.current) {
        setNames([]);
        setBranch("");
        fail("读取远程分支失败，请重试。");
      }
    } finally {
      if (id === seq.current) busy(false);
    }
  }
  return (
    <>
      {select}
      <div className="flex items-center gap-2">
        <code className="shrink-0">git pull</code>
        <div className="min-w-0 flex-1">
          <BranchSelect
            label="拉取分支"
            value={branch}
            options={names}
            placeholder="选择远程分支"
            load={() => void read()}
            empty={reading ? "正在读取…" : error}
            onChange={setBranch}
            disabled={!available}
          />
        </div>
        <ActionButton
          size="compact"
          tone="ghost"
          disabled={reading || !available}
          onClick={() => void read(true)}
        >
          刷新分支
        </ActionButton>
      </div>
      {error && (
        <p role="alert" className="text-danger-ink">
          {error}
        </p>
      )}
      {available && branch && (
        <p className="break-all text-ink-mute">
          {remote}/{branch} → {current}
        </p>
      )}
      <Disclosure summary="修改选项">
        <div className="flex flex-wrap items-center gap-2">
          <Listbox
            label="拉取策略"
            value={strategy}
            options={[
              { value: "default", label: "仓库配置" },
              { value: "merge", label: "合并" },
              { value: "rebase", label: "变基" },
              { value: "ff-only", label: "仅快进" },
              { value: "no-ff", label: "禁止快进" },
              { value: "squash", label: "压缩合并" },
            ]}
            onChange={(v) => {
              setStrategy(v as Pull["strategy"]);
              if (v === "rebase") skip(false);
            }}
          />
          <Checkbox
            label="不自动提交"
            disabled={strategy === "rebase"}
            checked={noCommit}
            onChange={skip}
          />
          <Checkbox label="跳过钩子检查" checked={noVerify} onChange={verify} />
        </div>
      </Disclosure>
      <div className="flex justify-end gap-2">
        <ActionButton size="dialog" tone="secondary" onClick={cancel}>
          取消
        </ActionButton>
        <ActionButton
          size="dialog"
          tone="primary"
          disabled={reading || !branch || !available || !current}
          onClick={() =>
            submit({
              kind: "pull",
              remote,
              branch,
              strategy,
              noCommit,
              noVerify,
            })
          }
        >
          拉取更新
        </ActionButton>
      </div>
    </>
  );
}
