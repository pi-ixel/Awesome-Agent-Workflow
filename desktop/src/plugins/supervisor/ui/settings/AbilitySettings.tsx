/** 能力：有哪些工作方法、能用哪些工具、动手前看哪些资料、用哪个 Agent。 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useRegisteredSnapshot } from "../../../../shared/state/useRegisteredSnapshot.ts";
import { BrandIcon } from "../../../../shared/ui/BrandIcon.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import {
  Badge,
  Listbox,
  ToggleSwitch,
} from "../../../../shared/ui/controls.tsx";
import {
  FileIcon,
  FolderGlyph,
  PlusIcon,
  TerminalIcon,
} from "../../../../shared/ui/icons.tsx";
import {
  isPreset,
  skillsToAdd,
  skillText,
  toolTexts,
} from "../../bots/library.ts";
import {
  hasTool,
  mainBot,
  toolIds,
  type Bot,
  type BotSkill,
  type BotTool,
} from "../../bots/model.ts";
import { detectAgents, knownAgents } from "../../threads/agents.ts";
import { iconClass } from "../parts.tsx";
import { Popover } from "../Popover.tsx";
import { useBot, useMainName, useSupervisor } from "../supervisorHooks.ts";
import {
  Block,
  Choice,
  Line,
  OpenRow,
  RemoveAction,
  Row,
  TextLine,
  type SectionProps,
} from "./blocks.tsx";
import { blankSkill, SkillDialog } from "./SkillDialog.tsx";
import { Tags } from "./Tags.tsx";

export function AbilitySettings({ bot, onEdit }: SectionProps) {
  const [open, setOpen] = useState<BotSkill | null>(null);
  const save = (after: BotSkill) => {
    const before = bot.skills.find(({ id }) => id === after.id);
    void onEdit({ kind: "skill", ...(before ? { before } : {}), after });
  };
  return (
    <>
      <Block
        title="工作方法"
        action={
          <SkillAdder
            bot={bot}
            onAdd={save}
            onWrite={() => setOpen(blankSkill())}
          />
        }
      >
        <ul>
          {bot.skills.map((skill) => {
            const { name, use } = skillText(skill) ?? {
              name: skill.id,
              use: "",
            };
            return (
              <li
                key={skill.id}
                className="group flex min-h-11 items-center gap-3 border-t border-line first:border-t-0"
              >
                <OpenRow
                  className="min-h-10 gap-2.5"
                  onOpen={() => setOpen(skill)}
                  actions={
                    <RemoveAction
                      label={name}
                      onRemove={() =>
                        void onEdit({ kind: "skill", before: skill })
                      }
                    />
                  }
                >
                  <span
                    className={`shrink-0 text-ui-base ${skill.isOn ? "text-ink" : "text-ink-ghost"}`}
                  >
                    {name}
                  </span>
                  <span className="min-w-0 truncate text-ui-sm text-ink-mute">
                    {use}
                  </span>
                  {skill.own && isPreset(skill.id) && <Badge>已修改</Badge>}
                </OpenRow>
                <ToggleSwitch
                  label={name}
                  checked={skill.isOn}
                  onChange={(isOn) => save({ ...skill, isOn })}
                />
              </li>
            );
          })}
        </ul>
      </Block>
      <ToolChoices bot={bot} onEdit={onEdit} />
      <Sources bot={bot} onEdit={onEdit} />
      <AgentChoice bot={bot} onEdit={onEdit} />
      {open && (
        <SkillDialog
          key={open.id}
          skill={open}
          onSave={save}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** 从预置的、别的 Bot 写过的里面挑，或者自己写一份。 */
export function SkillAdder({
  bot,
  onAdd,
  onWrite,
}: {
  readonly bot: Pick<Bot, "id" | "skills">;
  readonly onAdd: (skill: BotSkill) => void;
  readonly onWrite: () => void;
}) {
  const { bots } = useSupervisor();
  const all = useStore(bots.store, (state) => state.bots);
  const left = skillsToAdd(bot, all, bot.id === mainBot);
  return (
    <Popover
      label="添加工作方法"
      className="w-80 p-1"
      trigger={(toggle, isOpen) => (
        <IconButton
          iconSize="compact"
          aria-label="添加工作方法"
          aria-expanded={isOpen}
          data-hint="添加"
          className={iconClass}
          onClick={toggle}
        >
          <PlusIcon className="ui-icon-14" />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <ul>
            {left.map((skill) => {
              const text = skillText(skill)!;
              return (
                <li key={skill.id}>
                  <NavigationRow
                    className="gap-2.5 px-2.5"
                    onClick={() => {
                      onAdd(skill);
                      close();
                    }}
                  >
                    <span className="shrink-0 text-ui-caption text-ink">
                      {text.name}
                    </span>
                    <span className="min-w-0 truncate text-ui-sm text-ink-mute">
                      {text.use}
                    </span>
                  </NavigationRow>
                </li>
              );
            })}
          </ul>
          <div className={left.length ? "mt-1 border-t border-line pt-1" : ""}>
            <NavigationRow
              className="gap-2 px-2.5 text-ui-caption text-ink"
              onClick={() => {
                close();
                onWrite();
              }}
            >
              <PlusIcon className="ui-icon-14 text-ink-mute" />
              自己写
            </NavigationRow>
          </div>
        </>
      )}
    </Popover>
  );
}

