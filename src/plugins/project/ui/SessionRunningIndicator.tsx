import { BrandOrb } from "../../../shared/ui/BrandOrb.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";

/** 侧栏用旋转圆环；信息流用品牌点阵球，paused 时停帧（与工作组的流光同步）。 */
export function SessionRunningIndicator({
  surface = "sidebar",
  paused = false,
}: {
  readonly surface?: "sidebar" | "conversation";
  readonly paused?: boolean;
}) {
  const inConversation = surface === "conversation";
  return (
    <span
      role={inConversation ? "status" : "img"}
      aria-label={inConversation ? "工作中" : "运行中"}
      {...(inConversation ? {} : hintTooltipProps("运行中"))}
      className={
        inConversation
          ? "flex w-fit shrink-0 text-conversation-process"
          : "flex ui-icon-16 shrink-0 items-center justify-center"
      }
    >
      {inConversation ? (
        <BrandOrb paused={paused} className="ui-icon-28" />
      ) : (
        <Spinner className="ui-icon-16 shrink-0 text-icon-blue" />
      )}
    </span>
  );
}
