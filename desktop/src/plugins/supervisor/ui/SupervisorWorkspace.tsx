/**
 * Supervisor 工作区：对话、汇报箱、工作、设置和新建各占一整页。
 * 标题写在应用顶栏上，右侧边栏和终端用应用共用的那一套（place.ts）。
 */
import { useLayoutEffect } from "react";
import { useStore } from "zustand";
import { MarkdownPageFiles } from "../../../shared/ui/markdown/systemBrowser.ts";
import { BotWorks } from "./bots/BotWorks.tsx";
import { CreateView } from "./create/CreateView.tsx";
import { InboxView } from "./inbox/InboxView.tsx";
import { RecordsView } from "./RecordsView.tsx";
import { SettingsView } from "./SettingsView.tsx";
import { useSupervisor } from "./supervisorHooks.ts";
import { ThreadView } from "./ThreadView.tsx";
import type { SupervisorPage } from "./view.ts";

export function SupervisorWorkspace() {
  const { view, chat, place, fileActions } = useSupervisor();
  const page = useStore(view, (state) => state.page);
  const threadId = useStore(view, (state) => state.threadId);
  // 在这个页面上，应用的当前会话和右侧边栏是 Supervisor 的；离开时还给原来的项目。
  useLayoutEffect(() => {
    const giveBack = chat.enter();
    const leave = place.enter();
    return () => {
      leave();
      giveBack();
    };
  }, [chat, place]);
  return (
    <MarkdownPageFiles value={fileActions}>
      {page === "chat" ? <ThreadView key={threadId} /> : <Page page={page} />}
    </MarkdownPageFiles>
  );
}

function Page({ page }: { readonly page: Exclude<SupervisorPage, "chat"> }) {
  switch (page) {
    case "records":
      return <RecordsView />;
    case "settings":
      return <SettingsView />;
    case "create":
      return <CreateView />;
    case "works":
      return <BotWorks />;
    case "inbox":
      return <InboxView />;
  }
}
