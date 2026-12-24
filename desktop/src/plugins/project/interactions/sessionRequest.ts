/** 会话停下来等用户的那件事，用一句话说清：不打开会话也知道它要做什么。 */
import type { SessionRequest } from "../service.ts";
import { actionText } from "./actionText.ts";
import type { PendingItem } from "./types.ts";

export function describeRequest(item: PendingItem): SessionRequest {
  return item.kind === "permission"
    ? { id: item.id, kind: "permission", text: actionText(item) }
    : {
        id: item.id,
        kind: "questions",
        text: item.questions[0]?.question ?? item.inboxTitle,
      };
}
