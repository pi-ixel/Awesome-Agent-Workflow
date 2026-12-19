import { useState } from "react";
import { ContextMenu } from "./ContextMenu.tsx";
import { ChevronDownIcon, GitBranchIcon } from "./icons.tsx";
import { ActionButton } from "./controls.tsx";

// 过滤文本只用于搜索，提交值只能来自远端返回的分支。
export function BranchSelect({
  value,
  options,
  onChange,
  label,
  placeholder,
  disabled,
  load,
  empty,
  loading,
  side = "bottom",
}: {
  value: string;
  options: readonly string[];
  onChange: (branch: string) => void;
  label: string;
  placeholder: string;
  disabled?: boolean;
  load?: () => void;
  empty?: string;
  loading?: boolean;
  side?: "top" | "bottom";
}) {
  const [anchor, show] = useState<HTMLElement>();
  const rect = anchor?.getBoundingClientRect();
  return (
    <>
      <ActionButton
        type="button"
        tone="secondary"
        aria-label={label}
        aria-expanded={!!anchor}
        disabled={disabled}
        align="start"
        leadingIcon={<GitBranchIcon className="ui-icon-14 shrink-0" />}
        trailingIcon={
          <ChevronDownIcon className="ml-auto ui-icon-12 shrink-0" />
        }
        size="field"
        labelOverflow="truncate"
        aria-haspopup="dialog"
        onClick={(e) => {
          if (anchor) {
            show(undefined);
            return;
          }
          show(e.currentTarget);
          load?.();
        }}
      >
        {value || placeholder}
      </ActionButton>
      {anchor && rect && !disabled && (
        <ContextMenu
          label={label}
          trigger={anchor}
          variant="field"
          header={
            loading && (
              <div className="px-2 py-1 text-ui-sm text-ink-mute" role="status">
                正在读取远程分支…
              </div>
            )
          }
          closing={false}
          placement={{
            x: rect.right,
            y: rect.bottom + 4,
            side,
            align: "end",
          }}
          onDismiss={() => show(undefined)}
          search={{
            label: "搜索远程分支",
            emptyLabel: empty || "暂无分支",
            noMatchesLabel: "没有匹配的分支",
          }}
          entries={options.map((name) => ({
            id: "branch:" + name,
            label: name || placeholder,
            radio: true,
            isLabelSingleLine: true,
            selected: value === name,
            onSelect: () => {
              onChange(name);
              show(undefined);
            },
          }))}
        />
      )}
    </>
  );
}
