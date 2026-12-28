import { useLayoutEffect } from "react";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { ProjectPanel } from "../../workbench/types.ts";
import type { DocumentsService } from "../service.ts";

// Bind to the mounted document panel rather than keyboard focus. A directory
// with its tree collapsed and no inline preview is not a search surface.
const mounted = new WeakMap<DocumentsService, { project: string; tab: string }>();

export function useSearchSurface(documents: DocumentsService, project: string, tab?: string) {
  useLayoutEffect(() => {
    if (!tab) return;
    const surface = { project: pathKey(project), tab };
    mounted.set(documents, surface);
    return () => {
      if (mounted.get(documents) === surface) mounted.delete(documents);
    };
  }, [documents, project, tab]);
}

export function searchSurface(documents: DocumentsService, project: string, panel?: ProjectPanel) {
  const surface = mounted.get(documents);
  return panel?.open && panel.fullView?.surface !== "conversation" &&
    surface?.project === pathKey(project) && surface.tab === panel.active
    ? surface : undefined;
}
