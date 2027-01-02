/** 每一项是用哪个 Agent 和模型做的，记进账本；会话关掉后按最后一次看到的。 */
import type { LiveSessionSnapshot } from "../../project/service.ts";
import type { Work, WorkSession } from "../matters/model.ts";
import { withWork, type MatterStore } from "../matters/store.ts";

export function createEnvironments(deps: {
  readonly matters: Pick<MatterStore, "get" | "note">;
  readonly live: (session: WorkSession) => LiveSessionSnapshot | undefined;
  readonly agentName: (agentId: string) => string;
}) {
  const { matters } = deps;
  const environmentOf = ({ session, environment }: Work) => {
    if (!session) return { key: "workflow", label: "工作流" };
    const model = deps.live(session)?.model;
    const agent = deps.agentName(session.agentId);
    return model
      ? {
          key: `${session.agentId}/${model.id}`,
          label: `${agent} · ${model.name}`,
        }
      : (environment ?? { key: session.agentId, label: agent });
  };
  const hasRun = (work: Work) =>
    work.session !== undefined || work.run !== undefined;
  return {
    note(matterId: string, workId: string) {
      const work = matters.get(matterId)?.works.find(({ id }) => id === workId);
      if (!work || !hasRun(work)) return;
      const environment = environmentOf(work);
      if (work.environment?.key !== environment.key)
        void matters
          .note(matterId, (matter) => withWork(matter, workId, { environment }))
          .catch(() => {});
    },
    /** 这件事用过的都写上。 */
    labelOf: (matterId: string): string | undefined => {
      const labels = matters
        .get(matterId)
        ?.works.filter(hasRun)
        .map((work) => environmentOf(work).label);
      return [...new Set(labels)].join("、") || undefined;
    },
  };
}
