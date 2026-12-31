/** 设置和新建共用的小零件：小标题、一行、一行文字、加一条、选一项。 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ConfirmIconAction } from "../../../../shared/ui/ConfirmIconAction.tsx";
import { HelpHint } from "../../../../shared/ui/HelpHint.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { useAnchoredPopover } from "../../../../shared/ui/controls/useAnchoredPopover.ts";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import {
  CheckIcon,
  ChevronRightIcon,
  PlusIcon,
  TrashIcon,
} from "../../../../shared/ui/icons.tsx";
import {
  composerFieldClass,
  settingsInputClass,
} from "../../../../shared/ui/inputStyles.ts";
import type { BotEdit } from "../../bots/config.ts";
import type { Bot } from "../../bots/model.ts";

/** 五页都是这样：看的是哪份配置，改的时候交出一条改动。新建时改的是还没存的那份。 */
export interface SectionProps {
  readonly bot: Bot;
  /** 改成了返回 true；没改成时原因已经显示出来，填的还留着。 */
  readonly onEdit: (edit: BotEdit) => Promise<boolean>;
}

/** 行内的操作平时不显示，悬停、聚焦或正在确认时才出来。 */
export const rowActionsClass =
  "flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100";

export function Block({
  title,
  help,
  action,
  children,
}: {
  readonly title: string;
  /** 悬停在问号上才看的说明。 */
  readonly help?: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={title} className="mb-6">
      <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2">
        <h3 className="flex items-center gap-1 text-ui-base font-semibold text-ink">
          {title}
          {help && <HelpHint label={title} description={help} />}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** 名称在左、内容在右的一行。 */
export function Line({
  label,
  isTop = false,
  children,
}: {
  readonly label: string;
  /** 内容有好几行时，名称对着第一行。 */
  readonly isTop?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={`flex gap-3 py-1.5 text-ui-base ${isTop ? "items-start" : "items-center"}`}
    >
      <span
        className={`w-[4.5em] shrink-0 text-ink-mute ${isTop ? "pt-2.5" : ""}`}
      >
        {label}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
    </div>
  );
}

export function Row({
  icon,
  label,
  about,
  children,
}: {
  readonly icon?: ReactNode;
  readonly label: string;
  /** 开着、关着各是什么效果。 */
  readonly about?: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 border-t border-line text-ui-base text-ink first:border-t-0">
      {icon && <span className="flex shrink-0 text-ink-mute">{icon}</span>}
      <span
        className={`flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere] ${about ? "py-2.5" : ""}`}
      >
        {label}
        {about && <span className="text-ui-sm text-ink-mute">{about}</span>}
      </span>
      {children}
    </div>
  );
}

/** 点进去能看、能改的一行：行尾一直有箭头，悬停整行变色；行内操作悬停时出现在箭头前面。 */
export function OpenRow({
  hint,
  actions,
  control,
  className = "",
  onOpen,
  children,
}: {
  readonly hint?: string;
  readonly actions?: ReactNode;
  /** 一直显示在箭头前面的选项，如这一步什么时候做。 */
  readonly control?: ReactNode;
  readonly className?: string;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="relative -ml-2 flex min-w-0 flex-1 rounded-control transition-colors hover:bg-surface-hover">
      <NavigationRow
        layout="compound"
        data-hint={hint}
        className="items-center gap-2 px-2"
        onClick={onOpen}
      >
        <span
          className={`flex min-w-0 flex-1 items-center ${control ? "pr-44" : actions ? "pr-15" : ""} ${className}`}
        >
          {children}
        </span>
        <ChevronRightIcon
          aria-hidden={true}
          className="ui-icon-14 shrink-0 text-ink-mute"
        />
      </NavigationRow>
      {actions && (
        <span className={`${rowActionsClass} absolute inset-y-0 right-7`}>
          {actions}
        </span>
      )}
      {control && (
        <span className="absolute inset-y-0 right-7 flex items-center">
          {control}
        </span>
      )}
    </div>
  );
}

export function RemoveAction({
  label,
  onRemove,
}: {
  readonly label: string;
  readonly onRemove: () => void;
}) {
  const [isConfirming, setConfirming] = useState(false);
  return (
    <ConfirmIconAction
      label="删除"
      confirmLabel={`确认删除 ${label}`}
      icon={<TrashIcon className="ui-icon-14" />}
      confirming={isConfirming}
      setConfirming={setConfirming}
      onConfirm={onRemove}
    />
  );
}

/** 一行文字，写长了自己换行；离开或回车保存，Esc 不改。没存成的留在框里。 */
export function TextLine({
  label,
  value,
  placeholder,
  isRequired = false,
  onSave,
}: {
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  /** 清空等于没改。 */
  readonly isRequired?: boolean;
  readonly onSave: (text: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const isCancelled = useRef(false);
  const leave = () => {
    const next = draft?.trim();
    if (
      isCancelled.current ||
      next === undefined ||
      next === value ||
      (isRequired && !next)
    ) {
      isCancelled.current = false;
      setDraft(null);
      return;
    }
    void onSave(next).then((isSaved) => {
      if (isSaved) setDraft(null);
    });
  };
  return (
    <textarea
      aria-label={label}
      rows={1}
      placeholder={placeholder}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value.replace(/\n/g, " "))}
      onBlur={leave}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.stopPropagation();
          isCancelled.current = true;
          event.currentTarget.blur();
        }
      }}
      className={`${settingsInputClass} field-sizing-content block min-h-9! resize-none py-[7px] leading-[1.45]`}
    />
  );
}

