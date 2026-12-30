/** 以前的跟进项转成事项。旧数据原样留着；转换失败时不写入，下次再试。 */
import type { DocStore } from "../storage/docs.ts";
import type {
  Matter,
  MatterTrace,
  SessionRef,
  Waiting,
  Work,
} from "./model.ts";
import { statusOf } from "./model.ts";

/** 旧数据没写结果时，验收的事项记的是这一句。 */
export const noResultNote = "会话停下了，看看结果怎么样";

/** 旧数据的配置键。 */
export const legacyKey = "aaw-desktop/supervisor.v1";
const metaKind = "meta";
const metaId = "legacy";

type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const number = (value: unknown, otherwise: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : otherwise;
const list = (value: unknown): readonly Fields[] =>
  Array.isArray(value) ? value.filter(isFields) : [];

const criteriaOf = (value: string) =>
  value
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*·•]|\d+[.、)])\s*/, "").trim())
    .filter(Boolean);

const refOf = (value: unknown, title: string): SessionRef | undefined => {
  if (!isFields(value)) return undefined;
  const workspacePath = text(value.workspacePath);
  const agentId = text(value.agentId);
  const sessionId = text(value.sessionId);
  return workspacePath && agentId && sessionId
    ? { workspacePath, agentId, sessionId, title: text(value.title) || title }
    : undefined;
};

export function convertFollowUp(item: Fields, now: number): Matter {
  const id = text(item.id);
  const title = text(item.title);
  if (!id || !title) throw new Error("旧记录缺少名称");
  const createdAt = number(item.createdAt, now);
  const trace = list(item.trace).map((entry): MatterTrace => ({
    at: number(entry.at, createdAt),
    by:
      entry.kind === "user" ||
      entry.kind === "supervisor" ||
      entry.kind === "session"
        ? entry.kind
        : "system",
    text: text(entry.text),
  }));
  const updatedAt = trace.at(-1)?.at ?? createdAt;
  const approved = isFields(item.approved) ? item.approved : undefined;
  const isDone = item.status === "done";
  const isStarted = item.status !== "proposed" && approved !== undefined;
  const result = isFields(item.result) ? text(item.result.text) : "";
  const checks = list(item.checks);
  const criteria = criteriaOf(
    text(approved?.criteria) || text(item.criteria),
  ).map((criterion, index) => {
    const check = checks.find((entry) => entry.criterion === criterion);
    return {
      id: `c${index + 1}`,
      text: criterion,
      // 旧的核对没有留下能检验的原文，只作参考，不算有证据。
      state: check
        ? check.isMet === true
          ? ("met" as const)
          : ("unmet" as const)
        : ("open" as const),
      note: text(check?.evidence),
    };
  });
  const project = text(item.project);
  const session = refOf(item.session, title);
  const agentKey = isFields(item.session) ? text(item.session.agentKey) : "";
  const from = refOf(item.arrangement, title);
  const workflow = isFields(item.workflow) ? item.workflow : undefined;
  const run = isFields(item.run) ? item.run : undefined;
  const works: readonly Work[] = project
    ? [
        {
          id: "w1",
          title,
          task: text(approved?.goal) || text(item.goal) || title,
          project,
          how: workflow
            ? "workflow"
            : from
              ? isFields(item.arrangement) && item.arrangement.isFork === true
                ? "fork"
                : "continue"
              : "new",
          ...(from ? { from } : {}),
          ...(workflow
            ? {
                workflow: {
                  id: text(workflow.id),
                  entry: text(workflow.entry),
                  name: text(workflow.name),
                },
              }
            : {}),
          reason: text(item.reason),
          after: [],
          references: [],
          status: isDone
            ? "closed"
            : isStarted && (session || run)
              ? "idle"
              : "planned",
          ...(session && agentKey ? { session: { ...session, agentKey } } : {}),
          ...(run
            ? { run: { project: text(run.project), runId: text(run.runId) } }
            : {}),
          ...(item.isSent === true ? { isSent: true as const } : {}),
          note: text(item.note),
          reply: result,
          seenAt: updatedAt,
          pushes: 0,
        },
      ]
    : [];
  const waiting: Waiting | undefined = isDone
    ? undefined
    : isStarted
      ? {
          kind: item.status === "review" ? "review" : "question",
          text:
            text(item.advice) ||
            (item.status === "review"
              ? result || noResultNote
              : "升级前没有做完，说一声就接着推进"),
          at: updatedAt,
          workId: "w1",
        }
      : works.length && criteria.length
        ? {
            kind: "start",
            text: "看过目标和完成标准，没问题就开始",
            at: updatedAt,
          }
        : undefined;
  return {
    id,
    title,
    goal: text(approved?.goal) || text(item.goal) || title,
    criteria,
    decisions: [],
    sources: [],
    unsure: text(item.unsure) ? [text(item.unsure)] : [],
    works,
    origin: { kind: "legacy", text: text(item.origin) },
    taskId: text(item.taskId) || null,
    ...(isStarted
      ? {
          approved: {
            at: number(approved.at, createdAt),
            basis: "升级前已经确认",
          },
        }
      : {}),
    ...(waiting ? { waiting } : {}),
    ...(isDone
      ? {
          outcome:
            item.outcome === "dropped"
              ? ("dropped" as const)
              : ("completed" as const),
        }
      : {}),
    result,
    changes: [],
    trace,
    next: criteria.length + 2,
    createdAt,
    updatedAt,
  };
}

/** 只转一次。返回转了几条；没有旧数据、已经转过时为 0。 */
export async function migrateLegacy(deps: {
  readonly docs: DocStore;
  readonly read: () => string | null;
  readonly now?: () => number;
}): Promise<number> {
  const now = deps.now?.() ?? Date.now();
  const { docs } = await deps.docs.list({
    kind: metaKind,
    id: metaId,
    limit: 1,
  });
  if (docs.length) return 0;
  const raw = deps.read();
  const value: unknown = raw ? JSON.parse(raw) : { items: [] };
  if (!isFields(value) || !Array.isArray(value.items))
    throw new Error("以前的跟进项读不出来");
  // 有一条转不了就整批不写，免得以后分不清哪些没转。
  const matters = list(value.items).map((item) => convertFollowUp(item, now));
  if (matters.length)
    await deps.docs.put(
      "matter",
      matters.map((matter) => ({
        id: matter.id,
        state: statusOf(matter),
        at: matter.updatedAt,
        data: matter,
      })),
    );
  await deps.docs.put(metaKind, [
    { id: metaId, at: now, data: { count: matters.length } },
  ]);
  return matters.length;
}
