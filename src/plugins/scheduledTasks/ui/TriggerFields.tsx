/** 触发方式的填空项：新建弹窗和任务页共用。 */
import { useEffect, useId, useState, type ReactNode } from "react";
import type { EventTrigger, TriggerRow } from "../../../contracts/taskTriggers/types.ts";
import { Checkbox, Listbox } from "../../../shared/ui/controls.tsx";
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { FileTreeIcon } from "../../../shared/ui/icons.tsx";
import { fieldSurfaceClass, SettingRow, settingsInputClass, settingsTextareaClass } from "../../../shared/ui/SettingsPageParts.tsx";
import { intervalText } from "../events/trigger.ts";
import type { TaskSchedule } from "../scheduler/schedule.ts";

export const timing = { once: "一次", daily: "每天", weekly: "每周" };
const intervals = [1, 5, 10, 30, 60, 180, 720, 1440];
const inlineField = `${fieldSurfaceClass} min-h-8 max-w-full px-2 text-right text-ui-sm`;

export function Field({ label, hint, children }: { readonly label: string; readonly hint?: string; readonly children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <div className="text-ui-sm text-ink-soft">
        <label htmlFor={id}>{label}</label>
        {hint && <span className="ml-2 text-ink-mute">{hint}</span>}
      </div>
      {children(id)}
    </div>
  );
}

export function ScheduleFields({ schedule, onChange }: { readonly schedule: TaskSchedule; readonly onChange: (schedule: TaskSchedule) => void }) {
  const dateId = useId();
  const times = Array.from(new Set([...Array.from({ length: 96 }, (_, index) =>
    `${String(Math.floor(index / 4)).padStart(2, "0")}:${String(index % 4 * 15).padStart(2, "0")}`), schedule.time])).sort();
  return (
    <div className="divide-y divide-line rounded-panel border border-line">
      <SettingRow density="compact" label="重复">
        <Listbox label="重复" appearance="quiet" value={schedule.kind}
          options={Object.entries(timing).map(([value, label]) => ({ value, label }))}
          onChange={(kind) => {
            const { time, timeZone } = schedule;
            if (kind === "once") onChange({ kind, time, timeZone, date: "" });
            else if (kind === "weekly") onChange({ kind, time, timeZone, weekdays: [1] });
            else onChange({ kind: "daily", time, timeZone });
          }} />
      </SettingRow>
      <SettingRow density="compact" label="时间">
        <Listbox label="时间" appearance="quiet" showSelectionMark value={schedule.time}
          options={times.map((value) => ({ value, label: value }))}
          onChange={(time) => onChange({ ...schedule, time })} />
      </SettingRow>
      {schedule.kind === "once" && <SettingRow density="compact" label="日期" htmlFor={dateId}>
        <input id={dateId} type="date" className={inlineField} required value={schedule.date}
          onChange={(event) => onChange({ ...schedule, date: event.currentTarget.value })} />
      </SettingRow>}
      {schedule.kind === "weekly" && <SettingRow density="compact" label="星期">
        <div role="group" aria-label="星期" className="flex flex-wrap justify-end gap-1">
          {["日", "一", "二", "三", "四", "五", "六"].map((day, index) => (
            <Checkbox
              key={day}
              appearance="pill"
              accessibleName={`星期${day}`}
              label={day}
              checked={schedule.weekdays.includes(index)}
              onChange={(checked) => onChange({ ...schedule, weekdays: checked
                ? [...schedule.weekdays, index] : schedule.weekdays.filter((value) => value !== index) })}
            />
          ))}
        </div>
      </SettingRow>}
    </div>
  );
}

