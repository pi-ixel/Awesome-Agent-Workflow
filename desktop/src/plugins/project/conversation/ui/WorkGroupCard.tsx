import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import type { SessionItem } from "../types.ts";
import { Fragment, memo, type ReactNode } from "react";
import { ChevronRightIcon } from "../../../../shared/ui/icons.tsx";
import type { TurnUnit } from "./turnGrouping.ts";
import { workIcons, workSummary } from "./workSummary.ts";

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
  const { title, icon } = workSummary(unit.items);
  const Icon = workIcons[icon];
  return (
    <div data-work-group="">
      <NavigationRow
        layout="compound"
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="turn-process-row flex w-full items-center gap-2 text-left text-ui-base"
      >
        <Icon className="ui-icon-16 shrink-0" />
        <span
          className={`min-w-0 truncate ${shimmer ? "turn-status-shimmer" : ""}`}
          data-hint={title}
        >
          {title}
        </span>
        <ChevronRightIcon
          className={`ui-icon-16 shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`}
        />
      </NavigationRow>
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
  );
});
