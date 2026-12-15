export interface Inventory {
  readonly names: readonly string[];
  readonly scope: "session" | "workspace" | "directory";
  readonly observedAt: number;
}
