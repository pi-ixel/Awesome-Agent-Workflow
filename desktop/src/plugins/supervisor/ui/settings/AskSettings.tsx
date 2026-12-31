/** 权限：列在里面的先问用户，没列的由它自己定；允许过它亲自做的也在这里收回。 */
import type { ComponentType } from "react";
import { useStore } from "zustand";
import type { IconProps } from "../../../../shared/ui/UiIcon.tsx";
import {
  ArrowUpIcon,
  CheckIcon,
  CodeIcon,
  DatabaseIcon,
  HandIcon,
  PencilIcon,
  PlugIcon,
  PuzzleIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "../../../../shared/ui/icons.tsx";
import { botAsks } from "../../bots/library.ts";
import { hasTool, mainBot, type Bot } from "../../bots/model.ts";
import {
  acceptanceAsk,
  asksOf,
  codeAsks,
  commonAsks,
  fixedAsks,
  isFor,
  isUsable,
} from "../../ledger/ledger.ts";
import { ProjectTag, withName } from "../parts.tsx";
import { useMainName, useRun, useSupervisor } from "../supervisorHooks.ts";
import {
  Block,
  RemoveAction,
  rowActionsClass,
  type SectionProps,
} from "./blocks.tsx";
import { Tags } from "./Tags.tsx";

const icons: Readonly<Record<string, ComponentType<IconProps>>> = {
  功能取舍: SparklesIcon,
  结果验收: CheckIcon,
  代码写法: CodeIcon,
  命名: PencilIcon,
  修改接口: PlugIcon,
  修改表结构: DatabaseIcon,
  安装依赖: PuzzleIcon,
  修改配置: SlidersHorizontalIcon,
  升级版本: ArrowUpIcon,
};
export const askIcon = (action: string) => icons[action] ?? HandIcon;
export const fixedAskTag = {
  text: fixedAsks.join("、"),
  hint: "固定事项，始终需要你确认",
} as const;
/** 分派来的默认不逐份请用户看，免得整件事还没好先来问几遍。 */
export const acceptanceHint = (main: string) =>
  `每项结果先由你确认，再交回。未选择时，${withName("", main, "分派的由它核对")}，你直接交代的由你确认`;

/** 不开会话也不跑命令的 Bot 碰不到代码，那几类不列给它。 */
export function askPresets(bot: Bot): readonly string[] {
  if (bot.id === mainBot) return commonAsks;
  const isCoding = hasTool(bot, "works") || hasTool(bot, "commands");
  return [
    ...commonAsks.filter((ask) => isCoding || !codeAsks.includes(ask)),
    ...botAsks,
  ];
}

const dayText = (at: number) => {
  const day = new Date(at);
  return `${day.getMonth() + 1}-${day.getDate()}`;
};

export function AskSettings({ bot, onEdit }: SectionProps) {
  const { ledger } = useSupervisor();
  const run = useRun();
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const main = useMainName();
  const isMain = bot.id === mainBot;
  const botId = isMain ? undefined : bot.id;
  const asks = asksOf(permissions, botId);
  const allowed = permissions.filter(
    (item) => !item.isAsk && isUsable(item) && isFor(item, botId),
  );
  return (
    <>
      <Block title="需要你确认的事项">
        <Tags
          addLabel="添加需要确认的事项"
          fixed={fixedAskTag}
          tags={asks.map(({ action, reason }) => ({
            text: action,
            hint:
              reason ||
              (!isMain && action === acceptanceAsk ? acceptanceHint(main) : ""),
          }))}
          presets={askPresets(bot)}
          iconOf={askIcon}
          onAdd={(after) => void onEdit({ kind: "ask", after })}
          onRename={(before, after) =>
            void onEdit({ kind: "ask", before, after })
          }
          onRemove={(before) => void onEdit({ kind: "ask", before })}
        />
        <p className="mt-2 text-ui-sm leading-relaxed text-ink-mute">
          {isMain
            ? `未列出的事项由 ${bot.name} 自行决定；超出目标且无法判断时，再向你确认。`
            : `未列出的事项由${withName("", bot.name, "自行决定")}；无法判断且影响结果时，先请示 ${main}。`}
        </p>
      </Block>
      {allowed.length > 0 && (
        <Block title="已允许的操作">
          <ul>
            {allowed.map((item) => (
              <li
                key={item.id}
                className="group flex min-h-11 items-center gap-2 border-t border-line text-ui-base text-ink first:border-t-0"
              >
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3">
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {item.action}
                    {item.isOnce ? "（仅限一次）" : ""}
                  </span>
                  {item.project !== null && <ProjectTag path={item.project} />}
                  {item.decidedAt !== undefined && (
                    <span className="text-ui-sm text-ink-mute tabular-nums">
                      {dayText(item.decidedAt)} 允许
                    </span>
                  )}
                </span>
                <span className={rowActionsClass}>
                  <RemoveAction
                    label={item.action}
                    onRemove={() => void run(ledger.revoke(item.id))}
                  />
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}
    </>
  );
}
