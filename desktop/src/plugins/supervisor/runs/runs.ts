/**
 * 运行记录：Supervisor 每次工作的经过，由程序写，只追加。
 *
 * 为什么开始 → 用的哪一版准则 → 看了什么、做了什么 → 最后说了什么。没有给 Supervisor 修改的工具。
 */
import type { DocStore } from "../storage/docs.ts";
import type { EndedTurn, ThreadTurn, TurnTrigger } from "../threads/threads.ts";

export interface RunStep {
  readonly at: number;
  readonly name: string;
  /** 给人看的说法，如「查找会话」。 */
  readonly title: string;
  readonly input: string;
  readonly output: string;
  readonly isFailed?: true;
  /** Agent 自带的工具，不是应用给的。 */
  readonly isSeen?: true;
}

export interface RunRecord {
  readonly id: string;
  readonly threadId: string;
  readonly matterId: string | null;
  readonly matterTitle: string;
  /** 哪个 Bot 的；没写是 Supervisor。名字留着，它被删掉后还看得懂。 */
  readonly bot?: { readonly id: string; readonly name: string };
  readonly trigger: TurnTrigger;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly outcome: EndedTurn["outcome"];
  readonly error: string;
  /** 用的哪一版预制内容和准则。 */
  readonly version: string;
  readonly agent: string;
  readonly sessionId: string;
  readonly steps: readonly RunStep[];
  readonly reply: string;
}

const kind = "run";
const stepLimit = 200;
const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;

/** 像密钥的内容不写进导出。 */
export const redact = (text: string) =>
  text
    .replace(
      /\b(?:sk|pk|ghp|gho|ghs|glpat|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{12,}/g,
      "［已遮盖］",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g,
      "［已遮盖］",
    )
    .replace(
      /((?:api[-_ ]?key|secret|token|password|passwd|密码|口令)["']?\s*[:=：]\s*["']?)[^\s"',;，；]{6,}/gi,
      "$1［已遮盖］",
    );

const clock = (at: number) =>
  new Date(at).toLocaleString("zh-CN", { hour12: false });
const outcomeText = {
  completed: "完成",
  cancelled: "被停下",
  failed: "没做完",
} as const;

export function createRuns(deps: {
  readonly docs: DocStore;
  readonly matterOf: (
    threadId: string,
  ) => { readonly id: string; readonly title: string } | undefined;
  readonly version: (threadId: string) => string;
  readonly botOf?: (threadId: string) => RunRecord["bot"];
  readonly agentOf: (sessionId: string) => string;
  readonly onSaved?: () => void;
}) {
  const steps = new Map<string, RunStep[]>();

  return {
    started: (turn: ThreadTurn) => {
      steps.set(turn.target.sessionId, []);
    },
    step(sessionId: string, step: RunStep) {
      const list = steps.get(sessionId);
      if (!list || list.length >= stepLimit) return;
      list.push({
        ...step,
        input: clip(step.input, 1500),
        output: clip(step.output, 3000),
      });
    },
    async ended(turn: EndedTurn): Promise<void> {
      const { sessionId } = turn.target;
      const matter = deps.matterOf(turn.threadId);
      const bot = deps.botOf?.(turn.threadId);
      const record: RunRecord = {
        id: `r-${turn.startedAt.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        threadId: turn.threadId,
        matterId: matter?.id ?? null,
        matterTitle: matter?.title ?? "",
        ...(bot ? { bot } : {}),
        trigger: { ...turn.trigger, text: clip(turn.trigger.text, 1000) },
        startedAt: turn.startedAt,
        endedAt: turn.endedAt,
        outcome: turn.outcome,
        error: turn.error,
        version: deps.version(turn.threadId),
        agent: deps.agentOf(sessionId),
        sessionId,
        steps: steps.get(sessionId) ?? [],
        reply: clip(turn.reply, 6000),
      };
      steps.delete(sessionId);
      await deps.docs.put(kind, [
        {
          id: record.id,
          owner: record.threadId,
          state: record.trigger.kind,
          at: record.startedAt,
          data: record,
        },
      ]);
      deps.onSaved?.();
    },
    async list(query: {
      readonly threadId?: string;
      readonly from?: number;
      readonly to?: number;
      readonly limit?: number;
    }): Promise<{
      readonly runs: readonly RunRecord[];
      readonly total: number;
    }> {
      const { docs, total } = await deps.docs.list({
        kind,
        ...(query.threadId ? { owner: query.threadId } : {}),
        ...(query.from === undefined ? {} : { from: query.from }),
        ...(query.to === undefined ? {} : { to: query.to }),
        limit: query.limit ?? 50,
      });
      return { runs: docs.map(({ data }) => data as RunRecord), total };
    },
    prune: (keepDays: number, now = Date.now()) =>
      keepDays > 0
        ? deps.docs.delete({ kind, to: now - keepDays * 86_400_000 })
        : Promise.resolve(),
  };
}

export type Runs = ReturnType<typeof createRuns>;

/** 导出：前面给人看，后面是原始数据。默认不带会话原文，疑似密钥都遮盖。 */
export function exportRuns(
  runs: readonly RunRecord[],
  options: {
    readonly title: string;
    /** 工具读到的内容里有会话原文，勾选了才带上。 */
    readonly hasSessionText: boolean;
  },
): string {
  const kept = [...runs]
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((run) => ({
      ...run,
      steps: run.steps.map((step) => ({
        ...step,
        output: options.hasSessionText ? step.output : "",
      })),
    }));
  const readable = kept.map((run) =>
    [
      `## ${clock(run.startedAt)}${run.matterTitle ? ` · ${run.matterTitle}` : ""}`,
      `- 起因：${run.trigger.text || "（没有记下）"}`,
      `- 结果：${outcomeText[run.outcome]}${run.error ? `，${run.error}` : ""}，用时 ${Math.max(1, Math.round((run.endedAt - run.startedAt) / 1000))} 秒`,
      `- 准则版本：${run.version}；Agent：${run.agent}`,
      ...run.steps.map(
        (step) =>
          `- ${step.title}${step.isFailed ? "（没成功）" : ""}：${clip(step.input, 300)}${step.output ? `\n  > ${clip(step.output, 1000).replace(/\n/g, "\n  > ")}` : ""}`,
      ),
      "",
      run.reply,
    ].join("\n"),
  );
  return redact(
    [
      `# ${options.title}`,
      `导出时间：${clock(Date.now())}。共 ${kept.length} 次运行。${options.hasSessionText ? "包含读到的会话内容。" : "不包含会话原文。"}疑似密钥的内容已经遮盖。`,
      ...readable,
      "## 原始数据",
      `\`\`\`json\n${JSON.stringify(kept, null, 2)}\n\`\`\``,
    ].join("\n\n"),
  );
}
