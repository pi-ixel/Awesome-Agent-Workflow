import { useEffect, useState, useRef } from "react";
import { redactText } from "../../../shared/logging/logPrivacy.ts";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import type { AgentsService } from "../service.ts";
import type { AgentExecutableConfiguration } from "../types.ts";

type Preference = NonNullable<AgentExecutableConfiguration["runtime"]>;
type Mode = Preference["value"];

export function RuntimePreference({
  service,
  agentId,
  toolPaths,
  preference,
  disabled,
}: {
  readonly service: AgentsService;
  readonly agentId: string;
  readonly toolPaths: object;
  readonly preference: Preference;
  readonly disabled: boolean;
}) {
  const [pending, setPending] = useState<Mode | null>(null);
  const [status, setStatus] = useState<{
    error?: boolean;
    text: string;
  } | null>(null);
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  const probe = async (mode: Mode, save: boolean) => {
    if (disabled || pending || (save && mode === preference.value)) return;
    const request = ++serial.current;
    const initialPath = service.executableConfiguration(agentId)?.value;
    setPending(mode);
    setStatus(null);
    try {
      let text: string;
      if (mode === "sdk") {
        const adapter = service.resolve(agentId);
        if (!adapter || !service.probeRuntime)
          throw new Error("当前环境没有可用的 SDK 探测服务");
        const version = await service.probeRuntime(adapter, toolPaths, "sdk");
        text = version ? "SDK 可用 · " + redactText(version) : "SDK 可用";
      } else {
        const result = await service.testConnection(agentId, toolPaths);
        if (!result.ok) throw new Error(result.message);
        text = redactText(result.message);
      }
      if (request !== serial.current) return;
      const current = service.executableConfiguration(agentId);
      if (
        current?.value !== initialPath ||
        current?.runtime?.value !== preference.value
      )
        throw new Error("设置已变化，请重新检测");
      if (save) preference.save(mode);
      setStatus({ text });
    } catch (error) {
      if (request === serial.current)
        setStatus({
          error: true,
          text: redactText(
            error instanceof Error ? error.message : String(error),
          ),
        });
    } finally {
      if (request === serial.current) setPending(null);
    }
  };
  const needsRestart = preference.initial !== preference.value;
  return (
    <div className="min-w-0 space-y-1.5 border-b border-line pb-3 @min-[560px]/settings:col-span-3">
      <fieldset
        disabled={disabled || !!pending}
        className="flex min-w-0 flex-wrap items-center gap-2"
      >
        <span className="mr-1 text-ui-caption text-ink-mute">接入方式</span>
        <SegmentedControl<Mode>
          groupLabel="接入方式"
          value={preference.value}
          options={[
            { value: "acp", label: "ACP" },
            { value: "sdk", label: "SDK" },
          ]}
          onChange={(mode) => void probe(mode, true)}
        />
        <ActionButton
          tone="secondary"
          type="button"
          className="ml-auto shrink-0 px-3 py-1.5 text-sm"
          onClick={() => void probe("sdk", false)}
        >
          检测 SDK
        </ActionButton>
      </fieldset>
      <p className="text-ui-caption leading-relaxed text-ink-faint">
        切换前会自动检测。SDK 暂不支持远程项目、关联目录和会话级 MCP。
      </p>
      {pending ? (
        <p
          role="status"
          className="flex items-center gap-1.5 text-ui-caption text-ink-mute"
        >
          <Spinner className="ui-icon-12" />
          正在检测 {pending.toUpperCase()}…
        </p>
      ) : status ? (
        <p
          role={status.error ? "alert" : "status"}
          className={`break-words text-ui-caption ${status.error ? "text-danger-ink" : "text-ok-ink"}`}
        >
          {status.text}
        </p>
      ) : null}
      {needsRestart && (
        <p role="status" className="text-ui-caption text-warn-ink">
          重启应用后启用 {preference.value.toUpperCase()}，当前仍使用{" "}
          {preference.initial.toUpperCase()}。
        </p>
      )}
    </div>
  );
}