/** Supervisor 自己动手的规矩是固定的，没有读写文件、运行命令这两项。 */
const mainTools: readonly BotTool[] = ["sessions", "works", "board"];

export function ToolChoices({ bot, onEdit }: SectionProps) {
  const main = useMainName();
  const isMain = bot.id === mainBot;
  return (
    <Block title="工具">
      <div className="flex flex-wrap gap-2">
        {(isMain ? mainTools : toolIds).map((tool) => {
          const isFixed = isMain && tool === "works";
          const isOn = isFixed || bot.tools.includes(tool);
          return (
            <Choice
              key={tool}
              text={toolTexts[tool].name}
              hint={
                isFixed
                  ? `${main} 靠它安排工作，一直开着`
                  : toolTexts[tool].about
              }
              isOn={isOn}
              isFixed={isFixed}
              onToggle={() =>
                void onEdit({
                  kind: "value",
                  field: "tools",
                  before: bot.tools,
                  after: toolIds.filter((id) =>
                    id === tool ? !isOn : bot.tools.includes(id),
                  ),
                })
              }
            />
          );
        })}
      </div>
      {!isMain && hasTool(bot, "files") && (
        <OutputFolder bot={bot} onEdit={onEdit} />
      )}
    </Block>
  );
}

/** 能写文件的才问：它写的文件存到哪个文件夹。 */
function OutputFolder({ bot, onEdit }: SectionProps) {
  const { pickFolder } = useSupervisor();
  const save = (after: string) =>
    onEdit({ kind: "value", field: "folder", before: bot.folder, after });
  return (
    <div className="mt-2">
      <Line label="文件存到">
        <TextLine
          label="文件存到"
          placeholder="不指定时存到它自己的目录"
          value={bot.folder}
          onSave={save}
        />
        <IconButton
          iconSize="compact"
          aria-label="选择文件夹"
          data-hint="选择文件夹"
          className={iconClass}
          onClick={() =>
            void pickFolder("它写的文件存到哪").then((after) => {
              if (after) void save(after);
            })
          }
        >
          <FolderGlyph isExpanded={false} className="ui-icon-16" />
        </IconButton>
      </Line>
    </div>
  );
}

export function Sources({ bot, onEdit }: SectionProps) {
  const { pickFiles } = useSupervisor();
  const add = (after: string) =>
    onEdit({ kind: "item", field: "sources", after });
  return (
    <Block title="参考资料">
      <Tags
        addLabel="添加参考资料"
        placeholder="粘贴文件路径，或从右侧选择文件"
        tags={bot.sources.map((path) => ({ text: path }))}
        iconOf={() => FileIcon}
        onAdd={(path) => void add(path)}
        onRename={(before, after) =>
          void onEdit({ kind: "item", field: "sources", before, after })
        }
        onRemove={(before) =>
          void onEdit({ kind: "item", field: "sources", before })
        }
        action={
          <IconButton
            iconSize="compact"
            aria-label="选择文件"
            data-hint="选择文件"
            className={iconClass}
            onClick={() =>
              void (async () => {
                for (const path of await pickFiles("动手前要看的资料"))
                  if (!bot.sources.includes(path)) await add(path);
              })()
            }
          >
            <FileIcon className="ui-icon-14" />
          </IconButton>
        }
      />
    </Block>
  );
}

/** 选「和 Supervisor 一样」。 */
const followed = "main";
/** 换了之后对话接着聊，前面的还能看。模型在对话的输入框里选。 */
function AgentChoice({ bot, onEdit }: SectionProps) {
  const { agents } = useSupervisor();
  const main = useBot(mainBot);
  const isMain = bot.id === mainBot;
  const isFollowing = !isMain && !bot.agentId;
  const configuration = useRegisteredSnapshot(
    agents.configuration,
    (current) => current,
  );
  const active = configuration?.activeAgentId || agents.selectedId;
  const agentId = bot.agentId || main.agentId || active;
  useEffect(() => detectAgents(agents), [agents]);
  const options = knownAgents(agents)
    .filter(
      ({ id, isInstalled }) => isInstalled || id === agentId || id === active,
    )
    .map(({ id, name }) => ({ value: id, label: name }));
  const current = agents.resolve(agentId);
  const all =
    options.some(({ value }) => value === agentId) || !current
      ? options
      : [...options, { value: agentId, label: current.displayName }];
  const name = all.find(({ value }) => value === agentId)?.label ?? agentId;
  const same = `和 ${main.name} 一样`;
  return (
    <Block title="运行环境">
      <Row icon={<TerminalIcon className="ui-icon-16" />} label="Agent">
        <Listbox
          label="Agent"
          value={isFollowing ? followed : agentId}
          triggerLabel={
            <span className="flex min-w-0 items-center gap-2">
              {current?.icon && <BrandIcon {...current.icon} />}
              <span className="truncate">{name}</span>
              {isFollowing && (
                <span className="shrink-0 text-ui-sm text-ink-mute">
                  {same}
                </span>
              )}
            </span>
          }
          className="min-h-8 py-1 text-ui-base"
          onChange={(after) =>
            void onEdit({
              kind: "value",
              field: "agentId",
              before: bot.agentId,
              after: after === followed ? "" : after,
            })
          }
          options={isMain ? all : [{ value: followed, label: same }, ...all]}
        />
      </Row>
    </Block>
  );
}
