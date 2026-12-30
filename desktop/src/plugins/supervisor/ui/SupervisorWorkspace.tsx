/** Supervisor 工作区：中间是对话，要看时右边展开进展或一份结果；汇报箱、设置、新建各占一整页。 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { MarkdownPageFiles } from "../../../shared/ui/markdown/systemBrowser.ts";
import { isLeadThread } from "../threads/threads.ts";
import { BotWorks } from "./bots/BotWorks.tsx";
import { CreateView } from "./create/CreateView.tsx";
import { FilePanel } from "./FilePanel.tsx";
import { InboxView } from "./inbox/InboxView.tsx";
import { ProgressPanel } from "./ProgressPanel.tsx";
import { RecordsView } from "./RecordsView.tsx";
import { RunPanel } from "./RunPanel.tsx";
import { SettingsView } from "./SettingsView.tsx";
import { SidePanel } from "./SidePanel.tsx";
import { useSchedules, useSupervisor } from "./supervisorHooks.ts";
import { ThreadView } from "./ThreadView.tsx";

export function SupervisorWorkspace() {
  const { view, matters, chat, scheduledTasks, fileActions } = useSupervisor();
  const page = useStore(view, (state) => state.page);
  const openedFile = useStore(view, (state) => state.openedFile);
  const threadId = useStore(view, (state) => state.threadId);
  const isPanelOpen = useStore(view, (state) => state.isPanelOpen);
  const matter = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === threadId),
  );
  const openedRun = useStore(scheduledTasks.store, (state) => state.openedRun);
  const { tasks, runs } = useSchedules();
  const run =
    page !== "chat" || isLeadThread(threadId)
      ? runs.find(({ id }) => id === openedRun)
      : undefined;
  // 在这个页面上，应用的当前会话是 Supervisor 的；离开时还给原来的项目会话。
  useEffect(() => chat.enter(), [chat]);
  if (page === "records") return <RecordsView />;
  if (page === "settings") return <SettingsView />;
  if (page === "create") return <CreateView />;
  const isChat = page === "chat";
  const panel = openedFile ? (
    <FilePanel path={openedFile} />
  ) : run ? (
    <RunPanel
      run={run}
      name={tasks.find(({ id }) => id === run.taskId)?.name ?? "结果"}
    />
  ) : (
    isChat && matter && isPanelOpen && <ProgressPanel matter={matter} />
  );
  return (
    <MarkdownPageFiles value={fileActions}>
      <div className="flex h-full min-h-0 w-full">
        {isChat ? (
          <ThreadView key={threadId} />
        ) : page === "works" ? (
          <BotWorks />
        ) : (
          <InboxView />
        )}
        {panel && <SidePanel widthKey="panelWidth">{panel}</SidePanel>}
      </div>
    </MarkdownPageFiles>
  );
}
