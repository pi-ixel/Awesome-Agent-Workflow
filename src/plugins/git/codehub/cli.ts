import type { CodehubAuthStatus, CodehubHost } from "../../host/types.ts";
import type {
  CodehubKind,
  CodehubScope,
  CodehubUser,
  CodehubProjectInfo,
  CodehubRequestSummary,
  CodehubRequestDetail,
  CodehubFileChange,
  CodehubThread,
} from "./types.ts";
import * as parse from "./parse.ts";
import { CodehubError, codehubFailure } from "./errors.ts";

export interface CodehubCli {
  authStatus(): Promise<CodehubAuthStatus>;
  readonly install?: CodehubHost["install"];
  user(): Promise<CodehubUser | undefined>;
  project(project: string): Promise<CodehubProjectInfo | undefined>;
  listRequests(input: {
    project?: string;
    kind?: CodehubKind;
    personal?: boolean;
    host?: string;
    state?: "opened" | "all";
    scope?: CodehubScope;
  }): Promise<readonly CodehubRequestSummary[]>;
  viewRequest(
    project: string,
    iid: number,
    kind?: CodehubKind,
    host?: string,
  ): Promise<CodehubRequestDetail | null>;
  changes(
    project: string,
    iid: number,
    kind?: CodehubKind,
    host?: string,
  ): Promise<readonly CodehubFileChange[]>;
  threads(
    project: string,
    iid: number,
    host?: string,
  ): Promise<readonly CodehubThread[]>;
  createReview(
    project: string,
    iid: number,
    issue: {
      path: string;
      startLine?: number;
      line: number;
      side: "old" | "new";
      body: string;
    },
    host: string,
  ): Promise<void>;
}

export function createCodehubCli(native: CodehubHost): CodehubCli {
  function rejectHostError(cause: unknown): never {
    throw codehubFailure(
      cause instanceof Error ? cause.message : String(cause),
    );
  }

  async function run(args: string[], host?: string): Promise<unknown> {
    const result = await native
      .run(host ? ["-H", host, ...args] : args)
      .catch(rejectHostError);
    if (!result.ok) {
      if (result.failure === "missing") throw new CodehubError("missing");
      if (result.failure === "spawn") throw new CodehubError("launch");
      if (result.failure === "timeout") throw new CodehubError("timeout");
      throw codehubFailure(result.stderr + "\n" + result.stdout, result.code);
    }
    const stdout = result.stdout.trim();
    if (
      args[0] === "review" &&
      (args[1] === "list" || args[1] === "create") &&
      !stdout &&
      !result.stderr.trim()
    )
      return [];
    let json: unknown;
    try {
      json = JSON.parse(stdout);
    } catch {
      const error = codehubFailure(result.stderr + "\n" + result.stdout);
      if (error.kind !== "unknown") throw error;
      throw new Error("codehub-cli 未返回有效的 JSON 数据。");
    }
    const payload = parse.unwrap(json);
    if (
      args[0] === "review" &&
      result.stderr.trim() &&
      parse.isEmptyReview(payload)
    ) {
      const error = codehubFailure(result.stderr);
      if (error.kind !== "unknown") throw error;
    }
    return payload;
  }
  const projectInfo = async (project: string, host?: string) =>
    parse.project(
      await run(["project", "view", project, "--view", "simple"], host),
    );
  async function infer(project: string, host?: string) {
    const info = await projectInfo(project, host);
    return info?.developMode === "normal" ? "mr" : "cr";
  }
  const target = (iid: number, project: string) => [String(iid), "-p", project];
  const { install } = native;
  return {
    authStatus: () => native.authStatus().catch(rejectHostError),
    install: install
      ? (onProgress) => install(onProgress).catch(rejectHostError)
      : undefined,
    // 首次安装后可能没有默认站点或 profile，身份查询也要显式指定站点。
    user: async () => parse.user(await run(["user", "view"], "yellow")),
    project: projectInfo,
    async listRequests({ project, kind, personal, host, state, scope }) {
      if (!personal && !project) throw new Error("请指定 CodeHub 项目。");
      const type = kind ?? (project ? await infer(project, host) : "mr");
      const result = await run(
        [
          type,
          "list",
          ...(personal ? ["--personal"] : ["-p", project!]),
          "--state",
          state ?? (personal ? "all" : "opened"),
          "--limit",
          personal ? "50" : "100",
          "--order-by",
          "updated_at",
          "--sort",
          "desc",
          ...(scope ? ["--scope", scope] : []),
        ],
        host,
      );
      const items = parse
        .rows(result, "merge_requests", "change_requests", "requests")
        .map((r) => parse.request(r, host))
        .filter((r) => r !== null);
      return items;
    },
    async viewRequest(project, iid, kind, host) {
      return parse.request(
        await run(
          [
            kind ?? (await infer(project, host)),
            "view",
            ...target(iid, project),
          ],
          host,
        ),
        host,
      );
    },
    async changes(project, iid, kind, host) {
      return parse
        .rows(
          await run(
            [
              kind ?? (await infer(project, host)),
              "changes",
              ...target(iid, project),
            ],
            host,
          ),
          "changes",
          "files",
          "diffs",
        )
        .map(parse.change)
        .filter((file) => file.path);
    },
    async threads(project, iid, host) {
      return parse.threads(
        await run(
          [
            "review",
            "list",
            ...target(iid, project),
            "--limit",
            "100",
            "--source",
            "all",
          ],
          host,
        ),
      );
    },
    async createReview(
      project,
      iid,
      { path, startLine, line, side, body },
      host,
    ) {
      await run(
        [
          "review",
          "create",
          ...target(iid, project),
          "--body",
          body,
          "--path",
          path,
          "--line",
          startLine === undefined || startLine === line
            ? String(line)
            : `${startLine}-${line}`,
          "--side",
          side,
        ],
        host,
      );
    },
  };
}
