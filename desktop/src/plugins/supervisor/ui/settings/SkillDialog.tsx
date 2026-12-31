/** 看和改一份工作方法（和 Agent 自己的技能不是一回事）：预置的改过之后留着自己那份，随时能恢复。 */
import { useId, useState, type ReactNode } from "react";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { ModalShell } from "../../../../shared/ui/ModalShell.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { UndoIcon, XIcon } from "../../../../shared/ui/icons.tsx";
import {
  settingsInputClass,
  settingsTextareaClass,
} from "../../../../shared/ui/inputStyles.ts";
import { presetText, skillText } from "../../bots/library.ts";
import { newSkillId, type BotSkill, type SkillText } from "../../bots/model.ts";

/** 还没写内容的一份。 */
export const blankSkill = (): BotSkill => ({
  id: newSkillId(),
  isOn: true,
  own: { name: "", use: "", text: "" },
});

const isSame = (a: SkillText, b: SkillText) =>
  a.name === b.name && a.use === b.use && a.text === b.text;

export function SkillDialog({
  skill,
  noun = "工作方法",
  isStep = false,
  note,
  onSave,
  onClose,
}: {
  readonly skill: BotSkill;
  /** 新建时标题里叫它什么。 */
  readonly noun?: string;
  /** 固定的一步：名称和时机是定好的，只改做法。 */
  readonly isStep?: boolean;
  /** 写在做法下面的一句说明。 */
  readonly note?: string;
  readonly onSave: (skill: BotSkill) => void;
  readonly onClose: () => void;
}) {
  const preset = presetText(skill.id);
  const written = skillText(skill) ?? { name: "", use: "", text: "" };
  const saved =
    isStep && preset
      ? { ...written, name: preset.name, use: preset.use }
      : written;
  const title = saved.name || `新建${noun}`;
  const [draft, setDraft] = useState(saved);
  const isChanged = !isSame(draft, saved);
  const change = (patch: Partial<SkillText>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const save = () => {
    const own: SkillText = {
      name: draft.name.trim(),
      use: draft.use.trim(),
      text: draft.text.trim(),
    };
    // 改回原样的就不算改过，继续跟着应用更新。
    onSave({
      id: skill.id,
      isOn: skill.isOn,
      ...(preset && isSame(own, preset) ? {} : { own }),
    });
    onClose();
  };
  return (
    <ModalShell
      label={title}
      size="form"
      // 写了一半的不因为点到外面就没了。
      dismissOnBackdrop={!isChanged}
      onDismiss={onClose}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <header className="flex shrink-0 items-center gap-2 px-6 pt-5 pb-3">
          <h2 className="min-w-0 flex-1 text-ui-lg font-semibold text-ink">
            {title}
          </h2>
          <IconButton
            iconSize="dialog"
            aria-label="关闭"
            data-hint="关闭"
            onClick={onClose}
          >
            <XIcon className="ui-icon-16" />
          </IconButton>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-1">
          {!isStep && (
            <div className="grid grid-cols-[10rem_1fr] gap-3">
              <Field label="名称">
                {(id) => (
                  <input
                    id={id}
                    required
                    value={draft.name}
                    onChange={(event) => change({ name: event.target.value })}
                    className={settingsInputClass}
                  />
                )}
              </Field>
              <Field label="适用时机">
                {(id) => (
                  <input
                    id={id}
                    value={draft.use}
                    placeholder="例如：动笔之前"
                    onChange={(event) => change({ use: event.target.value })}
                    className={settingsInputClass}
                  />
                )}
              </Field>
            </div>
          )}
          <Field label="具体做法">
            {(id) => (
              <textarea
                id={id}
                required
                value={draft.text}
                onChange={(event) => change({ text: event.target.value })}
                className={`${settingsTextareaClass} min-h-72 resize-none!`}
              />
            )}
          </Field>
          {note && (
            <p className="text-ui-sm leading-relaxed text-ink-mute">{note}</p>
          )}
        </div>
        <footer className="flex shrink-0 items-center gap-2 px-6 pt-3 pb-5">
          {preset && !isSame(draft, preset) && (
            <ActionButton
              tone="ghost"
              size="dialog"
              leadingIcon={<UndoIcon className="ui-icon-14" />}
              onClick={() => setDraft(preset)}
            >
              恢复预置
            </ActionButton>
          )}
          <ActionButton
            type="submit"
            tone="primary"
            size="dialog"
            className="ml-auto"
            disabled={!draft.name.trim() || !draft.text.trim()}
          >
            保存
          </ActionButton>
        </footer>
      </form>
    </ModalShell>
  );
}

export function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ui-sm text-ink-mute">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
