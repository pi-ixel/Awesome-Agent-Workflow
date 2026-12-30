/** 定位：叫什么、负责什么；Bot 还有负责哪些工作，Supervisor 分派时只看这几项。 */
import { useState, type ReactNode } from "react";
import { mainBot } from "../../bots/model.ts";
import {
  useGo,
  useMainName,
  useRun,
  useSupervisor,
} from "../supervisorHooks.ts";
import {
  Block,
  Line,
  RemoveAction,
  Row,
  TextLine,
  type SectionProps,
} from "./blocks.tsx";
import { FacePicker } from "./FacePicker.tsx";
import { Tags } from "./Tags.tsx";

export const useDispatchHelp = () => {
  const main = useMainName();
  return `你有新的工作时，属于它负责的，${main} 会让它来做。`;
};

export function PositionSettings({ bot, onEdit }: SectionProps) {
  const isMain = bot.id === mainBot;
  return (
    <>
      <PositionFields bot={bot} onEdit={onEdit} />
      {!isMain && <Removal bot={bot} />}
    </>
  );
}

export function PositionFields({
  bot,
  onEdit,
  scope,
}: SectionProps & {
  /** 新建时换成一项项问。 */
  readonly scope?: ReactNode;
}) {
  const help = useDispatchHelp();
  const isMain = bot.id === mainBot;
  const value = (field: "name" | "duty") => ({
    value: bot[field],
    onSave: (after: string) =>
      onEdit({ kind: "value", field, before: bot[field], after }),
  });
  const items = (field: "takes" | "leaves") => ({
    tags: bot[field].map((text) => ({ text })),
    onAdd: (after: string) => void onEdit({ kind: "item", field, after }),
    onRename: (before: string, after: string) =>
      void onEdit({ kind: "item", field, before, after }),
    onRemove: (before: string) => void onEdit({ kind: "item", field, before }),
  });
  return (
    <>
      <Block title="基本信息">
        <div className="flex items-center gap-5">
          <FacePicker
            look={bot.look}
            isMain={isMain}
            onChange={(after) =>
              void onEdit({
                kind: "value",
                field: "look",
                before: bot.look,
                after,
              })
            }
          />
          <div className="min-w-0 flex-1">
            <Line label="名称">
              <TextLine label="名称" isRequired {...value("name")} />
            </Line>
            <Line label="职责">
              <TextLine label="职责" isRequired {...value("duty")} />
            </Line>
          </div>
        </div>
      </Block>
      {!isMain &&
        (scope ?? (
          <Block title="工作范围" help={help}>
            <Line label="负责" isTop>
              <Tags addLabel="添加负责的工作" {...items("takes")} />
            </Line>
            <Line label="不负责" isTop>
              <Tags addLabel="添加不负责的工作" {...items("leaves")} />
            </Line>
          </Block>
        ))}
    </>
  );
}

/** 去掉这个 Bot：没做完的不丢。 */
function Removal({ bot }: Pick<SectionProps, "bot">) {
  const { lifecycle } = useSupervisor();
  const main = useMainName();
  const run = useRun();
  const go = useGo();
  const [isRemoving, setRemoving] = useState(false);
  return (
    <Block title="删除">
      <Row label={`没做完的工作交回 ${main}，做过的记录都留着`}>
        {!isRemoving && (
          <RemoveAction
            label={bot.name}
            onRemove={() => {
              setRemoving(true);
              void run(lifecycle.remove(bot.id)).then((isRemoved) => {
                if (isRemoved) go.settings(mainBot, "team");
                else setRemoving(false);
              });
            }}
          />
        )}
      </Row>
    </Block>
  );
}
