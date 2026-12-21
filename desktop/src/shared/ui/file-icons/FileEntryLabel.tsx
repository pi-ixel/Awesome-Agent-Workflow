/**
 * 文件条目的图标和名称。开合、选中及行尾状态由各场景的行容器负责。
 */
import { Fragment } from "react";
import { FolderGlyph } from "../icons.tsx";
import { FileDisplayIcon } from "./fileDisplay.tsx";
import { resolveIconName } from "./fileDisplayHelpers.ts";

export function FileEntryLabel({
  name,
  folder,
  wrap = false,
  nameClassName = "",
}: {
  readonly name: string;
  /** 提供开合状态时使用文件夹图标。 */
  readonly folder?: "open" | "closed";
  /** 窄栏可优先在目录或标识符边界换行，保留完整文件名。 */
  readonly wrap?: boolean;
  readonly nameClassName?: string;
}) {
  const segments = folder
    ? name.split("/")
    : wrap
      ? name.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[_-])/u)
      : [name];
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      {folder ? (
        <FolderGlyph
          isExpanded={folder === "open"}
          className="ui-icon-16 shrink-0 text-ink-mute"
        />
      ) : (
        <FileDisplayIcon
          name={resolveIconName(name)}
          className="ui-icon-16 shrink-0"
        />
      )}
      <span
        data-file-entry-name=""
        className={`min-w-0 flex-1 ${wrap ? "wrap-anywhere" : "truncate"} ${nameClassName}`}
      >
        {segments.map((segment, index) => (
          <Fragment key={`${segment}-${index}`}>
            {folder && index > 0 && (
              <span className="mx-0.5 text-ink-subtlest">/</span>
            )}
            {wrap && index > 0 && <wbr />}
            {segment}
          </Fragment>
        ))}
      </span>
    </span>
  );
}
