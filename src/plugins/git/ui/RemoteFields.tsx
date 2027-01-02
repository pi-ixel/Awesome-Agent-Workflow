import {GitOutput} from "./GitOutput.tsx";
import { GitField } from "./GitDialog.tsx";
import { useState } from "react";
import { ActionButton, Checkbox } from "../../../shared/ui/controls.tsx";
import { BranchSelect } from "../../../shared/ui/BranchSelect.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { PlusIcon } from "../../../shared/ui/icons.tsx";

import { dialogInputClass } from "../../../shared/ui/inputStyles.ts";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import type { ProjectGitQuery } from "../types.ts";

export function PruneChoice({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <Checkbox
      appearance="square"
      className="flex items-center gap-2"
      label="清理远程已删除分支的本地跟踪记录"
      checked={checked}
      onChange={onChange}
    />
  );
}
export function PushTarget({
  query,
  remote,
  value,
  change,
  disabled,
}: {
  query: ProjectGitQuery;
  remote: string;
  value: string;
  change: (v: string) => void;
  disabled: boolean;
}) {
  const [create, setCreate] = useState(!query.branches);
  const [names, setNames] = useState<string[]>([]);
  const [error, fail] = useState("");
  const [loading, busy] = useState(false);
  async function read() {
    if (!query.branches || loading) return;
    busy(true);
    fail("");
    try {
      const rows = await query.branches();
      setNames(
        rows
          .filter(
            (r) =>
              r.remote &&
              r.name.startsWith(remote + "/") &&
              r.name !== remote + "/HEAD",
          )
          .map((r) => r.name.slice(remote.length + 1)),
      );
    } catch {
      fail("读取失败，请重新打开选择器");
    } finally {
      busy(false);
    }
  }
  return (
    <GitField label="目标分支">
      <div className="min-w-0 flex-1">
        {create ? (
          <input
            className={dialogInputClass}
            aria-label="新远程分支"
            placeholder="新远程分支名称"
            disabled={disabled}
            value={value}
            onChange={(e) => change(e.target.value)}
          />
        ) : (
          <BranchSelect
            label="目标分支"
            placeholder="选择目标分支"
            options={names}
            value={value}
            onChange={change}
            disabled={disabled}
            load={() => void read()}
            loading={loading}
            empty={error || "暂无远程分支"}
          />
        )}
      </div>
      {query.branches &&
        (create ? (
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => {
              setCreate(false);
              change("");
            }}
          >
            选择已有
          </ActionButton>
        ) : (
          <IconButton
            appearance="toolbar"
            iconSize="compact"
            aria-label="新建远程分支"
            disabled={disabled}
            onClick={() => {
              setCreate(true);
              change("");
            }}
          >
            <PlusIcon className="ui-icon-16" />
          </IconButton>
        ))}
    </GitField>
  );
}
export function PushSummary({ text }: { text: string }) {
  const [commits = "", lost] = text.split(
    /\n(?=强推将移除以下远端独有提交)/,
    2,
  );
  const groups = commits.trim().split(/\n(?=[0-9a-f]{4,64} )/);
  return (
    <div className="max-h-60 divide-y divide-line overflow-auto rounded-control border border-line">
      {groups.map((group, i) => {
        const [heading, ...files] = group.split("\n");
        return (
          <div key={i} className="break-all px-3 py-2">
            {files.length ? (
              <Disclosure summary={heading} defaultOpen={i === 0}>
                <GitOutput text={files.join("\n")}/>
              </Disclosure>
            ) : (
              heading || "没有待推送的提交"
            )}
          </div>
        );
      })}
      {lost && (
        <GitOutput text={lost}/>
      )}
    </div>
  );
}
