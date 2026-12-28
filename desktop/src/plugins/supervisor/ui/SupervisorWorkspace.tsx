/** Supervisor 工作区：中间是对话，要看时右边展开进展或一份结果；设置和运行记录各占一整页。 */
import { useEffect, useRef, type ReactNode } from "react";
import { useStore } from "zustand";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { mainThread } from "../threads/threads.ts";
import { InboxView } from "./InboxView.tsx";
import { ProgressPanel } from "./ProgressPanel.tsx";
import { RecordsView } from "./RecordsView.tsx";
import { RunPanel } from "./RunPanel.tsx";
import { SettingsView } from "./SettingsView.tsx";
import { useSchedules, useSupervisor } from "./supervisorHooks.ts";
import { ThreadView } from "./ThreadView.tsx";

export function SupervisorWorkspace() {
  const { view, matters, chat, scheduledTasks } = useSupervisor();
  const page = useStore(view, (state) => state.page);
  const threadId = useStore(view, (state) => state.threadId);
  const isPanelOpen = useStore(view, (state) => state.isPanelOpen);
  const matter = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === threadId),
  );
  const openedRun = useStore(scheduledTasks.store, (state) => state.openedRun);
  const { tasks, runs } = useSchedules();
  const run =
    page === "inbox" || threadId === mainThread
      ? runs.find(({ id }) => id === openedRun)
      : undefined;
  // 在这个页面上，应用的当前会话是 Supervisor 的；离开时还给原来的项目会话。
  useEffect(() => chat.enter(), [chat]);
  if (page === "records") return <RecordsView />;
  if (page === "settings") return <SettingsView />;
  if (page === "inbox")
    return (
      <div className="flex h-full min-h-0 w-full">
        <InboxView />
        {run && (
          <SidePanel>
            <RunPanel
              run={run}
              name={tasks.find(({ id }) => id === run.taskId)?.name ?? "结果"}
            />
          </SidePanel>
        )}
      </div>
    );
  return (
    <div className="flex h-full min-h-0 w-full">
      <ThreadView key={threadId} />
      {run && (
        <SidePanel>
          <RunPanel
            run={run}
            name={tasks.find(({ id }) => id === run.taskId)?.name ?? "结果"}
          />
        </SidePanel>
      )}
      {matter && isPanelOpen && (
        <SidePanel>
          <ProgressPanel matter={matter} />
        </SidePanel>
      )}
    </div>
  );
}

const widthBounds = { default: 360, min: 320, max: 720 } as const;

/** 右侧可调宽的面板。 */
function SidePanel({ children }: { readonly children: ReactNode }) {
  const { view } = useSupervisor();
  const panelWidth = useStore(view, (state) => state.panelWidth);
  const paneRef = useRef<HTMLElement>(null);
  const width = panelWidth ?? widthBounds.default;
  return (
    <>
      <ColumnResizer
        label="调整面板宽度"
        hint="拖动调整宽度，双击恢复默认"
        placement="seam"
        defaultWidthPx={widthBounds.default}
        minPx={widthBounds.min}
        maxPx={widthBounds.max}
        growDirection="start"
        paneRef={paneRef}
        readWidth={() =>
          paneRef.current?.getBoundingClientRect().width ?? width
        }
        onPreviewWidth={(next) => {
          if (paneRef.current) paneRef.current.style.width = `${next}px`;
        }}
        onCommitWidth={(next) =>
          view.setState({ panelWidth: Math.round(next) })
        }
        onReset={() => view.setState({ panelWidth: undefined })}
      />
      <aside
        ref={paneRef}
        style={{ width }}
        className="flex h-full min-h-0 shrink-0 overflow-hidden"
      >
        {children}
      </aside>
    </>
  );
}
