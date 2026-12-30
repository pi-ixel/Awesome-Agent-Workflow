import { useCallback, useEffect, useId, useState } from "react";
import { settingsInputClass } from "../../../shared/ui/inputStyles.ts";
import { ActionButton, ToggleSwitch } from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { CircleHelpIcon } from "../../../shared/ui/icons.tsx";
import type { DeskPilotStatus } from "../../host/service.ts";
import type { DeskPilotService } from "../service.ts";

function SettingsHelp({
  label,
  description,
}: {
  readonly label: string;
  readonly description: string;
}) {
  const descriptionId = useId();
  return (
    <>
      <IconButton
        iconSize="compact"
        type="button"
        {...hintTooltipProps(description)}
        aria-label={label}
        aria-describedby={descriptionId}
        className="inline-flex shrink-0 items-center justify-center rounded-control text-ink-mute hover:bg-surface-hover hover:text-ink"
      >
        <CircleHelpIcon aria-hidden="true" className="ui-icon-14" />
      </IconButton>
      <span id={descriptionId} className="sr-only">
        {description}
      </span>
    </>
  );
}

function AllowedAppsInput({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <input
      aria-label="应用标识"
      className={`${settingsInputClass} flex-1`}
      placeholder="例如 calculatorapp.exe 或打包应用 AppID"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function DeskPilotSettings({
  service,
}: {
  readonly service: DeskPilotService;
}) {
  const [enabled, setEnabled] = useState(service.isEnabled());
  const [snapshot, setSnapshot] = useState<DeskPilotStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [confirmCleanup, setConfirmCleanup] = useState("");
  const [allowedApps, setAllowedApps] = useState<readonly string[]>([]);
  const [newApp, setNewApp] = useState("");
  const refresh = useCallback(async () => {
    const [status, apps] = await Promise.all([
      service.status(),
      service.listAllowedApps(),
    ]);
    setSnapshot(status);
    setAllowedApps(apps);
  }, [service]);
  useEffect(() => {
    let active = true;
    void Promise.all([service.status(), service.listAllowedApps()])
      .then(([status, apps]) => {
        if (active) {
          setSnapshot(status);
          setAllowedApps(apps);
        }
      })
      .catch((error: unknown) => {
        if (active) setMessage(String(error));
      });
    return () => {
      active = false;
    };
  }, [service]);

  async function run(action: () => Promise<void>) {
    setPending(true);
    setMessage("");
    try {
      await action();
      await refresh();
    } catch (error) {
      setMessage(String(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      className="flex flex-col gap-5"
      aria-label="DeskPilot 桌面自动化设置"
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5">
            <h2 className="text-ui-base font-medium">内置 DeskPilot</h2>
            <SettingsHelp
              label="Computer Use 功能说明"
              description="Computer Use 由内置 DeskPilot 提供，让 Agent 按你的授权使用 Windows 桌面、UIA 和共管浏览器。桌面总授权、逐应用权限和阶段接管统一进入 AAW 审批体系。"
            />
          </div>
          <p className="mt-1 text-ui-sm text-muted">
            为 ACP 会话提供 Windows 桌面、UIA 和共管浏览器能力。
          </p>
        </div>
        <ToggleSwitch
          checked={enabled}
          pending={pending}
          label="启用 DeskPilot 桌面自动化"
          onChange={(next) => {
            void run(async () => {
              await service.setEnabled(next);
              setEnabled(next);
            });
          }}
        />
      </div>
      <div className="rounded-control border border-border p-4">
        <h3 className="text-ui-sm font-medium">始终允许的应用</h3>
        <p className="mt-1 text-ui-sm text-muted">
          仅免除对应应用的常规审批；L3 高风险动作和阶段物理接管仍需单独确认。
        </p>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const process = newApp.trim();
            if (!process) return;
            void run(async () => {
              await service.addAllowedApp(process);
              setNewApp("");
            });
          }}
        >
          <AllowedAppsInput value={newApp} onChange={setNewApp} />
          <ActionButton
            tone="secondary"
            size="compact"
            type="submit"
            disabled={pending || !newApp.trim()}
          >
            添加应用
          </ActionButton>
        </form>
        <div className="mt-3 flex flex-col gap-2">
          {allowedApps.map((app) => (
            <div
              key={app}
              className="flex items-center justify-between gap-3 rounded-control bg-surface-secondary px-3 py-2"
            >
              <span className="break-all text-ui-sm text-ink">{app}</span>
              <ActionButton
                tone="secondary"
                size="compact"
                type="button"
                aria-label={`删除 ${app}`}
                disabled={pending}
                onClick={() => void run(() => service.removeAllowedApp(app))}
              >
                删除
              </ActionButton>
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-control border border-border p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <h3 className="text-ui-sm font-medium">授权与审计</h3>
            <SettingsHelp
              label="授权与审计说明"
              description={
                "上方会话数是已注册会话数，下方仅列出仍持有桌面总授权的会话。\n" +
                "撤销授权：取消该会话的桌面总授权并暂停正在进行的接管，不删除始终允许的应用。\n" +
                "导出审计：导出该会话的工具调用及结果记录。\n" +
                "清理审计：二次确认后，永久删除该会话的原始及已导出审计记录，不影响其他会话。"
              }
            />
          </div>
          <ActionButton
            tone="secondary"
            size="compact"
            type="button"
            className="text-ui-sm text-ink-mute"
            disabled={pending}
            onClick={() => void run(refresh)}
          >
            刷新状态
          </ActionButton>
        </div>
        <p className="mt-2 text-ui-sm text-muted">
          {snapshot
            ? `执行服务${snapshot.running ? "运行中" : "已停止"}，${snapshot.sessions} 个会话`
            : "当前环境未启动原生执行服务"}
        </p>
        <div className="mt-3 flex flex-col gap-3">
          {(snapshot?.authorized_sessions ?? []).map((sessionId) => (
            <div
              key={sessionId}
              className="rounded-control bg-surface-secondary p-3"
            >
              <div className="break-all text-ui-xs text-muted">
                会话 {sessionId}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <ActionButton
                  tone="secondary"
                  size="compact"
                  type="button"
                  className="rounded-control border border-border px-2 py-1 text-ui-xs"
                  disabled={pending}
                  onClick={() =>
                    void run(async () => {
                      setMessage(
                        `审计已导出：${await service.exportAudit(sessionId)}`,
                      );
                    })
                  }
                >
                  导出审计
                </ActionButton>
                <ActionButton
                  tone="secondary"
                  size="compact"
                  type="button"
                  className="rounded-control border border-border px-2 py-1 text-ui-xs"
                  disabled={pending}
                  onClick={() => void run(() => service.revoke(sessionId))}
                >
                  撤销授权
                </ActionButton>
                <ActionButton
                  tone="secondary"
                  size="compact"
                  type="button"
                  className="rounded-control border border-border px-2 py-1 text-ui-xs"
                  disabled={pending}
                  onClick={() => {
                    if (confirmCleanup !== sessionId) {
                      setConfirmCleanup(sessionId);
                      return;
                    }
                    setConfirmCleanup("");
                    void run(() => service.cleanupAudit(sessionId));
                  }}
                >
                  {confirmCleanup === sessionId ? "确认清理该会话" : "清理审计"}
                </ActionButton>
              </div>
            </div>
          ))}
        </div>
        {message && (
          <p className="mt-3 break-all text-ui-sm text-muted" role="status">
            {message}
          </p>
        )}
      </div>
    </section>
  );
}
