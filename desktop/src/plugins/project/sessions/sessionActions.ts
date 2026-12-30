/** 会话菜单上的动作（扩展点）：其他插件登记，项目侧栏在会话右键菜单里显示。 */
import type { ComponentType } from "react";

export interface SessionAction {
  readonly id: string;
  readonly label: string;
  readonly Icon: ComponentType<{ readonly className?: string }>;
  run(
    this: void,
    session: {
      readonly workspacePath: string;
      readonly sessionId: string;
      readonly title: string;
    },
  ): void;
}

export function createSessionActions() {
  const actions = new Set<SessionAction>();
  return {
    list: (): readonly SessionAction[] => [...actions],
    register: (action: SessionAction): (() => void) => {
      actions.add(action);
      return () => {
        actions.delete(action);
      };
    },
  };
}
