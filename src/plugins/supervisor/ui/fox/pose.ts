/** 事项现在的样子对应输入框上狐狸的哪个姿态。 */
import { needsUser } from "../../matters/asks.ts";
import { hasMovingWork, type Matter } from "../../matters/model.ts";
import type { SupervisorDockPose } from "./assets.ts";

/** 结束了收起简报；等用户时递上简报；会话在做时敲键盘；商量和核对时看材料。 */
export function resolveMatterDockPose(
  matter: Matter,
  asking: readonly string[],
  isThinking: boolean,
  hasPendingPermission = false,
): SupervisorDockPose {
  if (matter.outcome) return "settled";
  if (hasPendingPermission || needsUser(matter, asking)) return "waiting";
  if (isThinking) return "reviewing";
  return hasMovingWork(matter) ? "working" : "reviewing";
}
