/**
 * 核对证据：Supervisor 说做到了，凭的那段原文要真的在命令输出、文件或用户的话里。
 *
 * - 会话自己说的只算自称，不能凭它结束事项；
 * - 命令要是开始之后运行的，并且成功；执行会话跑的、负责的那个自己跑的都算；
 * - 交给 Bot 的那几份里开的会话，也算这件事的；
 * - 之后同一个项目又改过文件的，要重新验证；
 * - 测试文件里写了什么只说明有这个测试，不说明它通过了。
 */
import type { SessionRecordsHost } from "../../host/types.ts";
import type {
  LiveSessionSnapshot,
  SessionTarget,
} from "../../project/service.ts";
import {
  sameProject,
  type Evidence,
  type EvidenceKind,
  type Matter,
  type WorkSession,
} from "../matters/model.ts";
import { userMessagesOf } from "../works/runner.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { includesQuote, isQuoteOf, textsOf } from "./quotes.ts";
import { scopeOf } from "./sessionTools.ts";

export interface EvidenceInput {
  readonly kind: EvidenceKind;
  readonly quote: string;
  /** file：文件路径。 */
  readonly path?: string;
  /** command：非零退出码本来就是要的结果。 */
  readonly isFailureExpected?: boolean;
}

/** 说话的地方：一段打开的会话，和用户什么时候在里面说的。 */
export interface Place {
  readonly label: string;
  readonly target: SessionTarget;
  /** 事项的经过里记下的，会话没开着时也查得到。 */
  readonly said?: (since: number) => readonly string[];
}

type SessionItem = LiveSessionSnapshot["items"][number];

const minLength = 4;
const testFile =
  /(^|[\\/])(__tests__|tests?|specs?)[\\/]|[._-](test|spec)s?\.[^.\\/]+$|(^|[\\/])test_[^\\/]+$/i;
const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;

