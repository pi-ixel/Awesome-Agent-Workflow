import { useEffect, useState } from "react";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { GitBranch } from "../../host/types.ts";
import type { ProjectGitQuery } from "../types.ts";

export function branchRef(branch: Pick<GitBranch, "remote" | "name">) {
  return (branch.remote ? "refs/remotes/" : "refs/heads/") + branch.name;
}

// 同仓库刷新保留原列表，忽略过期响应。由仓库查询服务合并并发读取。
export function useBranches(query: ProjectGitQuery, revision?: unknown) {
  const [rows, setRows] = useState<readonly GitBranch[]>();
  const [error, report] = useState("");
  useEffect(() => {
    let active = true;
    void query.branches?.().then(
      (list) => {
        if (active) {
          setRows(list);
          report("");
        }
      },
      (e) => {
        if (active) report(describeUnknownError(e));
      },
    );
    return () => {
      active = false;
    };
  }, [query, revision]);

  return { rows, error };
}
