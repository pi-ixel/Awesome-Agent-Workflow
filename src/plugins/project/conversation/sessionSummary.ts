import { sessionDomains } from "../../agentRuntime/service.ts";
import type { SessionPort } from "../../agentRuntime/types.ts";
import type { ProjectForegroundStores } from "./foreground.ts";

/** 会话打开后补读上下文，每轮结束时刷新会话级文件摘要。两项读取均不阻塞发送。 */
export function attachSessionSummary(
  session: SessionPort,
  view: ProjectForegroundStores["session"],
  status: ProjectForegroundStores["runtime"],
) {
  let bound: typeof session.extensions;
  let previousId: string | null = null;
  let running = false;
  let generation = 0;
  const clear = () => {
    if (view.getState().sessionChanges)
      view.setState({ sessionChanges: undefined });
  };
  function sync() {
    const state = view.getState();
    const id = session.sessionId;
    const extensions =
      id &&
      state.activeSessionId === id &&
      state.isBound &&
      !state.openingSessionId &&
      !state.isConnecting &&
      !state.historyPreview &&
      !state.connectionFailure &&
      state.recovery.state === "idle"
        ? session.extensions
        : undefined;
    const changed = bound !== extensions || previousId !== id;
    if (!changed && state.isAgentRunning === running) return;
    bound = extensions;
    previousId = id;
    running = state.isAgentRunning;
    const revision = ++generation;
    clear();
    if (!extensions || !id || running) return;
    const domains = sessionDomains(session).extensions;
    if (!domains) return;
    const current = () =>
      generation === revision &&
      session.sessionId === id &&
      session.extensions === extensions;
    // 轮末已有用量事件。打开历史时的补读不可覆盖更晚的用量或下一轮。
    if (changed && extensions.capabilities.context) {
      const usage = status.getState().usage;
      void domains.context
        .inspect()
        .then(({ capacity, used }) => {
          if (
            !current() ||
            status.getState().usage !== usage ||
            capacity === null ||
            !Number.isSafeInteger(capacity) ||
            capacity <= 0 ||
            (used !== null &&
              (!Number.isSafeInteger(used) || used < 0 || used > capacity))
          )
            return;
          status.getState().handleSessionEvent({
            type: "usage_update",
            sessionId: id,
            contextSize: capacity,
            contextUsed: used,
          });
        })
        .catch(() => {
          /* 读取失败时保留已有用量和本地缓存。 */
        });
    }
    if (extensions.capabilities.diff) {
      void domains.changes
        .summary()
        .then((changes) => {
          if (!current() || !changes.length) return;
          const files = changes.map(
            ({ file, status, additions, deletions }) => ({
              file,
              status,
              additions,
              deletions,
            }),
          );
          view.setState({ sessionChanges: { sessionId: id, files } });
        })
        .catch(() => {
          /* 缺少摘要不影响 Git 或本地轮次快照。 */
        });
    }
  }
  const stop = view.subscribe(sync);
  sync();
  return () => {
    stop();
    generation++;
    clear();
  };
}
