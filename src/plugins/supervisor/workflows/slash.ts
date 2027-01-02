/**
 * 输入框「/」菜单里的工作流。
 *
 * 在项目会话里选中工作流，是就在那个会话里跑；Supervisor 和 Bot 的对话不在项目里，
 * 选中后把要求和指定的工作流一起交给它，由它定在哪个项目、照这个工作流安排。
 */
import { createStore } from "zustand/vanilla";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import type { ProjectConversationViewProps } from "../../project/service.ts";
import type { Threads } from "../threads/threads.ts";

type Extension = NonNullable<ProjectConversationViewProps["extension"]>;

const noActivities = createStore(() => ({ workspacePath: null, items: [] }));
const noAction = createStore(() => null);

export function createSlashExtension(
  base: Extension,
  deps: Pick<Threads, "say" | "threadOf">,
): {
  readonly extension: Extension;
  readonly dispose: (this: void) => void;
} {
  const entries = createSnapshotView(base.slashEntries, (items) =>
    items.map((item) =>
      item.submit
        ? {
            ...item,
            placeholder: "说明要做什么，会用这个工作流来安排",
            pendingLabel: "正在交代…",
            submit: async ({
              session,
              text,
            }: Parameters<NonNullable<typeof item.submit>>[0]) => {
              const threadId = deps.threadOf(session.sessionId);
              if (!threadId) throw new Error("对话还没有准备好，请稍后再发");
              await deps.say(threadId, {
                visible: `用工作流「${item.label}」：${text}`,
                folded: `用户在输入框里指定了工作流「${item.label}」。先用 workflow_list 查到它，再按平时的做法记成事项、定下在哪个项目，安排时用这个工作流来做；项目或要求不清楚就先问。`,
                trigger: { kind: "user", text },
              });
            },
          }
        : item,
    ),
  );
  return {
    extension: {
      ...base,
      // 运行情况在事项的进展里看，对话里不另摆一份。
      activities: noActivities,
      quickAction: noAction,
      slashEntries: entries.snapshot,
      SessionBanner: () => null,
    },
    dispose: () => entries.dispose(),
  };
}
