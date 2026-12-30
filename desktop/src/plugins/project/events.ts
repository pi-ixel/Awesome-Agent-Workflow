import type { SessionEvent } from "../agentRuntime/events.ts";

export type ForegroundSessionListener = (
  workspacePath: string,
  event: SessionEvent,
) => void;
