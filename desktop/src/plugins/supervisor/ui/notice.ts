/** 提示点什么时候亮：有要处理的、有没看过的回复。点开看过就灭，有新情况再亮。 */
import { isOpen, type Matter } from "../matters/model.ts";
import { mainThread, type ThreadsState } from "../threads/threads.ts";

/** 对话里有用户没看过的回复。 */
export const isUnread = ({ threads }: ThreadsState, threadId: string) =>
  threads[threadId]?.isUnread === true;

export const hasNotice = (state: ThreadsState, matter: Matter) =>
  isOpen(matter) &&
  (matter.isUnseen === true ||
    state.asking.includes(matter.id) ||
    isUnread(state, matter.id));

/** 侧栏里能看到几处提示，图标上就是几。 */
export const countNotices = (state: ThreadsState, matters: readonly Matter[]) =>
  matters.filter((matter) => hasNotice(state, matter)).length +
  (state.asking.includes(mainThread) || isUnread(state, mainThread) ? 1 : 0);