export function createEvidence(deps: {
  readonly records?: Pick<SessionRecordsHost, "findQuote" | "toolCalls">;
  readonly live: (target: SessionTarget) => LiveSessionSnapshot | undefined;
  readonly readFile: (path: string) => Promise<string>;
  /** 交给 Bot 的那几份。 */
  readonly get?: (matterId: string) => Matter | undefined;
  /** 负责这件事的是谁，证据里写明是它自己跑的。 */
  readonly nameOf?: (matter: Matter) => string;
  /** 它写的文件放在哪几个目录，相对路径也找得到。 */
  readonly foldersOf?: (matter: Matter) => Promise<readonly string[]>;
  readonly now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  /** 这件事自己的，和它交给 Bot 的那几份里的。 */
  const worksOf = (matter: Matter): Matter["works"] => [
    ...matter.works,
    ...matter.works.flatMap(
      ({ matterId }) => (matterId && deps.get?.(matterId)?.works) || [],
    ),
  ];
  const sessionsOf = (matter: Matter): readonly WorkSession[] =>
    worksOf(matter).flatMap(({ session }) => (session ? [session] : []));
  const projectsOf = (matter: Matter): readonly string[] => [
    ...new Map(
      [...worksOf(matter).map(({ project }) => project), matter.project ?? ""]
        .filter(Boolean)
        .map((path) => [pathKey(path), path]),
    ).values(),
  ];

  interface Run {
    readonly title: string;
    readonly at: number;
    readonly exitCode?: number;
    readonly isFailed: boolean;
    /** 在哪个会话里跑的。 */
    readonly by: string;
    readonly project?: string | undefined;
  }

  /** 输出里有这段话的最近一次。记录可能还没写到磁盘，先看打开着的会话。 */
  function lastRun(
    items: readonly SessionItem[],
    quote: string,
    since: number,
  ): (Omit<Run, "by"> & { readonly item: SessionItem }) | undefined {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]!;
      if (item.kind !== "tool") continue;
      const at = item.endedAt ?? item.startedAt ?? 0;
      if (at && at < since) return undefined;
      const output = `${textsOf(item.rawOutput)}\n${textsOf(item.content)}`;
      if (!includesQuote(output, quote)) continue;
      const exitCode = exitCodeOf(item.rawOutput);
      return {
        item,
        title: item.title,
        at: at || now(),
        isFailed: item.status === "failed" || (exitCode ?? 0) !== 0,
        ...(exitCode === undefined ? {} : { exitCode }),
      };
    }
    return undefined;
  }

  /**
   * 负责的那个自己跑的命令也算：只认真的运行，不认它查记录看到的（那里面有会话自己说的），
   * 也不认把引文写在命令里打印出来的。
   */
  const isOwnRun = (item: SessionItem, quote: string) =>
    item.kind === "tool" &&
    item.toolKind === "execute" &&
    !includesQuote(textsOf(item.rawInput), quote);

  async function recordedRuns(
    sessions: readonly WorkSession[],
    quote: string,
    since: number,
  ): Promise<readonly Run[]> {
    const hits =
      (await deps.records?.findQuote({
        scopes: sessions.map(scopeOf),
        quote,
      })) ?? [];
    if (!hits.some(({ source }) => source === "tool"))
      return looseRuns(sessions, quote, since);
    return hits.flatMap((hit) => {
      const at = hit.at ? Date.parse(hit.at) : NaN;
      const session = sessions.find((item) => scopeOf(item) === hit.scope);
      if (
        hit.source !== "tool" ||
        !session ||
        (Number.isFinite(at) && at < since)
      )
        return [];
      return [
        {
          title: hit.title ?? "命令",
          at: Number.isFinite(at) ? at : now(),
          isFailed: hit.status === "failed" || (hit.exitCode ?? 0) !== 0,
          ...(hit.exitCode === undefined ? {} : { exitCode: hit.exitCode }),
          by: session.title,
          project: session.workspacePath,
        },
      ];
    });
  }

  /** 引文和记录不是一字不差的：把跑过的命令的输出读出来，按同样宽的标准再比一遍。 */
  async function looseRuns(
    sessions: readonly WorkSession[],
    quote: string,
    since: number,
  ): Promise<readonly Run[]> {
    if (!deps.records) return [];
    const pages = await Promise.all(
      sessions.map(async (session) => {
        const { calls } = await deps
          .records!.toolCalls({
            scope: scopeOf(session),
            from: new Date(since).toISOString(),
            onlyActions: true,
            limit: 100,
            maxOutput: 20_000,
          })
          .catch(() => ({ calls: [] }));
        return calls.flatMap((call): readonly Run[] => {
          const at = call.at ? Date.parse(call.at) : NaN;
          if (call.kind !== "execute" || !includesQuote(call.output, quote))
            return [];
          return [
            {
              title: call.title,
              at: Number.isFinite(at) ? at : now(),
              isFailed: call.status === "failed" || (call.exitCode ?? 0) !== 0,
              ...(call.exitCode === undefined
                ? {}
                : { exitCode: call.exitCode }),
              by: session.title,
              project: session.workspacePath,
            },
          ];
        });
      }),
    );
    return pages.flat();
  }

  /** 负责的那个自己跑的命令写着在哪个项目里跑；认不出或写了几个时不限定。 */
  function ranIn(matter: Matter, item: SessionItem): string | undefined {
    if (item.kind !== "tool") return undefined;
    const input = `${textsOf(item.rawInput)}\n${item.title}`
      .replaceAll("\\", "/")
      .toLowerCase();
    const projects = projectsOf(matter).filter((project) => {
      const path = pathKey(project).toLowerCase();
      // Git Bash 里 D:/a 写成 /d/a。
      return [path, path.replace(/^([a-z]):/, "/$1")].some((form) =>
        input
          .split(form)
          .slice(1)
          .some((rest) => !/^[\w.-]/.test(rest)),
      );
    });
    return projects.length === 1 ? projects[0] : undefined;
  }

  /** 从最近的一次看起，取第一个成功、之后又没改过文件的。 */
  async function command(
    matter: Matter,
    { quote, isFailureExpected }: EvidenceInput,
    since: number,
    own?: SessionTarget,
  ): Promise<Evidence> {
    const sessions = sessionsOf(matter);
    let problem = "";
    const pick = async (runs: readonly Run[]) => {
      for (const run of [...runs].sort((a, b) => b.at - a.at)) {
        const evidence: Evidence = {
          kind: "command",
          quote,
          from: `${clip(run.title, 120)}（${run.by}）`,
          at: run.at,
          ...(run.project ? { project: run.project } : {}),
        };
        const reason =
          run.isFailed && !isFailureExpected
            ? `「${clip(run.title, 80)}」没有成功${run.exitCode === undefined ? "" : `（退出码 ${run.exitCode}）`}，不能说明做到了`
            : await staleReason(matter, evidence);
        if (!reason) return evidence;
        problem ||= reason;
      }
      return undefined;
    };
    const ownRun =
      own &&
      lastRun(
        (deps.live(own)?.items ?? []).filter((item) => isOwnRun(item, quote)),
        quote,
        since,
      );
    const found =
      (await pick([
        ...(ownRun
          ? [
              {
                ...ownRun,
                by: `${deps.nameOf?.(matter) ?? "Supervisor"} 自己跑的`,
                project: ranIn(matter, ownRun.item),
              },
            ]
          : []),
        ...sessions.flatMap((session) => {
          const run = lastRun(deps.live(session)?.items ?? [], quote, since);
          return run
            ? [{ ...run, by: session.title, project: session.workspacePath }]
            : [];
        }),
      ])) ?? (await pick(await recordedRuns(sessions, quote, since)));
    if (found) return found;
    const isPrinted =
      own &&
      deps
        .live(own)
        ?.items.some(
          (item) =>
            item.kind === "tool" &&
            item.toolKind === "execute" &&
            includesQuote(textsOf(item.rawInput), quote),
        );
    throw new Error(
      problem ||
        (isPrinted
          ? "这段话是写在命令里、由命令原样打印的，说明不了结果。引用程序算出来的输出，如测试打印的通过数；临时写的检查，把算出来的值打印出来再引用"
          : `开始之后的命令输出里没有这段话。照抄${sessions.length ? " work_evidence 里看到的输出" : "你运行命令看到的输出"}，或重新运行一次：你自己跑、让会话跑都行`),
    );
  }

  async function file(
    matter: Matter,
    { path, quote }: EvidenceInput,
  ): Promise<Evidence> {
    if (!path) throw new Error("文件证据要写 path");
    if (testFile.test(path))
      throw new Error(
        `${path} 是测试，里面写了什么只说明有这个测试，不说明通过了。改用 command，quote 抄跑测试的那段输出，note 写是哪个测试覆盖的`,
      );
    const isAbsolute = /^([a-z]:[\\/]|[\\/])/i.test(path);
    const roots = isAbsolute
      ? []
      : [...projectsOf(matter), ...((await deps.foldersOf?.(matter)) ?? [])];
    let isFound = false;
    for (const full of isAbsolute
      ? [path]
      : roots.map((root) => `${root}/${path}`)) {
      const content = await deps.readFile(full).catch(() => null);
      isFound ||= content !== null;
      if (content !== null && includesQuote(content, quote))
        return { kind: "file", quote, from: path, path: full, at: now() };
    }
    throw new Error(
      isFound
        ? `文件 ${path} 里没有这段话`
        : `没有找到文件 ${path}，写它的完整路径`,
    );
  }

  /** 用户说过的话在哪；since 之后说的才算。 */
  function userQuote(
    quote: string,
    places: readonly Place[],
    since = 0,
  ): { readonly from: string; readonly at: number } | undefined {
    for (const { label, target, said } of places) {
      const messages = [
        ...userMessagesOf(deps.live(target)?.items ?? [], since),
        ...(said?.(since) ?? []),
      ];
      if (messages.some((message) => isQuoteOf(message, quote)))
        return { from: label, at: now() };
    }
    return undefined;
  }

  async function verify(
    matter: Matter,
    input: EvidenceInput,
    places: readonly Place[],
    own?: SessionTarget,
  ): Promise<Evidence> {
    const { quote } = input;
    if ([...quote.trim()].length < minLength)
      throw new Error("引文太短，至少照抄能说明问题的一小段");
    const since = matter.approved?.at ?? matter.createdAt;
    switch (input.kind) {
      case "command":
        return command(matter, input, since, own);
      case "file":
        return file(matter, input);
      case "user": {
        const found = userQuote(quote, places);
        if (!found) throw new Error("用户没有说过这句话，请照抄原话");
        return { kind: "user", quote, ...found };
      }
      case "reply": {
        const session = sessionsOf(matter).find((item) =>
          (deps.live(item)?.items ?? []).some(
            (entry) =>
              entry.kind === "assistant" && includesQuote(entry.text, quote),
          ),
        );
        return {
          kind: "reply",
          quote,
          from: session?.title ?? "会话的回复",
          at: now(),
        };
      }
    }
  }

  /** 命令验证之后，同一个项目又改过哪些文件；没改过时为空。 */
  async function editedSince(
    matter: Matter,
    { at, project }: Evidence,
  ): Promise<string[]> {
    if (!deps.records) return [];
    const sessions = sessionsOf(matter).filter(
      ({ workspacePath }) => !project || sameProject(workspacePath, project),
    );
    const pages = await Promise.all(
      sessions.map((session) =>
        deps
          .records!.toolCalls({
            scope: scopeOf(session),
            from: new Date(at + 1).toISOString(),
            onlyActions: true,
            limit: 100,
            maxOutput: 0,
          })
          .catch(() => ({ calls: [] })),
      ),
    );
    return [
      ...new Set(
        pages.flatMap(({ calls }) =>
          calls
            .filter(
              ({ kind, status }) => kind !== "execute" && status !== "failed",
            )
            .flatMap(({ files }) => files),
        ),
      ),
    ];
  }

  /** 这份证据现在还算不算数；不算时说明原因。 */
  async function staleReason(
    matter: Matter,
    evidence: Evidence,
  ): Promise<string> {
    if (evidence.kind === "file")
      return file(matter, {
        kind: "file",
        quote: evidence.quote,
        path: evidence.path ?? evidence.from,
      }).then(
        () => "",
        (cause: unknown) =>
          cause instanceof Error ? cause.message : String(cause),
      );
    if (evidence.kind !== "command") return "";
    const edited = await editedSince(matter, evidence);
    return edited.length
      ? `那次验证之后又改过 ${edited.slice(0, 5).join("、")}，不能算数。重新运行一次（你自己跑、让会话跑都行），引新的输出`
      : "";
  }

  return { verify, userQuote, staleReason };
}

export type EvidenceChecker = ReturnType<typeof createEvidence>;

/** 各 Agent 放退出码的位置不同。 */
export function exitCodeOf(output: unknown): number | undefined {
  // 有的 Agent 把退出码写在输出的最后一行，如 [exit_code: 1]。
  if (typeof output === "string") {
    const written = /(?:^|\n)\s*\[?exit[_ ]code:? *(-?\d+)\]?\s*$/i.exec(
      output,
    )?.[1];
    return written === undefined ? undefined : Number(written);
  }
  if (typeof output !== "object" || output === null) return undefined;
  const record = output as Readonly<Record<string, unknown>>;
  const metadata = record.metadata as Readonly<Record<string, unknown>> | null;
  for (const value of [
    record.exitCode,
    record.exit_code,
    typeof metadata === "object" ? metadata?.exit : undefined,
  ])
    if (typeof value === "number") return value;
  return undefined;
}
