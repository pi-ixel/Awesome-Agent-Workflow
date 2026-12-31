/** 能力：Supervisor 是处理一件事的步骤和其他工作，Bot 是可以使用的能力和工作方法；都带参考资料。 */
import { useState } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import {
  FileIcon,
  FolderGlyph,
  PlusIcon,
} from "../../../../shared/ui/icons.tsx";
import {
  isPreset,
  mainSkills,
  skillsToAdd,
  skillText,
  stepSkills,
} from "../../bots/library.ts";
import {
  hasTool,
  mainBot,
  type Bot,
  type BotSkill,
  type BotTool,
} from "../../bots/model.ts";
import { iconClass } from "../parts.tsx";
import { Popover } from "../Popover.tsx";
import { useSupervisor } from "../supervisorHooks.ts";
import { AbilityScope, toolEdit } from "./AbilityScope.tsx";
import {
  Block,
  Line,
  RemoveAction,
  TextLine,
  type SectionProps,
} from "./blocks.tsx";
import { LeadSteps, stepNotes } from "./LeadSteps.tsx";
import { blankSkill, SkillDialog } from "./SkillDialog.tsx";
import { SwitchRow } from "./SwitchRow.tsx";
import { Tags } from "./Tags.tsx";

/** 靠一项能力才能做的工作，开关管的是那项能力。 */
const toolOfSkill: Readonly<Record<string, BotTool>> = { board: "board" };

export function AbilitySettings({ bot, onEdit }: SectionProps) {
  const isMain = bot.id === mainBot;
  const [open, setOpen] = useState<BotSkill | null>(null);
  const save = (after: BotSkill) => {
    const before = bot.skills.find(({ id }) => id === after.id);
    void onEdit({ kind: "skill", ...(before ? { before } : {}), after });
  };
  const noun = isMain ? "工作" : "工作方法";
  return (
    <>
      {isMain ? (
        <LeadSteps bot={bot} onEdit={onEdit} onOpen={setOpen} />
      ) : (
        <ToolChoices bot={bot} onEdit={onEdit} />
      )}
      <Block
        title={isMain ? "其他工作" : "工作方法"}
        action={
          <SkillAdder
            bot={bot}
            noun={noun}
            onAdd={save}
            onWrite={() => setOpen(blankSkill())}
          />
        }
      >
        <ul>
          {isMain && (
            <SwitchRow
              name="查找历史会话"
              about="从历史会话中查找结论和做法"
              isOn={hasTool(bot, "sessions")}
              onToggle={(isOn) => void onEdit(toolEdit(bot, "sessions", isOn))}
            />
          )}
          {bot.skills
            .filter(({ id }) => !isMain || !stepSkills.includes(id))
            .map((skill) => {
              const text = skillText(skill);
              const name = text?.name ?? skill.id;
              const tool = isMain ? toolOfSkill[skill.id] : undefined;
              const isKept = isMain && mainSkills.includes(skill.id);
              return (
                <SwitchRow
                  key={skill.id}
                  name={name}
                  about={text?.does || text?.use || ""}
                  isOn={tool ? hasTool(bot, tool) : skill.isOn}
                  isEdited={skill.own !== undefined && isPreset(skill.id)}
                  onOpen={() => setOpen(skill)}
                  onToggle={(isOn) =>
                    tool
                      ? void onEdit(toolEdit(bot, tool, isOn))
                      : save({ ...skill, isOn })
                  }
                  actions={
                    !isKept && (
                      <RemoveAction
                        label={name}
                        onRemove={() =>
                          void onEdit({ kind: "skill", before: skill })
                        }
                      />
                    )
                  }
                />
              );
            })}
        </ul>
        {!isMain && !bot.skills.length && (
          <p className="text-ui-base text-ink-mute">尚未添加工作方法</p>
        )}
      </Block>
      <Sources bot={bot} onEdit={onEdit} />
      {open && (
        <SkillDialog
          key={open.id}
          skill={open}
          noun={noun}
          isStep={isMain && stepSkills.includes(open.id)}
          note={isMain ? stepNotes[open.id] : undefined}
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
  noun = "工作方法",
  onAdd,
  onWrite,
}: {
  readonly bot: Pick<Bot, "id" | "skills">;
  /** 加的是什么：Supervisor 的叫工作。 */
  readonly noun?: string;
  readonly onAdd: (skill: BotSkill) => void;
  readonly onWrite: () => void;
}) {
  const { bots } = useSupervisor();
  const all = useStore(bots.store, (state) => state.bots);
  const left = skillsToAdd(bot, all, bot.id === mainBot);
  return (
    <Popover
      label={`添加${noun}`}
      className="w-80 p-1"
      trigger={(toggle, isOpen) => (
        <IconButton
          iconSize="compact"
          aria-label={`添加${noun}`}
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
                      {text.does || text.use}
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
              新建{noun}
            </NavigationRow>
          </div>
        </>
      )}
    </Popover>
  );
}

/** 能做什么；能写文件的，接着问写到哪里。 */
export function ToolChoices({ bot, onEdit }: SectionProps) {
  return (
    <>
      <AbilityScope bot={bot} onEdit={onEdit} />
      {hasTool(bot, "files") && <OutputFolder bot={bot} onEdit={onEdit} />}
    </>
  );
}

/** 它写的文件存到哪个文件夹。 */
function OutputFolder({ bot, onEdit }: SectionProps) {
  const { pickFolder } = useSupervisor();
  const save = (after: string) =>
    onEdit({ kind: "value", field: "folder", before: bot.folder, after });
  return (
    <Block title="交付物存放位置">
      <Line label="文件夹">
        <TextLine
          label="交付物存放位置"
          placeholder="未指定时，存放在该 Bot 的工作目录"
          value={bot.folder}
          onSave={save}
        />
        <IconButton
          iconSize="compact"
          aria-label="选择文件夹"
          data-hint="选择文件夹"
          className={iconClass}
          onClick={() =>
            void pickFolder("选择交付物存放位置").then((after) => {
              if (after) void save(after);
            })
          }
        >
          <FolderGlyph isExpanded={false} className="ui-icon-16" />
        </IconButton>
      </Line>
    </Block>
  );
}

export function Sources({ bot, onEdit }: SectionProps) {
  const { pickFiles } = useSupervisor();
  const add = (after: string) =>
    onEdit({ kind: "item", field: "sources", after });
  return (
    <Block title="参考资料" help="开始工作前会先阅读这些资料。">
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
                for (const path of await pickFiles("选择参考资料"))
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