/** 点进来列出预置的，打字会跟着筛，也能写自己的；回车加上，或者点框外的 AddButton。 */
export function PresetInput({
  label,
  placeholder,
  presets = [],
  isAutoFocused = false,
  formId,
  className,
  inputClassName = "",
  onAdd,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly presets?: readonly string[];
  readonly isAutoFocused?: boolean;
  /** 框外的「添加」按它找到这个输入框。 */
  readonly formId: string;
  readonly className: string;
  readonly inputClassName?: string;
  readonly onAdd: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [isOpen, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const shown = presets.filter((text) => text.includes(draft.trim()));
  const isShown = isOpen && shown.length > 0;
  useAnchoredPopover(isShown, box, list, { align: "start" });
  const add = (text: string) => {
    if (!text) return void field.current?.focus();
    onAdd(text);
    setDraft("");
    setActive(-1);
    // 加完就收起，不挡着下面刚加上的；再点一下或接着打字又出来。
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((at) => (at + step + shown.length) % (shown.length || 1));
    } else if (event.key === "Escape") setOpen(false);
  };
  return (
    <form
      ref={box}
      id={formId}
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        add(shown[active] ?? draft.trim());
      }}
    >
      <input
        ref={field}
        role="combobox"
        autoFocus={isAutoFocused}
        aria-label={label}
        aria-expanded={isShown}
        aria-controls={listId}
        aria-activedescendant={
          isShown && active >= 0 ? `${listId}-${active}` : undefined
        }
        placeholder={placeholder}
        autoComplete="off"
        value={draft}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setDraft(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className={`${composerFieldClass} flex-1 ${inputClassName}`}
      />
      {isShown &&
        createPortal(
          <ul
            ref={list}
            id={listId}
            role="listbox"
            popover="manual"
            aria-label="常用"
            className="selection-popup overflow-y-auto rounded-popover border border-line bg-menu p-1 shadow-floating"
          >
            {shown.map((text, index) => (
              <li
                key={text}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                className={`flex min-h-8 cursor-pointer items-center rounded-control px-2.5 text-ui-caption text-ink hover:bg-surface-hover ${index === active ? "bg-surface-hover" : ""}`}
                // 先于输入框失焦，点了才算数。
                onPointerDown={(event) => {
                  event.preventDefault();
                  add(text);
                }}
              >
                {text}
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </form>
  );
}

/** 把输入框里的加上，放在框外。 */
export function AddButton({ formId }: { readonly formId: string }) {
  return (
    <ActionButton
      type="submit"
      form={formId}
      tone="secondary"
      size="dialog"
      className="shrink-0"
    >
      添加
    </ActionButton>
  );
}

/** 单独占一行的「加一条」。 */
export function AddLine({
  label,
  presets,
  isAutoFocused,
  onAdd,
}: {
  readonly label: string;
  readonly presets?: readonly string[];
  readonly isAutoFocused?: boolean;
  readonly onAdd: (text: string) => void;
}) {
  const formId = useId();
  return (
    <div className="mb-1 flex items-center gap-2">
      <PresetInput
        label={label}
        placeholder={label}
        presets={presets}
        isAutoFocused={isAutoFocused}
        formId={formId}
        onAdd={onAdd}
        className="flex min-h-10 min-w-0 flex-1 items-center rounded-popover border border-line-strong bg-surface px-3.5 py-1"
      />
      <AddButton formId={formId} />
    </div>
  );
}

/** 列出来的一项：选中的实一点，没选的虚线，点一下切换。 */
export function Choice({
  text,
  hint,
  isOn,
  isFixed = false,
  onToggle,
}: {
  readonly text: string;
  readonly hint?: string;
  readonly isOn: boolean;
  /** 一直开着，不能关。 */
  readonly isFixed?: boolean;
  readonly onToggle: () => void;
}) {
  const Icon = isOn ? CheckIcon : PlusIcon;
  return (
    <ActionButton
      tone="ghost"
      size="compact"
      aria-pressed={isOn}
      disabled={isFixed}
      data-hint={hint}
      align="start"
      labelOverflow="wrap"
      leadingIcon={
        <Icon
          className={`ui-icon-14 shrink-0 ${isOn ? "text-skill-reference-lilac" : ""}`}
        />
      }
      className={`border disabled:opacity-100! ${
        isOn
          ? "border-skill-reference-lilac/45 bg-skill-reference-lilac/12 text-ink!"
          : "border-dashed border-line-strong"
      }`}
      onClick={onToggle}
    >
      {text}
    </ActionButton>
  );
}

/** 加的那一条提交之后就收起来的输入框，用在标题旁的加号后面。 */
export function useAdding() {
  const [isAdding, setAdding] = useState(false);
  useEffect(() => {
    if (!isAdding) return;
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setAdding(false);
    };
    document.addEventListener("keydown", cancel);
    return () => document.removeEventListener("keydown", cancel);
  }, [isAdding]);
  return [isAdding, setAdding] as const;
}

/** 点了去另一页，或就地展开的一行。 */
export function FoldRow({
  icon: mark,
  label,
  value,
  isOpen,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  /** 不展开也看得到的一句，如有几个。 */
  readonly value?: string;
  /** 不给时是去另一页，不是就地展开。 */
  readonly isOpen?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <div className="border-t border-line">
      <NavigationRow
        layout="compound"
        aria-expanded={isOpen}
        className="min-h-11 w-full items-center gap-3 text-ui-base text-ink"
        onClick={onClick}
      >
        <span className="flex shrink-0 text-ink-mute">{mark}</span>
        <span className="min-w-0 flex-1">{label}</span>
        {value && (
          <span className="shrink-0 text-ui-sm text-ink-mute">{value}</span>
        )}
        <ChevronRightIcon
          className={`ui-icon-14 mr-1 shrink-0 text-ink-mute transition-transform ${isOpen ? "rotate-90" : ""}`}
        />
      </NavigationRow>
    </div>
  );
}

export function Fold({
  icon: mark,
  label,
  value,
  children,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value?: string;
  readonly children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <section aria-label={label}>
      <FoldRow
        icon={mark}
        label={label}
        value={value}
        isOpen={isOpen}
        onClick={() => setOpen(!isOpen)}
      />
      {isOpen && <div className="pb-2 pl-7">{children}</div>}
    </section>
  );
}
