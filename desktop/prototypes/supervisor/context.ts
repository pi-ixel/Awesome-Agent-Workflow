import { createContext, useContext } from "react";
import type { Board } from "../../src/plugins/taskBoard/board/state.ts";
import type { AssistantController } from "../../src/plugins/taskBoard/assistant/session.ts";
import type { ProjectService } from "../../src/plugins/project/service.ts";
import type { SessionStore } from "../../src/plugins/project/conversation/sessionStore.ts";
import type { Model } from "./model.ts";

export interface PrototypeApp {
  readonly model: Model;
  readonly board: Board;
  readonly assistant: AssistantController;
  readonly project: ProjectService;
  /** Supervisor 的对话内容。 */
  readonly chat: SessionStore;
  readonly notify: (text: string) => void;
  readonly toggleTheme: () => void;
  readonly openSupervisor: () => void;
  readonly openBoard: () => void;
  readonly openFollowUp: (id: string) => void;
  readonly openSession: (id: string) => void;
  readonly openTask: (id: string) => void;
  /** 把待办交给 Supervisor：生成关联的跟进项，等人确认。 */
  readonly handOver: (taskId: string) => void;
  readonly restart: () => void;
  readonly reset: () => void;
}

export const AppContext = createContext<PrototypeApp | null>(null);
/** 看板卡片由应用组件渲染，拿不到参数，统一从这里取。 */
export const current: { app?: PrototypeApp } = {};
export function useApp(): PrototypeApp {
  const app = useContext(AppContext) ?? current.app;
  if (!app) throw new Error("原型尚未就绪");
  return app;
}
