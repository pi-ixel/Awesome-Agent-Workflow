import { createContext, useContext } from "react";

/** A workbench divider is updating the live column widths. */
export const ColumnResizeContext = createContext(false);

export function useWorkbenchColumnResizing() {
  return useContext(ColumnResizeContext);
}
