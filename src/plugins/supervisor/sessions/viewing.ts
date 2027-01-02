/** 用户是不是正看着一个会话：看着时不替他往里插话，也不发通知。 */
import type { ProjectService } from "../../project/service.ts";
import type { WorkbenchService } from "../../workbench/service.ts";
import type { SessionRef } from "../matters/model.ts";

export function createViewing({
  project: { conversation, sessions },
  navigation,
}: {
  readonly project: {
    readonly conversation: Pick<ProjectService["conversation"], "foreground">;
    readonly sessions: Pick<
      ProjectService["sessions"],
      "isConversationVisible"
    >;
  };
  readonly navigation: Pick<WorkbenchService["navigation"], "subscribe">;
}) {
  const { session } = conversation.foreground;
  return {
    isViewing: ({
      workspacePath,
      sessionId,
    }: Pick<SessionRef, "workspacePath" | "sessionId">) =>
      document.hasFocus() &&
      session.getState().activeSessionId === sessionId &&
      sessions.isConversationVisible(workspacePath),
    /** 换会话、换页面、切到别的应用时告诉一声。 */
    watchViewing: (listener: () => void) => {
      const stops = [
        session.subscribe((next, previous) => {
          if (next.activeSessionId !== previous.activeSessionId) listener();
        }),
        navigation.subscribe(listener),
      ];
      window.addEventListener("focus", listener);
      window.addEventListener("blur", listener);
      return () => {
        for (const stop of stops) stop();
        window.removeEventListener("focus", listener);
        window.removeEventListener("blur", listener);
      };
    },
  };
}
