/** 新建时加一条定时：还没存，只记下名称、什么时候、要做什么。 */
import { useState } from "react";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { ModalShell } from "../../../../shared/ui/ModalShell.tsx";
import { ActionButton, Listbox } from "../../../../shared/ui/controls.tsx";
import { XIcon } from "../../../../shared/ui/icons.tsx";
import {
  settingsInputClass,
  settingsTextareaClass,
} from "../../../../shared/ui/inputStyles.ts";
import type { TaskSchedule } from "../../../scheduledTasks/service.ts";
import type { DraftTimer } from "../../bots/advisor.ts";
import { Field } from "../settings/SkillDialog.tsx";

const workdays = [1, 2, 3, 4, 5];
const names = "日一二三四五六";
const repeats: readonly {
  readonly value: string;
  readonly label: string;
  /** 空的是每天。 */
  readonly days: readonly number[];
}[] = [
  { value: "daily", label: "每天", days: [] },
  { value: "workdays", label: "工作日", days: workdays },
  ...[1, 2, 3, 4, 5, 6, 0].map((day) => ({
    value: `day-${day}`,
    label: `每周${names[day]}`,
    days: [day],
  })),
];
const daysOf = (schedule: TaskSchedule) =>
  schedule.kind === "weekly" ? schedule.weekdays : [];
const isSame = (a: readonly number[], b: readonly number[]) =>
  [...a].sort().join() === [...b].sort().join();

export const blankTimer = (): DraftTimer => ({
  id: `t-${Date.now().toString(36)}`,
  name: "",
  prompt: "",
  schedule: {
    kind: "weekly",
    time: "09:00",
    timeZone: "local",
    weekdays: workdays,
  },
});

export function TimerDialog({
  timer,
  onSave,
  onClose,
}: {
  readonly timer: DraftTimer;
  readonly onSave: (timer: DraftTimer) => void;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState(timer.name);
  const [prompt, setPrompt] = useState(timer.prompt);
  const [time, setTime] = useState(timer.schedule.time);
  const [days, setDays] = useState(daysOf(timer.schedule));
  // 建议的可能是一周里的某几天，照样列出来。
  const known = repeats.find((item) => isSame(item.days, days));
  const options = known
    ? repeats
    : [
        ...repeats,
        {
          value: "own",
          label: `每周${days.map((day) => names[day]).join("、")}`,
          days,
        },
      ];
  const isReady = prompt.trim() !== "" && time !== "";
  return (
    <ModalShell label="定时任务" size="form" onDismiss={onClose}>
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          onSave({
            id: timer.id,
            name: name.trim() || prompt.trim().slice(0, 12),
            prompt: prompt.trim(),
            schedule: days.length
              ? { kind: "weekly", time, timeZone: "local", weekdays: days }
              : { kind: "daily", time, timeZone: "local" },
          });
          onClose();
        }}
      >
        <header className="flex shrink-0 items-center gap-2 px-6 pt-5 pb-3">
          <h2 className="min-w-0 flex-1 text-ui-lg font-semibold text-ink">
            定时任务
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
          <Field label="名称">
            {(id) => (
              <input
                id={id}
                value={name}
                onChange={(event) => setName(event.target.value)}
                className={settingsInputClass}
              />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="重复">
              {() => (
                <Listbox
                  label="重复"
                  fullWidth
                  className="min-h-8 py-1 text-ui-base"
                  value={known?.value ?? "own"}
                  options={options}
                  onChange={(value) =>
                    setDays(
                      options.find((item) => item.value === value)?.days ?? [],
                    )
                  }
                />
              )}
            </Field>
            <Field label="时间">
              {(id) => (
                <input
                  id={id}
                  type="time"
                  value={time}
                  onChange={(event) => setTime(event.target.value)}
                  className={settingsInputClass}
                />
              )}
            </Field>
          </div>
          <Field label="要做什么">
            {(id) => (
              <textarea
                id={id}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                className={`${settingsTextareaClass} min-h-24 resize-none!`}
              />
            )}
          </Field>
        </div>
        <footer className="flex shrink-0 justify-end px-6 pt-3 pb-5">
          <ActionButton
            type="submit"
            tone="primary"
            size="dialog"
            disabled={!isReady}
          >
            保存
          </ActionButton>
        </footer>
      </form>
    </ModalShell>
  );
}