export function EventFields({ trigger, onChange, header, onHeaderChange, readProgram, pickFolder, isWriting }: {
  readonly trigger: EventTrigger;
  readonly onChange: (trigger: EventTrigger) => void;
  /** 重新填写的请求头；没动过时为 undefined。 */
  readonly header: string | undefined;
  readonly onHeaderChange: (header: string) => void;
  readonly readProgram: () => Promise<string>;
  readonly pickFolder?: () => Promise<string | null>;
  readonly isWriting?: boolean;
}) {
  const interval = "minutes" in trigger && (
    <Field label="多久一次">{() => (
      <Listbox label="多久一次" fullWidth className="min-h-8 text-ui-sm" disabled={isWriting} value={String(trigger.minutes)}
        options={[...new Set([...(trigger.kind === "script" ? [0] : []), ...intervals, trigger.minutes])]
          .sort((a, b) => a - b).map((value) => ({ value: String(value), label: intervalText(value) }))}
        onChange={(value) => onChange({ ...trigger, minutes: Number(value) })} />
    )}</Field>
  );
  const key = "key" in trigger && (
    <Field label="用哪个字段区分新旧">{(id) => (
      <input id={id} className={`${settingsInputClass} font-mono`} value={trigger.key} placeholder="id" spellCheck={false}
        onChange={(event) => onChange({ ...trigger, key: event.target.value.trim() })} />
    )}</Field>
  );
  switch (trigger.kind) {
    case "http": return <>
      <Field label="请求地址" hint="返回 JSON 列表">{(id) => (
        <input id={id} className={`${settingsInputClass} font-mono`} value={trigger.url} spellCheck={false}
          placeholder="https://tickets.example.com/api/tickets?status=open"
          onChange={(event) => onChange({ ...trigger, url: event.target.value.trim() })} />
      )}</Field>
      <Field label="请求头" hint="需要登录时填，加密保存">{(id) => (
        <input id={id} className={`${settingsInputClass} font-mono`} value={header ?? ""} spellCheck={false} autoComplete="off"
          placeholder={trigger.hasHeader && header === undefined ? "已保存，重新填写会替换" : "Authorization: Bearer …"}
          onChange={(event) => onHeaderChange(event.target.value)} />
      )}</Field>
      <div className="grid grid-cols-2 gap-3">{interval}{key}</div>
    </>;
    case "command": return <>
      <Field label="命令" hint="输出 JSON 列表">{(id) => (
        <textarea id={id} rows={2} className={`${settingsTextareaClass} font-mono`} value={trigger.command} spellCheck={false}
          placeholder="gh issue list --json number,title,url"
          onChange={(event) => onChange({ ...trigger, command: event.target.value.replace(/[\r\n]+/g, " ") })} />
      )}</Field>
      <div className="grid grid-cols-2 gap-3">{interval}{key}</div>
    </>;
    case "call": return <>
      <Field label="名称" hint="字母、数字、- 和 _">{(id) => (
        <input id={id} className={`${settingsInputClass} font-mono`} value={trigger.name} placeholder="build-failed" spellCheck={false}
          onChange={(event) => onChange({ kind: "call", name: event.target.value.trim() })} />
      )}</Field>
      <CallExample name={trigger.name} readProgram={readProgram} />
    </>;
    case "folder": return (
      <div className="grid grid-cols-2 gap-3">
        <Field label="文件夹">{(id) => (
          <div className="flex items-center gap-1">
            <input id={id} className={`${settingsInputClass} min-w-0 flex-1 font-mono`} value={trigger.folder} placeholder="C:\对账" spellCheck={false}
              onChange={(event) => onChange({ ...trigger, folder: event.target.value })} />
            {pickFolder && <IconButton iconSize="dialog" aria-label="选择文件夹" data-hint="选择文件夹"
              onClick={() => void pickFolder().then((folder) => { if (folder) onChange({ ...trigger, folder }); }).catch(() => {})}>
              <FileTreeIcon className="ui-icon-16" />
            </IconButton>}
          </div>
        )}</Field>
        <Field label="文件名" hint="* 代表任意内容">{(id) => (
          <input id={id} className={`${settingsInputClass} font-mono`} value={trigger.pattern} placeholder="*对账*.xlsx" spellCheck={false}
            onChange={(event) => onChange({ ...trigger, pattern: event.target.value })} />
        )}</Field>
      </div>
    );
    case "script": return <>
      <Field label="脚本" hint="每行输出一条 JSON：id、title、data">{(id) => (
        <textarea id={id} rows={12} spellCheck={false} wrap="off" readOnly={isWriting} className={`${settingsTextareaClass} font-mono`}
          value={trigger.script} placeholder={isWriting ? "AI 正在写…" : "还没有脚本"}
          onChange={(event) => onChange({ ...trigger, script: event.target.value })} />
      )}</Field>
      <div className="grid grid-cols-2 gap-3">{interval}</div>
    </>;
  }
}

function CallExample({ name, readProgram }: { readonly name: string; readonly readProgram: () => Promise<string> }) {
  const [program, setProgram] = useState("aaw");
  useEffect(() => {
    let isActive = true;
    void readProgram().then((path) => { if (isActive) setProgram(path); }).catch(() => {});
    return () => { isActive = false; };
  }, [readProgram]);
  const command = `${program} trigger ${name || "名称"} --title "发生了什么" --data "交给 Agent 的内容"`;
  return (
    <div className="grid gap-1.5">
      <span className="text-ui-sm text-ink-soft">对方运行这条命令</span>
      <div className="flex items-start gap-2 rounded-control bg-raised px-2.5 py-1.5">
        <code className="min-w-0 flex-1 wrap-anywhere font-mono text-ui-sm text-ink">{command}</code>
        <CopyButton getText={() => command} label="复制命令" iconOnly />
      </div>
    </div>
  );
}

export function TriggerRows({ rows }: { readonly rows: readonly TriggerRow[] }) {
  return (
    <ul className="grid gap-1 text-ui-sm">
      {rows.map(({ id, title, isEvent }) => (
        <li key={id} className="flex min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-ink">{title}</span>
          <span className="shrink-0 text-ink-mute">{isEvent ? "已触发" : "启用前已有"}</span>
        </li>
      ))}
    </ul>
  );
}
