import type { HostCommands, HostStorage } from "../../host/types.ts";
import { repositoryOf } from "../review/codehubReview.ts";
import { createCodehubReviewWorkspace } from "../review/githubReviewWorkspace.ts";
import type { CodehubCli } from "./cli.ts";

export function createCodehubReviewService(
  storage: HostStorage,
  run: HostCommands["runCommand"],
  cli: CodehubCli,
  isAiInspectionEnabled = false,
) {
  return {
    cli,
    workspace: createCodehubReviewWorkspace(
      storage,
      cli,
      isAiInspectionEnabled,
    ),
    async origin(this: void, path: string) {
      const result = await run("git", [
        "-C",
        path,
        "remote",
        "get-url",
        "origin",
      ]);
      if (result.code !== 0) return;
      try {
        const url = new URL(
          result.stdout.trim().replace(/^git@([^:]+):/, "ssh://git@$1/"),
        );
        if (!/codehub/i.test(url.hostname)) return;
        const host = /open/i.test(url.hostname) ? "open" : "yellow";
        return repositoryOf(url.pathname, host);
      } catch {
        return;
      }
    },
  };
}
export type CodehubReviewService = ReturnType<
  typeof createCodehubReviewService
>;
