import { createElement, type ReactNode } from "react";
import { onTestFinished, vi } from "vitest";
import { createConfigurationScope } from "../../../../src/plugins/configuration/storage/records.ts";
import { createShortcuts } from "../../../../src/plugins/workbench/shortcuts/registry.ts";
import { WorkbenchContext } from "../../../../src/plugins/workbench/ui/bindings/react.ts";
import type { WorkbenchService } from "../../../../src/plugins/workbench/service.ts";
import { createStore } from "zustand/vanilla";
import { createAnnotationEditing } from "../../../../src/plugins/project/composer/annotationEditing.ts";
export { DocumentAnnotationContext } from "../../../../src/plugins/documents/ui/annotationView.ts";
export function searchShortcuts() {
  const registry = createShortcuts(
    createConfigurationScope({ getItem: () => null, setItem: () => {} }, "test"),
    () => {},
  );
  const service = registry.service;
  service.enable("editor.addToChat", "global.projectSearch");
  const detach = registry.attach(window);
  onTestFinished(() => {
    detach();
    registry.dispose();
  });
  const value = { shortcuts: service } as WorkbenchService;
  return {
    service,
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(WorkbenchContext.Provider, { value }, children),
  };
}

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
