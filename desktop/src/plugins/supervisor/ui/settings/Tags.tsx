/** 一组标签：点文字改名，点叉去掉；后面的输入框加一条，点进去列出预置的，也能写自己的。 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import type { IconProps } from "../../../../shared/ui/UiIcon.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { ShieldCheckIcon, XIcon } from "../../../../shared/ui/icons.tsx";
import { composerFieldClass } from "../../../../shared/ui/inputStyles.ts";
import { iconClass } from "../parts.tsx";
import { AddButton, PresetInput } from "./blocks.tsx";

const tagClass =
  "inline-flex min-h-8 max-w-full items-center rounded-control border bg-base text-ui-caption";

export interface TagItem {
  readonly text: string;
  /** 悬停时看得到的说明，如当时怎么定的。 */
  readonly hint?: string;
}

export function Tags({
  addLabel,
  placeholder = addLabel,
  fixed,
  tags,
  presets,
  iconOf,
  action,
  onAdd,
  onRename,
  onRemove,
}: {
  /** 输入框读出来的名称。 */
  readonly addLabel: string;
  readonly placeholder?: string;
  /** 去不掉的那几类，合成一枚。 */
  readonly fixed?: TagItem;
  readonly tags: readonly TagItem[];
  readonly presets?: readonly string[];
  readonly iconOf?: (text: string) => ComponentType<IconProps>;
  /** 输入框旁边别的加法，如选文件。 */
  readonly action?: ReactNode;
  readonly onAdd: (text: string) => void;
  readonly onRename: (before: string, after: string) => void;
  readonly onRemove: (text: string) => void;
}) {
  const has = (text: string) =>
    fixed?.text.split("、").includes(text) ||
    tags.some((tag) => tag.text === text);
  const formId = useId();
  return (
    <div className="flex w-full items-end gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-popover border border-line-strong bg-surface p-2">
        {fixed && (
          <span
            className={`${tagClass} gap-1.5 border-line px-2.5 text-ink-mute`}
            data-hint={fixed.hint}
          >
            <ShieldCheckIcon className="ui-icon-14 shrink-0" />
            {fixed.text}
          </span>
        )}
        {tags.map((tag) => (
          <Tag
            key={tag.text}
            tag={tag}
            Icon={iconOf?.(tag.text)}
            onRename={(next) => {
              if (next && !has(next)) onRename(tag.text, next);
            }}
            onRemove={() => onRemove(tag.text)}
          />
        ))}
        <span className="flex min-w-36 flex-1 items-center gap-1">
          <PresetInput
            label={addLabel}
            placeholder={placeholder}
            formId={formId}
            presets={presets?.filter((text) => !has(text))}
            onAdd={(text) => {
              if (!has(text)) onAdd(text);
            }}
            className="flex min-w-0 flex-1 items-center gap-1"
            inputClassName="min-h-8 px-1.5 text-ui-caption"
          />
          {action}
        </span>
      </div>
      <span className="flex min-h-12 items-center">
        <AddButton formId={formId} />
      </span>
    </div>
  );
}

function Tag({
  tag: { text, hint },
  Icon,
  onRename,
  onRemove,
}: {
  readonly tag: TagItem;
  readonly Icon?: ComponentType<IconProps>;
  readonly onRename: (text: string) => void;
  readonly onRemove: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [isRemoving, setRemoving] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!isRemoving) return;
    const cancel = (event: PointerEvent | globalThis.KeyboardEvent) => {
      if (
        event instanceof PointerEvent
          ? !box.current?.contains(event.target as Node)
          : event.key === "Escape"
      )
        setRemoving(false);
    };
    document.addEventListener("pointerdown", cancel);
    document.addEventListener("keydown", cancel);
    return () => {
      document.removeEventListener("pointerdown", cancel);
      document.removeEventListener("keydown", cancel);
    };
  }, [isRemoving]);
  if (draft !== null)
    return (
      <span className={`${tagClass} border-line-strong px-2.5`}>
        <input
          autoFocus
          aria-label={`编辑 ${text}`}
          value={draft}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            onRename(draft.trim());
            setDraft(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setDraft(null);
          }}
          className={`${composerFieldClass} field-sizing-content min-w-16`}
        />
      </span>
    );
  return (
    <span
      ref={box}
      role="group"
      aria-label={text}
      className={`${tagClass} border-line-strong text-ink hover:border-ink-ghost`}
    >
      <ActionButton
        tone="ghost"
        size="compact"
        aria-label={`编辑 ${text}`}
        data-hint={hint || "编辑"}
        labelOverflow="truncate"
        leadingIcon={
          Icon && (
            <Icon className="ui-icon-14 shrink-0 text-skill-reference-lilac" />
          )
        }
        className="min-w-0 shrink! text-ink!"
        onClick={() => setDraft(text)}
      >
        {text}
      </ActionButton>
      {isRemoving ? (
        <ActionButton
          tone="danger-solid"
          aria-label={`确认移除 ${text}`}
          className="mr-1 px-2 py-0.5 text-ui-sm"
          onClick={onRemove}
        >
          确认
        </ActionButton>
      ) : (
        <IconButton
          iconSize="compact"
          aria-label={`移除 ${text}`}
          data-hint="移除"
          className={iconClass}
          onClick={() => setRemoving(true)}
        >
          <XIcon className="ui-icon-12" />
        </IconButton>
      )}
    </span>
  );
}
