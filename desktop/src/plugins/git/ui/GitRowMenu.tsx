import { useState } from "react";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { EllipsisIcon } from "../../../shared/ui/icons.tsx";

export function GitRowMenu({
  label,
  entries,
}: {
  label: string;
  entries: readonly ContextMenuEntry[];
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement>();
  const rect = anchor?.getBoundingClientRect();
  return (
    <>
      <IconButton
        aria-label={label}
        data-hint="更多"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? undefined : e.currentTarget)}
      >
        <EllipsisIcon className="ui-icon-16" />
      </IconButton>
      {anchor && rect && (
        <ContextMenu
          label={label}
          entries={entries}
          closing={false}
          trigger={anchor}
          placement={{
            x: rect.right,
            y: rect.bottom + 4,
            side: "bottom",
            align: "end",
          }}
          onDismiss={() => setAnchor(undefined)}
        />
      )}
    </>
  );
}
