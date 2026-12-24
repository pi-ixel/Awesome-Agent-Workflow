/** Supervisor 工作区：中间是对话，右边是简报或事项；定时任务、记录和设置各占一整页。 */
import { useEffect, useRef, type ReactNode } from "react";
import { useStore } from "zustand";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { mainThread } from "../threads/threads.ts";
import { BriefView } from "./BriefView.tsx";
import { MatterView } from "./MatterView.tsx";
import { RecordsView } from "./RecordsView.tsx";
import { SchedulesView } from "./SchedulesView.tsx";
import { SettingsView } from "./SettingsView.tsx";
import { useSupervisor } from "./supervisorHooks.ts";
import { ThreadView } from "./ThreadView.tsx";

export function SupervisorWorkspace() {
  const { view, matters, chat } = useSupervisor();
  const { page, threadId, isPanelOpen } = useStore(view);
  const matter = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === threadId),
  );
  // 在这个页面上，应用的当前会话是 Supervisor 的；离开时还给原来的项目会话。
  useEffect(() => chat.enter(), [chat]);
  if (page === "schedules") return <SchedulesView />;
  if (page === "records") return <RecordsView />;
  if (page === "settings") return <SettingsView />;
  return (
    <div className="flex h-full min-h-0 w-full">
      <ThreadView key={threadId} />
      {isPanelOpen &&
        (threadId === mainThread ? (
          <SidePanel>
            <BriefView />
          </SidePanel>
        ) : (
          matter && (
            <SidePanel>
              <MatterView matter={matter} />
            </SidePanel>
          )
        ))}
    </div>
  );
}

const widthBounds = { default: 400, min: 320, max: 720 } as const;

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
