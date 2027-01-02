import {
  PanelLocationContext,
  type PanelLocation,
} from "../../src/shared/ui/panelLocation.ts";
import type { PropsWithChildren } from "react";

export function panelSession() {
  const saved = new Map<string, string>();
  const location: PanelLocation = {
    read: (name) => saved.get(name),
    save: (name, value) => {
      saved.set(name, value);
    },
  };
  return function Session({ children }: PropsWithChildren) {
    return (
      <PanelLocationContext.Provider value={location}>
        {children}
      </PanelLocationContext.Provider>
    );
  };
}
