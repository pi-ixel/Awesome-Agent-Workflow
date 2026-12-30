export interface Inventory {
  readonly names: readonly string[];
  readonly scope: "session" | "workspace" | "directory";
  readonly observedAt: number;
  /** 仅在查看期间订阅，配置重载或连接恢复后重新读取。 */
  readonly onInvalidated?: (listener: () => void) => () => void;
}
