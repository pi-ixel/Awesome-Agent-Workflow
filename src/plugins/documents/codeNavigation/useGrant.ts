import { useSyncExternalStore } from "react";
import type { DocumentsService } from "../service.ts";
const empty = () => undefined;
const idle = () => empty;
export function useGrant(documents: DocumentsService) {
  const scope = documents.navigationScope;
  return (
    useSyncExternalStore(
      scope?.subscribe ?? idle,
      scope?.getSnapshot ?? empty,
      empty,
    ) ?? documents.codeNavigation
  );
}
