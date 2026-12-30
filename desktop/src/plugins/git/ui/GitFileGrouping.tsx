import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { FileTreeIcon, TaskListIcon } from "../../../shared/ui/icons.tsx";

export function GitFileGrouping({ grouped, toggle }: {
  grouped: boolean;
  toggle: () => void;
}) {
  const label = grouped ? "平铺文件" : "按目录分组";
  return (
    <IconButton
      iconSize="compact"
      aria-label={label}
      data-hint={label}
      onClick={toggle}
    >
      {grouped ? (
        <TaskListIcon className="ui-icon-14" />
      ) : (
        <FileTreeIcon className="ui-icon-14" />
      )}
    </IconButton>
  );
}
