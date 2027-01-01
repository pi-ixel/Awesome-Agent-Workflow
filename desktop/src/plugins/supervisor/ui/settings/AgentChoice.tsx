/** 运行环境：由哪个 Agent 实际运行。 */
import { useEffect } from "react";
import { useRegisteredSnapshot } from "../../../../shared/state/useRegisteredSnapshot.ts";
import { BrandIcon } from "../../../../shared/ui/BrandIcon.tsx";
import { Listbox } from "../../../../shared/ui/controls.tsx";
import { TerminalIcon } from "../../../../shared/ui/icons.tsx";
import { mainBot } from "../../bots/model.ts";
import { detectAgents, knownAgents } from "../../threads/agents.ts";
import { useBot, useSupervisor } from "../supervisorHooks.ts";
import { Block, Row, type SectionProps } from "./blocks.tsx";

/** 不单独选：Supervisor 跟着应用，Bot 跟着 Supervisor。 */
const followed = "followed";
/** 换了之后对话接着聊，前面的还能看。模型在对话的输入框里选。 */
export function AgentChoice({ bot, onEdit }: SectionProps) {
  const { agents } = useSupervisor();
  const main = useBot(mainBot);
  const isMain = bot.id === mainBot;
  const isFollowing = !bot.agentId;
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
  const same = `与${isMain ? "应用" : ` ${main.name} `}相同`;
  return (
    <Block title="运行环境">
      <Row
        icon={<TerminalIcon className="ui-icon-16" />}
        label="Agent"
        about="负责实际运行。模型在对话的输入框中选择"
      >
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
          options={[{ value: followed, label: same }, ...all]}
        />
      </Row>
    </Block>
  );
}
