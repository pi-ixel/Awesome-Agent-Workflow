/** 项目里的会话属于哪件事：标题旁能点过去，右键能把会话交过来。 */
import { BotIcon } from "../../../shared/ui/icons.tsx";
import type {
  SessionOwnerSource,
  SessionTarget,
} from "../../project/service.ts";
import {
  isOpen,
  sameSession,
  statusText,
  type Matter,
} from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";

/** 没结束的优先。 */
export function matterOfSession(
  matters: readonly Matter[],
  {
    workspacePath,
    sessionId,
  }: Pick<SessionTarget, "workspacePath" | "sessionId">,
): Matter | undefined {
  if (!sessionId) return undefined;
  const target = { workspacePath, sessionId };
  const found = matters.filter((matter) =>
    matter.works.some(
      (work) => work.session && sameSession(work.session, target),
    ),
  );
  return found.find(isOpen) ?? found[0];
}

export const createOwnerSource = (
  { store }: Pick<MatterStore, "store">,
  openMatter: (id: string) => void,
): SessionOwnerSource => ({
  find: (session) => {
    const matter = matterOfSession(store.getState().items, session);
    return (
      matter && {
        title: matter.title,
        hint: `事项「${matter.title}」：${statusText(matter)}`,
        Icon: BotIcon,
        open: () => openMatter(matter.id),
      }
    );
  },
  subscribe: (listener) =>
    store.subscribe((next, previous) => {
      if (next.items !== previous.items) listener();
    }),
});
