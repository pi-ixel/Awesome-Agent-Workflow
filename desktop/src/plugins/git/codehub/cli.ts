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
  CodehubReviewInput,
} from "./types.ts";
import * as parse from "./parse.ts";
import { CodehubError, codehubFailure } from "./errors.ts";

export interface CodehubCli {
  authStatus(): Promise<CodehubAuthStatus>;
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
    input: CodehubReviewInput,
    host?: string,
  ): Promise<unknown>;
  reply(
    project: string,
    iid: number,
    discussion: string,
    body: string,
    host?: string,
  ): Promise<unknown>;
  resolve(
    project: string,
    iid: number,
    discussion: string,
    resolved: boolean,
    host?: string,
  ): Promise<unknown>;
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
    if (!result.stdout.trim() && args[0] === "review" && args[1] !== "list")
      return null;
    let json: unknown;
    try {
      json = JSON.parse(result.stdout.trim());
    } catch {
      const error = codehubFailure(result.stderr + "\n" + result.stdout);
      if (error.kind !== "unknown") throw error;
      throw new Error("codehub-cli 未返回有效的 JSON 数据。");
    }
    return parse.unwrap(json);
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
  return {
    authStatus: () => native.authStatus().catch(rejectHostError),
    user: async () => parse.user(await run(["user", "view"])),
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
      return parse
        .rows(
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
          "discussions",
          "threads",
          "reviews",
        )
        .map(parse.thread);
    },
    createReview(project, iid, input, host) {
      const args = [
        "review",
        "create",
        ...target(iid, project),
        "--body",
        input.body,
      ];
      if (input.path) args.push("--path", input.path);
      if (input.line) args.push("--line", input.line);
      if (input.side) args.push("--side", input.side);
      if (input.severity) args.push("--severity", input.severity);
      return run(args, host);
    },
    reply: (project, iid, discussion, body, host) =>
      run(
        [
          "review",
          "reply",
          ...target(iid, project),
          "--discussion",
          discussion,
          "--body",
          body,
        ],
        host,
      ),
    resolve: (project, iid, discussion, resolved, host) =>
      run(
        [
          "review",
          resolved ? "resolve" : "unresolve",
          ...target(iid, project),
          "--discussion",
          discussion,
        ],
        host,
      ),
  };
}
