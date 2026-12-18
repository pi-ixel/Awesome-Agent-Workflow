/** Supervisor 工作区：中间是对话，右边是简报、跟进项、定时任务或账本。 */
import { useEffect, useRef, type ReactNode } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import {
  BotIcon,
  PanelRightCloseIcon,
  PlusIcon,
} from "../../../shared/ui/icons.tsx";
import { groupOf, sameProject } from "../followUps/state.ts";
import { useProjects, useSupervisor } from "./supervisorHooks.ts";
import { BriefView } from "./BriefView.tsx";
import { FollowUpCard, GroupTitle, byUrgency } from "./FollowUpCard.tsx";
import { FollowUpDetail } from "./FollowUpDetail.tsx";
import { LedgerView, PendingPermissions } from "./LedgerView.tsx";
import { OversightControl } from "./OversightControl.tsx";
import { SchedulesView } from "./SchedulesView.tsx";
import { SupervisorChat } from "./SupervisorChat.tsx";

const groupLabel = {
  need: "需要你",
  active: "进行中",
  done: "已结束",
} as const;

export function SupervisorWorkspace() {
  const { store, chat } = useSupervisor();
  const { items, page, detail, isPanelOpen } = useStore(store);
  const { home } = useStore(chat.state);
  // 在这个页面上，应用的当前会话是 Supervisor 的；离开时还给原来的项目会话。
  useEffect(() => (home ? chat.enter() : undefined), [chat, home]);
  const opened = items.find((item) => item.id === detail);
  const close = (
    <IconButton
      iconSize="compact"
      aria-label="收起"
      data-hint="收起"
      onClick={() => store.setState({ isPanelOpen: false })}
    >
      <PanelRightCloseIcon className="ui-icon-14" />
    </IconButton>
  );
  const actions = (
    <>
      <OversightControl />
      {close}
    </>
  );
  return (
    <div className="flex h-full min-h-0 w-full">
      <SupervisorChat />
      {isPanelOpen && (
        <SidePanel>
          {page === "ledger" ? (
            <LedgerView actions={close} />
          ) : page === "schedules" ? (
            <SchedulesView actions={close} />
          ) : page === "brief" ? (
            <BriefView actions={actions} notices={<Notices />} />
          ) : (
            <FollowUpList actions={actions} />
          )}
        </SidePanel>
      )}
      {(opened || detail === "new") && (
        <FollowUpDetail key={opened?.id ?? "new"} item={opened} />
      )}
    </div>
  );
}

export const panelWidthBounds = { default: 460, min: 360, max: 720 } as const;

/** 右侧可调宽的面板。 */
function SidePanel({ children }: { readonly children: ReactNode }) {
  const { store } = useSupervisor();
  const panelWidth = useStore(store, (state) => state.panelWidth);
  const paneRef = useRef<HTMLElement>(null);
  const width = panelWidth ?? panelWidthBounds.default;
  return (
    <>
      <ColumnResizer
        label="调整面板宽度"
        hint="拖动调整宽度，双击恢复默认"
        placement="seam"
        defaultWidthPx={panelWidthBounds.default}
        minPx={panelWidthBounds.min}
        maxPx={panelWidthBounds.max}
        growDirection="start"
        paneRef={paneRef}
        readWidth={() =>
          paneRef.current?.getBoundingClientRect().width ?? width
        }
        onPreviewWidth={(next) => {
          if (paneRef.current) paneRef.current.style.width = `${next}px`;
        }}
        onCommitWidth={(next) =>
          store.setState({ panelWidth: Math.round(next) })
        }
        onReset={() => store.setState({ panelWidth: undefined })}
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

/** 等人决定的许可，和读写跟进项出的错。 */
function Notices() {
  const { store } = useSupervisor();
  const { detail, error, loadError } = useStore(store);
  return (
    <>
      <PendingPermissions />
      {loadError ? (
        <Callout
          tone="danger"
          title="跟进项记录无法读取"
          className="mx-6 mb-3"
          details={loadError}
        >
          原记录没有改动，当前只能查看。
        </Callout>
      ) : (
        // 详情开着时原因显示在详情里。
        error &&
        !detail && (
          <Callout
            tone="danger"
            title={error}
            className="mx-6 mb-3"
            onDismiss={() => store.setState({ error: "" })}
          />
        )
      )}
    </>
  );
}

/** 全部跟进项，或一个项目的：按要不要人处理分组。 */
function FollowUpList({ actions }: { readonly actions: ReactNode }) {
  const { store } = useSupervisor();
  const projects = useProjects();
  const { items, filter, loadError } = useStore(store);
  const visible = items.filter(
    (item) => filter.kind === "all" || sameProject(item.project, filter.path),
  );
  const groups = (["need", "active", "done"] as const)
    .map((kind) => ({
      kind,
      list: visible.filter((item) => groupOf(item) === kind).sort(byUrgency),
    }))
    .filter((group) => group.list.length);
  return (
    <section
      aria-label="跟进项"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <PageHeader
        className="shrink-0 px-6 pt-5 pb-4"
        title={filter.kind === "all" ? "跟进项" : projects.name(filter.path)}
        count={
          visible.filter((item) => item.status !== "done").length || undefined
        }
        actions={actions}
      />
      <Notices />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        {!groups.length && !loadError && (
          <EmptyState
            icon={<BotIcon />}
            title="没有跟进项"
            description="在对话里说一件要做的事，或自己新建"
            className="pt-20"
            action={
              <ActionButton
                tone="secondary"
                size="compact"
                type="button"
                leadingIcon={<PlusIcon className="ui-icon-14" />}
                onClick={() => store.setState({ detail: "new" })}
              >
                新建
              </ActionButton>
            }
          />
        )}
        {groups.map(({ kind, list }) =>
          kind === "done" ? (
            <Disclosure
              key={kind}
              className="mt-5"
              summary={
                <GroupTitle label={groupLabel[kind]} count={list.length} />
              }
            >
              <ul className="-ml-[18px] flex flex-col gap-2 pt-1">
                {list.map((item) => (
                  <FollowUpCard key={item.id} item={item} />
                ))}
              </ul>
            </Disclosure>
          ) : (
            <section
              key={kind}
              aria-label={groupLabel[kind]}
              className="mt-5 first:mt-0"
            >
              <div className="mb-2">
                <GroupTitle label={groupLabel[kind]} count={list.length} />
              </div>
              <ul className="flex flex-col gap-2">
                {list.map((item) => (
                  <FollowUpCard key={item.id} item={item} />
                ))}
              </ul>
            </section>
          ),
        )}
      </div>
    </section>
  );
}
