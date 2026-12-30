import { action, fileLabels, FileLabels } from "./toolAction.ts";
import { ActionRow } from "./ActionRow.tsx";
import type { SessionItem } from "../types.ts";
import { Fragment, useMemo, memo, type ReactNode } from "react";
import type { TurnUnit } from "./turnGrouping.ts";
import { currentWork } from "./workSummary.ts";

/** memo：unit 与 renderItem 引用稳定（turn 缓存 + 模块级回调），流式
 * chunk 间历史工作组跳过重渲染。 */
export const WorkGroupCard = memo(function WorkGroupCard({
  unit,
  expanded,
  onToggle,
  shimmer,
  renderItem,
}: {
  readonly unit: Extract<TurnUnit, { kind: "work" }>;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly shimmer: boolean;
  readonly renderItem: (item: SessionItem) => ReactNode;
}) {
  const last = unit.items.at(-1);
  const latest = currentWork(unit.items);
  const needsLabels =
    expanded || (typeof latest !== "string" && !!action(latest).path);
  const labels = useMemo(
    () => (needsLabels ? fileLabels(unit.items) : new Map<string, string>()),
    [unit.items, needsLabels],
  );
  return (
    <FileLabels.Provider value={labels}>
      <div data-work-group="">
        <ActionRow
          item={latest}
          suppressMotion={expanded}
          streamingThought={last?.kind === "thought" && last.isStreaming}
          expanded={expanded}
          toggle={onToggle}
          shimmer={shimmer}
        />
        {expanded ? (
          /* 左导线 + 缩进：组内容与平级行区分开（与思考行展开区同一视觉语言） */
          <div className="pb-2">
            <div className="turn-work-details ml-2 flex flex-col border-line border-l pl-3.5 text-ui-base">
              {unit.items.map((item) => (
                <Fragment key={item.id}>{renderItem(item)}</Fragment>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </FileLabels.Provider>
  );
});
