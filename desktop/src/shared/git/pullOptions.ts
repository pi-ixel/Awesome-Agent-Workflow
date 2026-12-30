export type PullStrategy =
  "default" | "merge" | "rebase" | "ff-only" | "no-ff" | "squash";
export function pullOptions({
  strategy,
  noCommit,
  noVerify,
}: {
  strategy: PullStrategy;
  noCommit?: boolean;
  noVerify?: boolean;
}) {
  const flags = ["--no-edit"];
  switch (strategy) {
    case "default":
      break;
    case "merge":
      flags.push("--no-rebase");
      break;
    case "ff-only":
      flags.push("--ff-only");
      break;
    case "no-ff":
    case "squash":
      flags.push("--no-rebase", "--" + strategy);
      break;
    case "rebase":
      if (noCommit) throw new Error("变基不能与不提交同时使用");
      flags.push("--rebase");
      break;
    default:
      throw new Error("无效的拉取策略");
  }
  if (noCommit) flags.push("--no-commit");
  if (noVerify) flags.push("--no-verify");
  return flags;
}
