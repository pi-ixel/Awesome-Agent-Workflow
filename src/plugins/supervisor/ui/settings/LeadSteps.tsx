/** Supervisor 处理一件事的六步：点开改做法，能选的就在那一行选。 */
import { useStore } from "zustand";
import { Listbox } from "../../../../shared/ui/controls.tsx";
import { reviewTexts, startTexts } from "../../bots/config.ts";
import { presetText, skillText, stepSkills } from "../../bots/library.ts";
import { reviewModes, startModes, type BotSkill } from "../../bots/model.ts";
import { acceptanceAsk, asksOf, needsAcceptance } from "../../ledger/ledger.ts";
import { useSupervisor } from "../supervisorHooks.ts";
import { Block, OpenRow, type SectionProps } from "./blocks.tsx";
import { NameAndAbout } from "./SwitchRow.tsx";

/** 点开之后，写在做法下面的一句：这一步的限制，或选项各是什么意思。 */
export const stepNotes: Readonly<Record<string, string>> = {
  delegate:
    "选择「直接开始」时，方案仍在对话中列出，可随时停止；难以挽回的操作仍会先向你确认。",
  assign: "同一项目的修改依次进行；项目代码由会话修改。",
  advance: "没有证据的标准不记为完成。",
  inspect:
    "高风险工作指涉及资金、数据、权限或对外发送的工作。以上内容发给负责审查的会话；审查开始后回复“直接交”可跳过。",
  accept: "选择「自动完成」时，全部标准均有证据后结束，并汇报结果。",
};

export function LeadSteps({
  bot,
  onEdit,
  onOpen,
}: SectionProps & { readonly onOpen: (skill: BotSkill) => void }) {
  return (
    <Block title="处理一件事的步骤">
      <ol>
        {stepSkills.map((id, index) => {
          const skill = bot.skills.find((item) => item.id === id) ?? {
            id,
            isOn: true,
          };
          return (
            <li
              key={id}
              className="flex min-h-11 items-center border-t border-line first:border-t-0"
            >
              <OpenRow
                className="min-h-10"
                onOpen={() => onOpen(skill)}
                control={<StepChoice id={id} bot={bot} onEdit={onEdit} />}
              >
                <span className="w-6 shrink-0 text-ui-base text-ink-mute tabular-nums">
                  {index + 1}
                </span>
                <NameAndAbout
                  name={presetText(id)!.name}
                  about={skillText({ id, isOn: true })!.does}
                  isEdited={skill.own !== undefined}
                />
              </OpenRow>
            </li>
          );
        })}
      </ol>
    </Block>
  );
}

function StepChoice({
  id,
  bot,
  onEdit,
}: SectionProps & { readonly id: string }) {
  if (id === "delegate")
    return (
      <Listbox
        label="何时开始"
        value={bot.startMode}
        onChange={(after) =>
          void onEdit({
            kind: "value",
            field: "startMode",
            before: bot.startMode,
            after,
          })
        }
        options={startModes.map((value) => ({
          value,
          label: startTexts[value],
        }))}
      />
    );
  if (id === "inspect")
    return (
      <Listbox
        label="审查范围"
        value={bot.reviewMode}
        onChange={(after) =>
          void onEdit({
            kind: "value",
            field: "reviewMode",
            before: bot.reviewMode,
            after,
          })
        }
        options={reviewModes.map((value) => ({
          value,
          label: reviewTexts[value],
        }))}
      />
    );
  if (id === "accept") return <Acceptance onEdit={onEdit} />;
  return null;
}

/** 要不要由用户验收，和权限里的确认事项存在一起。 */
function Acceptance({ onEdit }: Pick<SectionProps, "onEdit">) {
  const { ledger } = useSupervisor();
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const change = async (isAsked: boolean) => {
    if (isAsked) return void onEdit({ kind: "ask", after: acceptanceAsk });
    for (const { action } of asksOf(permissions))
      if (action.includes("验收"))
        await onEdit({ kind: "ask", before: action });
  };
  return (
    <Listbox
      label="验收方式"
      value={needsAcceptance(permissions) ? "user" : "auto"}
      onChange={(value) => void change(value === "user")}
      options={[
        { value: "user", label: "由你确认" },
        { value: "auto", label: "自动完成" },
      ]}
    />
  );
}
