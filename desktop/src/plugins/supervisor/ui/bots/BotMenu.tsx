/** 一个 Bot 的更多操作：侧栏、它的页头和设置里的列表用同一个，删除都从这里走。 */
import { useState } from "react";
import { useStore } from "zustand";
import { ConfirmationDialog } from "../../../../shared/ui/ConfirmationDialog.tsx";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../../shared/ui/ContextMenu.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import {
  EllipsisIcon,
  SettingsIcon,
  TrashIcon,
} from "../../../../shared/ui/icons.tsx";
import { useMenuController } from "../../../../shared/ui/useMenuController.ts";
import { mainBot, type Bot } from "../../bots/model.ts";
import { isOpen, isOwnedBy } from "../../matters/model.ts";
import { iconClass, withName } from "../parts.tsx";
import {
  useGo,
  useMainName,
  useRun,
  useSchedules,
  useSupervisor,
} from "../supervisorHooks.ts";

export function BotMenu({
  bot,
  entries,
  className = "",
}: {
  readonly bot: Bot;
  /** 所在页面自己的几项，排在前面；不给时放「设置」。 */
  readonly entries?: readonly ContextMenuEntry[] | undefined;
  readonly className?: string;
}) {
  const go = useGo();
  const { menu, open, dismiss } = useMenuController();
  const [isRemoving, setRemoving] = useState(false);
  const own: readonly ContextMenuEntry[] = entries ?? [
    {
      id: "settings",
      label: "设置",
      icon: <SettingsIcon className="ui-icon-16" />,
      onSelect: () => go.settings(bot.id),
    },
  ];
  return (
    <span className={`flex shrink-0 ${className}`}>
      <IconButton
        iconSize="compact"
        aria-label={withName("", bot.name, "的更多操作")}
        data-hint="更多"
        aria-expanded={menu !== null && !menu.closing}
        className={iconClass}
        onClick={(event) =>
          open(
            "bot",
            bot.name,
            [
              ...own,
              ...(own.length ? [{ type: "separator" as const }] : []),
              {
                id: "remove",
                label: "删除",
                icon: <TrashIcon className="ui-icon-16" />,
                danger: true,
                onSelect: () => setRemoving(true),
              },
            ],
            { trigger: event.currentTarget },
          )
        }
      >
        <EllipsisIcon className="ui-icon-16" />
      </IconButton>
      {menu && (
        <ContextMenu
          key={menu.instance}
          entries={menu.entries}
          placement={menu.placement}
          label={menu.label}
          closing={menu.closing}
          onDismiss={dismiss}
          {...(menu.trigger ? { trigger: menu.trigger } : {})}
        />
      )}
      {isRemoving && (
        <RemoveDialog bot={bot} onClose={() => setRemoving(false)} />
      )}
    </span>
  );
}

/** 删之前说清手上的工作、定时任务会怎样；没有的不提。 */
function RemoveDialog({
  bot,
  onClose,
}: {
  readonly bot: Bot;
  readonly onClose: () => void;
}) {
  const { view, matters, lifecycle } = useSupervisor();
  const go = useGo();
  const run = useRun();
  const main = useMainName();
  const [isBusy, setBusy] = useState(false);
  const items = useStore(matters.store, (state) => state.items);
  const own = items.filter((matter) => isOwnedBy(matter, bot.id));
  const openCount = own.filter(isOpen).length;
  const timerCount = useSchedules(bot.id).tasks.length;
  const remove = () => {
    setBusy(true);
    const { page, threadId, botId } = view.getState();
    // 正看着它的页面，删完就没有了；在别处删的留在原处。
    const isViewing =
      page === "chat"
        ? threadId === bot.id || own.some(({ id }) => id === threadId)
        : (page === "performance" || page === "settings") && botId === bot.id;
    void run(lifecycle.remove(bot.id)).then((isRemoved) => {
      if (isRemoved && isViewing) go.settings(mainBot, "team");
      onClose();
    });
  };
  return (
    <ConfirmationDialog
      label="删除 Bot"
      role="alertdialog"
      title={`删除「${bot.name}」？`}
      confirmLabel="删除"
      cancelDisabled={isBusy}
      confirmDisabled={isBusy}
      onCancel={onClose}
      onConfirm={remove}
    >
      <ul className="list-disc space-y-1 pl-5">
        {openCount > 0 && (
          <li>{withName(`${openCount} 件未完成的工作交回`, main, "")}</li>
        )}
        {timerCount > 0 && <li>{timerCount} 个定时任务停止</li>}
        <li>设置无法恢复，做过的记录会保留</li>
      </ul>
    </ConfirmationDialog>
  );
}
