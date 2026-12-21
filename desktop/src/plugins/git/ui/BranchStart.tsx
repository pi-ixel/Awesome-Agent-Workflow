import { GitField } from "./GitDialog.tsx";
import { useBranches, branchRef } from "./useBranches.ts";
import { BranchSelect } from "../../../shared/ui/BranchSelect.tsx";
import type { ProjectGitQuery } from "../types.ts";

export function BranchStart({
  query,
  current,
  value,
  change,
  upstream = false,
}: {
  query: ProjectGitQuery;
  upstream?: boolean;
  current: string;
  value: string;
  change: (v: string) => void;
}) {
  const { rows, error } = useBranches(query);
  const options = (rows ?? [])
    .filter((r) => (upstream ? r.remote : !r.current))
    .map(branchRef);
  if (!upstream) options.unshift("");
  const label = upstream ? "上游分支" : "起始分支";
  if (!query.branches) return null;
  return (
    <GitField label={label}>
      <div className="min-w-0 flex-1">
        <BranchSelect
          mixed
          label={label}
          placeholder={upstream ? "选择远程分支" : current || "HEAD"}
          options={options}
          value={value}
          disabled={!rows}
          onChange={change}
        />
        {error && (
          <span role="alert" className="text-danger-ink">
            {error}
          </span>
        )}
      </div>
    </GitField>
  );
}
