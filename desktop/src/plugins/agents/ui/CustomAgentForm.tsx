import { useState, type FormEvent } from "react";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  SettingRow,
  settingsInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { ToggleSwitch } from "../../../shared/ui/controls.tsx";
import { CheckIcon, XIcon } from "../../../shared/ui/icons.tsx";
import type { AgentsService } from "../service.ts";
import type { CustomAgentEntry } from "../configuration/types.ts";

const commandInputClass = `${settingsInputClass} font-mono`;

/** 拼成命令行：程序路径带引号；没填参数时按程序名补上已知的 ACP 参数。 */
function commandLine(
  service: AgentsService,
  programDraft: string,
  argsDraft: string,
): string {
  const program = programDraft.trim().replace(/^"(.*)"$/, "$1");
  if (program.includes('"')) throw new Error("程序路径不能包含引号");
  if (!program) return "";
  const base = (program.split(/[\\/]/).pop() ?? "")
    .replace(/\.(exe|cmd|bat)$/i, "")
    .toLowerCase();
  const known = service.listBuiltins().find(({ id }) => id === base);
  const args =
    argsDraft.trim() ||
    (known?.buildLaunch({ workspacePath: null }).command.slice(1).join(" ") ??
      (base === "opencode" ? "acp" : ""));
  return `"${program}" ${args}`;
}

/** 自定义 Agent 的添加与编辑。 */
export function CustomAgentForm({
  service,
  entry,
  onSaved,
  onCancel,
}: {
  readonly service: AgentsService;
  /** 省略即新增。 */
  readonly entry?: CustomAgentEntry;
  readonly onSaved: () => void;
  readonly onCancel?: () => void;
}) {
  const [name, setName] = useState(entry?.name ?? "");
  const [program, setProgram] = useState(entry?.command[0] ?? "");
  const [args, setArgs] = useState(() =>
    (entry?.command.slice(1) ?? [])
      .map((part) => (/\s/.test(part) ? `"${part}"` : part))
      .join(" "),
  );
  const [canAnswerFreely, setCanAnswerFreely] = useState(
    entry?.supportsCustomAnswers === true,
  );
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    let failure: string | null;
    try {
      const command = commandLine(service, program, args);
      failure = entry
        ? service.updateCustomAgent(entry.id, name, command, canAnswerFreely)
        : service.addCustomAgent(name, command, canAnswerFreely);
    } catch (cause) {
      failure = cause instanceof Error ? cause.message : String(cause);
    }
    setError(failure);
    if (failure === null) onSaved();
  };

  const saveLabel = entry ? "保存修改" : "添加";
  return (
    <form
      aria-label={entry ? "编辑自定义 Agent" : "添加自定义 Agent"}
      onSubmit={submit}
    >
      <SettingRow label="名称">
        <input
          aria-label="自定义 Agent 名称"
          value={name}
          autoFocus={!entry}
          onChange={(event) => setName(event.currentTarget.value)}
          className={settingsInputClass}
        />
      </SettingRow>
      <SettingRow label="程序" desc="命令名或完整路径">
        <input
          aria-label="自定义 Agent 程序或路径"
          placeholder="opencode"
          value={program}
          onChange={(event) => setProgram(event.currentTarget.value)}
          className={commandInputClass}
        />
      </SettingRow>
      <SettingRow label="启动参数">
        <input
          aria-label="自定义 Agent 启动参数"
          placeholder="acp"
          value={args}
          onChange={(event) => setArgs(event.currentTarget.value)}
          className={commandInputClass}
        />
      </SettingRow>
      <SettingRow label="支持自定义回答" desc="提问时能接收自由文本答案">
        <ToggleSwitch
          label="支持自定义回答"
          checked={canAnswerFreely}
          onChange={setCanAnswerFreely}
        />
      </SettingRow>
      <div className="flex items-center justify-end gap-1 border-y border-line px-4 py-2.5">
        {error !== null ? (
          <p role="alert" className="mr-auto text-xs text-danger-ink">
            {error}
          </p>
        ) : null}
        {onCancel ? (
          <IconButton
            iconSize="dialog"
            aria-label="取消"
            data-hint="取消"
            onClick={onCancel}
          >
            <XIcon className="ui-icon-16" />
          </IconButton>
        ) : null}
        <IconButton
          type="submit"
          iconSize="dialog"
          aria-label={saveLabel}
          data-hint={saveLabel}
        >
          <CheckIcon className="ui-icon-16" />
        </IconButton>
      </div>
    </form>
  );
}
