import { vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createAnnotationEditing } from "../../../../src/plugins/project/composer/annotationEditing.ts";
export { DocumentAnnotationContext } from "../../../../src/plugins/documents/ui/annotationView.ts";
export function fixture(root: string) {
  const workspace = createStore(() => ({ activePath: root }));
  const session = createStore(() => ({
    activeSessionId: "one",
    agentKey: "agent",
    openingSessionId: null as string | null,
    isBound: true,
  }));
  const put = vi.fn(() => true);
  const drafts = {
    ensure: vi.fn(),
    getState: () => ({ drafts: {} }),
    put,
    subscribe: () => () => {},
  };
  const { editor } = createAnnotationEditing(
    ...([drafts, workspace, session, {}] as unknown as Parameters<
      typeof createAnnotationEditing
    >),
  );
  return { editor, workspace, session, put };
}
