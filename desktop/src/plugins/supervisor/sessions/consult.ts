/**
 * 咨询：向旧会话问一件它知道的事，不让它干活。
 *
 * - 先问它的临时只读副本；问不成（Agent 不支持、会话正忙、超时、副本想动手）
 *   就从本机记录里找相关的几段，并标明来源；
 * - Supervisor 为同一件事最多问 3 次，人自己问不限；
 * - 只在内存里保留，应用退出后不重新提问。
 */
import { createStore } from "zustand/vanilla";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { SessionSnapshotTurnDigest } from "../../host/types.ts";
import type {
  ProjectService,
  SessionCopyQuestion,
} from "../../project/service.ts";
import type { ArrangedSession, Reference } from "../followUps/state.ts";

export interface Consultation extends Omit<Reference, "source"> {
  readonly by: "user" | "supervisor";
  /** 为哪条跟进项问的；还没整理成跟进项时为空。 */
  readonly followUpId: string | null;
  readonly status: "asking" | "answered" | "failed";
  readonly source: Reference["source"];
  /** 改为查阅记录，或没找到答案的原因。 */
  readonly note: string;
}

export interface ConsultantDeps {
  readonly project: Pick<ProjectService, "sessions">;
  /** 读本机记录；没有记录时返回空。 */
  readonly readTurns: (
    session: ArrangedSession,
  ) => Promise<readonly SessionSnapshotTurnDigest[]>;
  readonly onCopied?: SessionCopyQuestion["onCopied"];
  readonly onDeleted?: SessionCopyQuestion["onDeleted"];
  /** 有了回答，或确定没有。 */
  readonly onSettled?: (consultation: Consultation) => void;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

const askLimit = 3;
/** 还没整理成跟进项时，这段时间内的提问算同一件事。 */
const sameMatterMs = 10 * 60_000;
const answerLimit = 1500;
const excerptLimit = 400;
const keptLimit = 50;

const clip = (value: string, limit: number) => {
  const chars = [...value.trim()];
  return chars.length > limit
    ? `${chars.slice(0, limit).join("")}…`
    : chars.join("");
};

const questionText = (question: string) =>
  [
    "这是从你的会话复制出来的临时副本，只用来回答一个问题，答完就关闭，原会话不受影响。",
    "凭你已经知道的内容回答；需要核对时只能读文件，不要修改文件、运行命令或使用其他工具。",
    "直接说结论，几句话讲清，用纯文字，不加 Markdown 标记。分清哪些是当时确定的、哪些是你的推测；不知道就说不知道。",
    "",
    `问题：${question}`,
  ].join("\n");

/** 问题里用来比对的片段：英文按词，中文按相邻两个字。 */
function termsOf(question: string): ReadonlySet<string> {
  const lower = question.toLowerCase();
  const terms = new Set(lower.match(/[a-z0-9_][a-z0-9_.-]+/g) ?? []);
  for (const run of lower.match(/[一-鿿]{2,}/g) ?? [])
    for (let index = 0; index < run.length - 1; index++)
      terms.add(run.slice(index, index + 2));
  for (const word of commonTerms) terms.delete(word);
  return terms;
}
const commonTerms =
  "为什么 什么 怎么 么样 当时 这个 那个 哪个 哪些 是不 不是 有没 没有 还是 时候 上次 之前 现在 我们 你们 可以 如何 是否".split(
    " ",
  );

/** 从记录里挑和问题最相关的两段；都不沾边时为空。 */
export function answerFromRecord(
  question: string,
  turns: readonly SessionSnapshotTurnDigest[],
): string {
  const terms = [...termsOf(question)];
  const best = turns
    .map((turn) => {
      const text = `${turn.user}\n${turn.assistant}`.toLowerCase();
      return {
        turn,
        score: terms.filter((term) => text.includes(term)).length,
      };
    })
    // 只沾上一个常见的两字片段不算相关。
    .filter(({ score }) => score >= Math.min(2, terms.length) && score > 0)
    .sort((a, b) => b.score - a.score || b.turn.turn - a.turn.turn)
    .slice(0, 2)
    .sort((a, b) => a.turn.turn - b.turn.turn);
  return best
    .map(
      ({ turn }) =>
        `第 ${turn.turn} 轮：${clip(turn.user, 120)}\n${clip(turn.assistant, excerptLimit)}`,
    )
    .join("\n\n");
}

export function createConsultant(deps: ConsultantDeps) {
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? 180_000;
  const store = createStore<{ readonly items: readonly Consultation[] }>(
    () => ({ items: [] }),
  );
  const running = new Map<string, Promise<void>>();
  const shutdown = new AbortController();
  let sequence = 0;

  const get = (id: string) =>
    store.getState().items.find((item) => item.id === id);
  const patch = (id: string, change: Partial<Consultation>) =>
    store.setState(({ items }) => ({
      items: items.map((item) =>
        item.id === id ? { ...item, ...change } : item,
      ),
    }));

  /** Supervisor 为这件事问过的。 */
  const askedFor = (followUpId: string | null) =>
    store
      .getState()
      .items.filter(
        (item) =>
          item.by === "supervisor" &&
          item.followUpId === followUpId &&
          (followUpId !== null || now() - item.at < sameMatterMs),
      );

  async function askCopy(
    { workspacePath, agentId, sessionId }: ArrangedSession,
    question: string,
  ): Promise<string> {
    const { sessions } = deps.project;
    if (!sessions.askSessionCopy) throw new Error("当前会话无法分支");
    const controller = new AbortController();
    const stop = () => controller.abort();
    shutdown.signal.addEventListener("abort", stop, { once: true });
    let isLate = false;
    const timer = setTimeout(() => {
      isLate = true;
      stop();
    }, timeoutMs);
    try {
      return await sessions.askSessionCopy({
        workspacePath,
        agentId,
        sessionId,
        text: questionText(question),
        signal: controller.signal,
        onCopied: deps.onCopied,
        onDeleted: deps.onDeleted,
      });
    } catch (cause) {
      throw isLate ? new Error("等了 3 分钟没有答完", { cause }) : cause;
    } finally {
      clearTimeout(timer);
      shutdown.signal.removeEventListener("abort", stop);
    }
  }

  async function run(item: Consultation): Promise<void> {
    const settled = await askCopy(item.session, item.question).then(
      (answer): Partial<Consultation> => ({
        status: "answered",
        source: "copy",
        answer: clip(answer, answerLimit),
      }),
      async (cause: unknown): Promise<Partial<Consultation>> => {
        const note = describeUnknownError(cause);
        const turns = shutdown.signal.aborted
          ? []
          : await deps.readTurns(item.session).catch(() => []);
        const answer = answerFromRecord(item.question, turns);
        return answer
          ? { status: "answered", source: "record", answer, note }
          : { status: "failed", source: "record", note };
      },
    );
    if (shutdown.signal.aborted) return;
    patch(item.id, settled);
    const latest = get(item.id);
    if (latest) deps.onSettled?.(latest);
  }

  function ask(input: {
    readonly session: ArrangedSession;
    readonly question: string;
    readonly by: "user" | "supervisor";
    readonly followUpId?: string | null;
  }): string {
    const question = input.question.trim();
    if (!question) throw new Error("请写明要问什么");
    const followUpId = input.followUpId ?? null;
    if (input.by === "supervisor" && askedFor(followUpId).length >= askLimit)
      throw new Error(
        `同一件事最多问 ${askLimit} 次，已经问满了。用现有的信息继续，或自己用 board_session_read 查阅记录`,
      );
    const { workspacePath, agentId, sessionId, title } = input.session;
    const item: Consultation = {
      id: `ask-${now().toString(36)}-${(++sequence).toString(36)}`,
      session: { workspacePath, agentId, sessionId, title },
      question,
      by: input.by,
      followUpId,
      status: "asking",
      source: "copy",
      answer: "",
      note: "",
      at: now(),
    };
    store.setState(({ items }) => ({
      items: [item, ...items].slice(0, keptLimit),
    }));
    const task = run(item).finally(() => running.delete(item.id));
    running.set(item.id, task);
    return item.id;
  }

  /** 等它有结果，最多等 ms。 */
  async function wait(
    id: string,
    ms: number,
  ): Promise<Consultation | undefined> {
    const task = running.get(id);
    if (task) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        task,
        new Promise((resolve) => (timer = setTimeout(resolve, ms))),
      ]);
      clearTimeout(timer);
    }
    return get(id);
  }

  /** 整理成跟进项之后，之前为它问的都算在它名下；返回已有结果的。 */
  function assign(followUpId: string): readonly Consultation[] {
    const ids = new Set(askedFor(null).map(({ id }) => id));
    for (const id of ids) patch(id, { followUpId });
    return store
      .getState()
      .items.filter((item) => ids.has(item.id) && item.status !== "asking")
      .reverse();
  }

  return {
    store,
    ask,
    get,
    wait,
    assign,
    dispose: () => shutdown.abort(),
  };
}

export type Consultant = ReturnType<typeof createConsultant>;

export const toReference = ({
  id,
  session,
  question,
  answer,
  source,
  at,
}: Consultation): Reference => ({ id, session, question, answer, source, at });
