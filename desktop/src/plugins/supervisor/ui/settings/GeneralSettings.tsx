/** 通用：通知、快捷指令、不查看的项目和运行记录，所有 Bot 都按这里的。 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { pathKey } from "../../../../shared/panelPaths.ts";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { Listbox, ToggleSwitch } from "../../../../shared/ui/controls.tsx";
import {
  ActivityIcon,
  ArchiveIcon,
  CheckIcon,
  ChevronRightIcon,
  FolderGlyph,
  HandIcon,
  TerminalIcon,
} from "../../../../shared/ui/icons.tsx";
import type { SupervisorSettings } from "../../settings/settings.ts";
import { ProjectTag } from "../parts.tsx";
import { QuickActionsManager } from "../QuickActionsManager.tsx";
import { useProjects, useRun, useSupervisor } from "../supervisorHooks.ts";
import { Block, RemoveAction, Row, rowActionsClass } from "./blocks.tsx";

const icon = "ui-icon-16";

export function GeneralSettings() {
  const { settings, chat, view } = useSupervisor();
  const run = useRun();
  const state = useStore(settings.store);
  const quickActions = useStore(chat.store, (current) => current.quickActions);
  const change = (patch: Partial<SupervisorSettings>) =>
    void run(settings.change(patch));
  return (
    <>
      <Block title="通知">
        <Row icon={<HandIcon className={icon} />} label="需要你决定时">
          <ToggleSwitch
            label="需要你决定时通知"
            checked={state.notifyNeeds}
            onChange={(notifyNeeds) => change({ notifyNeeds })}
          />
        </Row>
        <Row icon={<CheckIcon className={icon} />} label="完成时">
          <ToggleSwitch
            label="完成时通知"
            checked={state.notifyDone}
            onChange={(notifyDone) => change({ notifyDone })}
          />
        </Row>
      </Block>
      <Block title="其他">
        <Fold icon={<TerminalIcon className={icon} />} label="快捷指令">
          <QuickActionsManager
            actions={quickActions}
            onSave={chat.saveQuickAction}
            onRemove={chat.removeQuickAction}
            onReset={chat.resetQuickActions}
          />
        </Fold>
        <Fold
          icon={<FolderGlyph isExpanded={false} className={icon} />}
          label="不查看的项目"
        >
          <Excluded state={state} change={change} />
        </Fold>
        <Row icon={<ArchiveIcon className={icon} />} label="运行记录保留">
          <Listbox
            label="运行记录保留"
            value={String(state.keepDays)}
            onChange={(days) => change({ keepDays: Number(days) })}
            options={[
              { value: "30", label: "30 天" },
              { value: "90", label: "90 天" },
              { value: "365", label: "一年" },
              { value: "0", label: "一直保留" },
            ]}
          />
        </Row>
        <FoldRow
          icon={<ActivityIcon className={icon} />}
          label="运行记录"
          onClick={() => view.setState({ page: "records", error: "" })}
        />
      </Block>
    </>
  );
}

function FoldRow({
  icon: mark,
  label,
  isOpen,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  /** 不给时是去另一页，不是就地展开。 */
  readonly isOpen?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <div className="border-t border-line">
      <NavigationRow
        layout="compound"
        aria-expanded={isOpen}
        className="min-h-11 w-full items-center gap-3 text-ui-base text-ink"
        onClick={onClick}
      >
        <span className="flex shrink-0 text-ink-mute">{mark}</span>
        <span className="min-w-0 flex-1">{label}</span>
        <ChevronRightIcon
          className={`ui-icon-14 mr-1 shrink-0 text-ink-mute transition-transform ${isOpen ? "rotate-90" : ""}`}
        />
      </NavigationRow>
    </div>
  );
}

function Fold({
  icon: mark,
  label,
  children,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <section aria-label={label}>
      <FoldRow
        icon={mark}
        label={label}
        isOpen={isOpen}
        onClick={() => setOpen(!isOpen)}
      />
      {isOpen && <div className="pb-2 pl-7">{children}</div>}
    </section>
  );
}

/** 它看不到这些项目里的会话，也不会派活过去。 */
function Excluded({
  state: { excluded },
  change,
}: {
  readonly state: SupervisorSettings;
  readonly change: (patch: Partial<SupervisorSettings>) => void;
}) {
  const projects = useProjects();
  const options = projects
    .options()
    .filter(
      ({ value }) => !excluded.some((path) => pathKey(path) === pathKey(value)),
    );
  return (
    <>
      <ul>
        {excluded.map((path) => (
          <li
            key={path}
            className="group flex min-h-10 items-center gap-2 border-b border-line"
          >
            <span className="flex min-w-0 flex-1">
              <ProjectTag path={path} />
            </span>
            <span className={rowActionsClass}>
              <RemoveAction
                label={projects.name(path)}
                onRemove={() =>
                  change({ excluded: excluded.filter((item) => item !== path) })
                }
              />
            </span>
          </li>
        ))}
      </ul>
      {options.length > 0 && (
        <div className="pt-2">
          <Listbox
            label="添加不查看的项目"
            placeholder="添加项目"
            value={null}
            onChange={(path) => change({ excluded: [...excluded, path] })}
            options={options}
          />
        </div>
      )}
    </>
  );
}
