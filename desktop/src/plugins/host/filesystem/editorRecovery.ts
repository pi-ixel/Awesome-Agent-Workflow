import type { NativeInvoke } from "../adapters/invoke.ts";

/** token 是宿主颁发的不透明版本。null 代表没有记录，清理也必须匹配上次读取的版本。 */
export interface EditorRecovery {
  read(
    workspace: string,
    name: string,
  ): Promise<{ token: string; payload: string } | null>;
  write(
    workspace: string,
    name: string,
    expectedToken: string | null,
    payload: string | null,
  ): Promise<string | null>;
}

export function createEditorRecovery(invoke: NativeInvoke): EditorRecovery {
  return {
    read: (workspace, name) =>
      invoke("editor_recovery_read", { workspace, name }),
    write: (workspace, name, expectedToken, payload) =>
      invoke("editor_recovery_write", {
        workspace,
        name,
        expectedToken,
        payload,
      }),
  };
}
