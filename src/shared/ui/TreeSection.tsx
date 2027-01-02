/** 侧栏里的两级树：分组标题、下面的一个个节点，子项用弧线挂在节点下。会话页和 Supervisor 共用。 */
import type { ReactNode } from "react";
import { ChevronRightIcon } from "./icons.tsx";
import { NavigationRow } from "./NavigationRow.tsx";
import { TreeBranch, treeChevronClass } from "./TreeMotion.tsx";

/** 挂在节点下的子项列表：每一行画自己的弧线。 */
export const treeChildrenClass = "tree-children flex flex-col gap-0.5";

/** 分组的折叠箭头常显，次要操作在悬停或键盘聚焦时显示。 */
export function TreeSection({
  title,
  label = title,
  isExpanded,
  onToggle,
  note,
  action,
  isActionShown = false,
  children,
}: {
  readonly title: string;
  readonly label?: string;
  readonly isExpanded: boolean;
  readonly onToggle: () => void;
  /** 标题行右边一直看得到的，例如提示点。 */
  readonly note?: ReactNode;
  readonly action?: ReactNode;
  /** 操作一直显示。 */
  readonly isActionShown?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={label} className="group/section min-w-0">
      <div className="mb-1 flex min-h-7 min-w-0 items-center">
        <NavigationRow
          layout="compound"
          aria-expanded={isExpanded}
          onClick={onToggle}
          className="min-h-7 items-center gap-1.5 px-2 text-ui-base font-medium text-ink-mute hover:text-ink focus-visible:text-ink"
        >
          <span className="min-w-0 truncate">{title}</span>
          <ChevronRightIcon
            className={`ui-icon-14 shrink-0 text-ink-soft ${treeChevronClass} ${isExpanded ? "rotate-90" : ""}`}
          />
        </NavigationRow>
        {note}
        <div
          className={`flex shrink-0 items-center ${isActionShown ? "" : "opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-within/section:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100"}`}
        >
          {action}
        </div>
      </div>
      <TreeBranch open={isExpanded}>{children}</TreeBranch>
    </section>
  );
}

/** 节点前面的图形：悬停时换成折叠箭头。 */
export function TreeNodeGlyph({
  isExpanded,
  children,
}: {
  readonly isExpanded: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span
      aria-hidden="true"
      className="group/glyph relative flex ui-icon-16 shrink-0 items-center justify-center"
    >
      <span className="group-hover/glyph:invisible">{children}</span>
      <ChevronRightIcon
        className={`invisible absolute ui-icon-14 text-ink-subtle group-hover/glyph:visible ${treeChevronClass} ${isExpanded ? "rotate-90" : ""}`}
      />
    </span>
  );
}
