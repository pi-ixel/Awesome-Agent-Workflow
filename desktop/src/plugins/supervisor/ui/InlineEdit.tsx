/** 就地改一句话：回车或点别处保存，Esc 不改。 */
import { useRef, useState } from "react";
import { settingsTextareaClass } from "../../../shared/ui/inputStyles.ts";

export function InlineEdit({
  label,
  value,
  onSave,
  onClose,
}: {
  readonly label: string;
  readonly value: string;
  /** 改了才会调用；清空的也算，由外面决定怎么办。 */
  readonly onSave: (text: string) => void;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const isDone = useRef(false);
  const close = (isSaving: boolean) => {
    if (isDone.current) return;
    isDone.current = true;
    if (isSaving && draft.trim() !== value) onSave(draft.trim());
    onClose();
  };
  return (
    <textarea
      autoFocus
      aria-label={label}
      rows={1}
      value={draft}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value.replace(/\n/g, " "))}
      onBlur={() => close(true)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          close(true);
        } else if (event.key === "Escape") {
          event.stopPropagation();
          close(false);
        }
      }}
      className={`${settingsTextareaClass} field-sizing-content min-h-8! resize-none!`}
    />
  );
}
