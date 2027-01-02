import { use } from "react";
import { workIcons } from "./workSummary.ts";
import { liveWorkContext, observeMotion } from "./workMotion.ts";

// 已结束的行不订阅运行状态，也不创建动画视口。
export function WorkIcon({
  name,
  active,
}: {
  name: keyof typeof workIcons;
  active: boolean;
}) {
  const Icon = workIcons[name];
  const glyph = <Icon data-work-icon={name} className="ui-icon-16 shrink-0" />;
  if (!active || !use(liveWorkContext)) return glyph;
  return (
    <span
      key={name}
      ref={observeMotion}
      aria-hidden="true"
      className="relative inline-flex ui-icon-16 shrink-0 overflow-hidden pointer-events-none"
      data-motion-icon={name}
    >
      {glyph}
    </span>
  );
}
