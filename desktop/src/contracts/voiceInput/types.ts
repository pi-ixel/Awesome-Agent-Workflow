export interface VoiceEvent {
  task: string;
  draft: string;
  rev: number;
  segment?: number;
  kind: string;
  text: string;
  level: number;
  code: string;
}
export interface VoiceHost {
  readonly resources?: (
    action:
      | "enable"
      | "disable"
      | "status"
      | "check"
      | "repair"
      | "preview"
      | "import"
      | "dictionary"
      | "model"
      | "both",
  ) => Promise<string>;
  start(
    options: Record<string, unknown>,
    receive: (event: VoiceEvent) => void,
  ): Promise<void>;
  control(op: string, task: string): Promise<void>;
  devices(): Promise<{ id: number; name: string }[]>;
}
