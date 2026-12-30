import {
  validCoordinate,
  type DependencyMetadata,
} from "./dependencyMetadata.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { NativeInvoke } from "../adapters/invoke.ts";
import type { navigationScope } from "./codeNavigation.ts";
import {
  createEditorTools,
  EditorToolError,
  type EditorTools,
  type ToolOrigins,
} from "./editorTools.ts";
import type { DirectoryResult, FileEntry } from "./types.ts";

type Metadata = DirectoryResult & {
  folder: FileEntry;
  detected?: ToolOrigins;
};

export function nativeEditorTools(
  scope: Pick<ReturnType<typeof navigationScope>, "subscribe" | "getSnapshot">,
  invoke: NativeInvoke,
  isExiting: () => boolean,
) {
  const current = () => (isExiting() ? undefined : scope.getSnapshot());
  // The native picker owns its one-shot permission. No renderer path, command,
  // environment variable or credential is accepted by this command.
  async function inspect<T>(request: object) {
    const grant = current();
    if (!grant?.current()) throw new EditorToolError("stale");
    return invoke<T>("code_navigation", {
      input: {
        op: "environment",
        root: grant.root,
        session: grant.id,
        request,
      },
    });
  }
  const base = createEditorTools(
    current,
    async () => {
      const [root] = await inspect<Metadata[]>({ action: "probe" });
      if (!root || pathKey(root.folder.path) !== pathKey(current()?.root ?? ""))
        throw new EditorToolError("stale");
      return root;
    },
    undefined,
    (request) => inspect<DependencyMetadata | null>(request),
  );
  const chooseInstallation: EditorTools["chooseInstallation"] = (
    tool,
    signal,
  ) => {
    let folders: Metadata[] = [];
    function directory(path: string) {
      const result = folders.find(
        (r) => pathKey(r.folder.path) === pathKey(path),
      );
      return result
        ? Promise.resolve(result)
        : Promise.reject(new EditorToolError("unavailable"));
    }
    return createEditorTools(current, directory, {
      pickDirectory: async () => {
        folders = await inspect<Metadata[]>({ action: "inspect-tool", tool });
        return folders[0]?.folder.path ?? null;
      },
      stat: async (path) => (await directory(path)).folder,
    }).chooseInstallation(tool, signal);
  };
  return {
    ...base,
    validCoordinate,
    chooseInstallation,
    subscribe: scope.subscribe,
    getSnapshot: () => current()?.id,
  };
}

export type ProjectTools = ReturnType<typeof nativeEditorTools>;
