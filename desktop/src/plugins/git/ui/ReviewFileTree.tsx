import { useEffect, useRef, type ReactNode } from "react";
import { pathName } from "../../../shared/panelPaths.ts";
import { FileEntryLabel } from "../../../shared/ui/file-icons/FileEntryLabel.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../shared/ui/TreeMotion.tsx";
import { ChevronRightIcon } from "../../../shared/ui/icons.tsx";
import { compactReviewFolder, type ReviewFolder } from "../review/fileTree.ts";
import { GitLineTotals } from "./GitLineStats.tsx";

export function ReviewFileTree({
  root,
  activePath,
  revealId,
  collapsed,
  onToggle,
  onSelect,
}: {
  root: ReviewFolder;
  activePath: string;
  revealId: number;
  collapsed: ReadonlySet<string>;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      current.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [activePath, root, revealId]);
  function entries(parent: ReviewFolder, depth = 0): ReactNode {
    return (
      <>
        {[...parent.folders.values()].map((folder) => {
          const { leaf: child, name } = compactReviewFolder(parent, folder);
          const isOpen = !collapsed.has(child.path);
          return (
            <div key={"dir:" + child.path}>
              <NavigationRow
                layout="tree"
                aria-label={name}
                aria-expanded={isOpen}
                data-hint={child.path}
                onClick={() => onToggle(child.path)}
              >
                <ChevronRightIcon
                  aria-hidden="true"
                  className={
                    "ui-icon-14 shrink-0 text-ink-mute " +
                    treeChevronClass +
                    (isOpen ? " rotate-90" : "")
                  }
                />
                <FileEntryLabel
                  name={name}
                  wrap
                  folder={isOpen ? "open" : "closed"}
                />
              </NavigationRow>
              <TreeBranch open={isOpen}>
                <div
                  className={
                    depth < 4
                      ? "ml-3 border-l border-line pl-1"
                      : "border-l border-line"
                  }
                >
                  {entries(child, depth + 1)}
                </div>
              </TreeBranch>
            </div>
          );
        })}
        {parent.files.map((file) => {
          const path = file.filename;
          const isActive = path === activePath;
          return (
            <NavigationRow
              key={path}
              ref={isActive ? current : undefined}
              layout="tree"
              className="flex-wrap [&>span:first-child]:min-w-[min(100%,6rem)]"
              aria-current={isActive ? "true" : undefined}
              aria-label={path}
              data-hint={
                file.previous_filename
                  ? file.previous_filename + " → " + path
                  : path
              }
              onClick={() => onSelect(path)}
            >
              <FileEntryLabel name={pathName(path)} wrap />
              {(file.additions > 0 || file.deletions > 0) && (
                <span className="ml-auto shrink-0 text-ui-caption">
                  <GitLineTotals
                    added={file.additions}
                    removed={file.deletions}
                  />
                </span>
              )}
            </NavigationRow>
          );
        })}
      </>
    );
  }
  return (
    <div
      className="min-h-0 flex-1 overflow-auto p-1.5"
      onKeyDown={(event) => {
        if (
          !(event.target instanceof HTMLButtonElement) ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey
        )
          return;
        const row = event.target;
        const rows = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
        ].filter((button) => !button.closest("[inert]"));
        const index = rows.indexOf(row);
        const expanded = row.getAttribute("aria-expanded");
        let next: HTMLButtonElement | undefined;
        switch (event.key) {
          case "Home":
            next = rows[0];
            break;
          case "End":
            next = rows.at(-1);
            break;
          case "ArrowDown":
            next = rows[index + 1];
            break;
          case "ArrowUp":
            next = rows[index - 1];
            break;
          case "ArrowRight":
            if (expanded === "false") row.click();
            else if (expanded === "true") next = rows[index + 1];
            break;
          case "ArrowLeft":
            if (expanded === "true") row.click();
            else {
              const parent =
                row.closest(".tree-branch")?.previousElementSibling;
              if (parent instanceof HTMLButtonElement) next = parent;
            }
            break;
          default:
            return;
        }
        event.preventDefault();
        next?.focus();
      }}
    >
      {entries(root)}
    </div>
  );
}
