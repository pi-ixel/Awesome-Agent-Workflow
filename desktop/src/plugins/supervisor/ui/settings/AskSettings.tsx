/** 权限：列在里面的先问用户，没列的由它自己定；推送按项目放开，允许过它亲自做的也在这里收回。 */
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
  pushAction,
  pushProjects,
} from "../../ledger/ledger.ts";
import { pathKey } from "../../../../shared/panelPaths.ts";
import { Listbox } from "../../../../shared/ui/controls.tsx";
import { ProjectTag, withName } from "../parts.tsx";
import {
  useMainName,
  useProjects,
  useRun,
  useSupervisor,
} from "../supervisorHooks.ts";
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
/** 收不回来的几类不列成标签：去不掉，写成一句说明原因。 */
export const alwaysAskText =
  "删除、对外发送和花钱难以挽回，每次都会先向你确认。";
/** 分派来的默认不逐份请用户看，免得整件事还没好先来问几遍。 */
export const acceptanceHint = (main: string) =>
  `每项结果先由你确认，再交回。未选择时，${withName("", main, "分派的由它核对")}，你直接交代的由你确认`;

/** 不开会话也不跑命令的 Bot 碰不到代码，那几类不列给它。 */
export function askPresets(bot: Bot): readonly string[] {
  // 要不要验收在处理步骤里选，这里不再列一遍。
  if (bot.id === mainBot)
    return commonAsks.filter((ask) => ask !== acceptanceAsk);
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
  const asks = asksOf(permissions, botId).filter(
    ({ action }) => !isMain || action !== acceptanceAsk,
  );
  const allowed = permissions.filter(
    (item) =>
      !item.isAsk &&
      item.action !== pushAction &&
      isUsable(item) &&
      isFor(item, botId),
  );
  return (
    <>
      <Block title="需要你确认的事项">
        <Tags
          addLabel="添加需要确认的事项"
          taken={fixedAsks}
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
          {alwaysAskText}
          {isMain
            ? `未列出的事项由 ${bot.name} 自行决定；超出目标且无法判断时，再向你确认。`
            : `未列出的事项由${withName("", bot.name, "自行决定")}；无法判断且影响结果时，先请示 ${main}。`}
        </p>
      </Block>
      <PushProjects botId={botId} />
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

/** 推送按项目放开，只限功能分支；没放开的照旧先问。 */
function PushProjects({ botId }: { readonly botId: string | undefined }) {
  const { ledger } = useSupervisor();
  const run = useRun();
  const projects = useProjects();
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const allowed = pushProjects(permissions, botId);
  const options = projects
    .options()
    .filter(
      ({ value }) =>
        !allowed.some(({ project }) => pathKey(project) === pathKey(value)),
    );
  return (
    <Block
      title="可直接推送的项目"
      help="仅限功能分支。推送主分支、强制推送、合入和发布，每次都会先向你确认。"
    >
      {allowed.length > 0 && (
        <ul className="mb-2">
          {allowed.map(({ id, project }) => (
            <li
              key={id}
              className="group flex min-h-10 items-center gap-2 border-b border-line"
            >
              <span className="flex min-w-0 flex-1">
                <ProjectTag path={project} />
              </span>
              <span className={rowActionsClass}>
                <RemoveAction
                  label={projects.name(project)}
                  onRemove={() => void run(ledger.revoke(id))}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {options.length > 0 && (
          <Listbox
            label="添加可直接推送的项目"
            placeholder="添加项目"
            value={null}
            onChange={(project) =>
              void run(
                ledger.allow({
                  action: pushAction,
                  project,
                  ...(botId ? { bot: botId } : {}),
                }),
              )
            }
            options={options}
          />
        )}
        <span className="text-ui-sm text-ink-mute">
          {allowed.length
            ? "其他项目推送前先向你确认"
            : "尚未添加，推送前都会先向你确认"}
        </span>
      </div>
    </Block>
  );
}
