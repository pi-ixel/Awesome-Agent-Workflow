import { TextLink } from "../../../shared/ui/TextLink.tsx";
import {
  SettingCard,
  SettingRow,
  settingsInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { ActionButton, ToggleSwitch, DangerButton, btnPrimary } from "../../../shared/ui/controls.tsx";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { ArrowDownToLineIcon } from "../../../shared/ui/icons.tsx";
import { ReleaseNotes, UpdateReleaseNotes } from "./UpdateReleaseNotes.tsx";
import { ReleaseHistory } from "./ReleaseHistory.tsx";
import { BrandMark } from "../../../shared/ui/BrandMark.tsx";
import type { UpdatesService } from "../service.ts";
import type { UpdateExit } from "../types.ts";
import "./updateButton.css";

export function UpdateButton({
  updates,
  compact = false,
}: {
  readonly updates: Pick<UpdatesService, "state" | "setDialog" | "openExternal">;
  readonly compact?: boolean;
}) {
  const ready = useStore(updates.state, (s) => s.snapshot?.ready);
  if (!ready) return null;
  return (
    <UpdateReleaseNotes key={ready.version} release={ready} openExternal={updates.openExternal}>
      <ActionButton contentLayout="custom"
        tone="ghost"
        type="button"
        aria-label="更新 Desktop"
        className="update-button inline-flex min-h-[26px] min-w-[30px] shrink-0 items-center justify-center rounded-pill! px-2.5 text-ui-caption font-medium leading-none text-foreground-inverse transition-[filter] hover:brightness-110"
        onClick={() => updates.setDialog(true)}
      >
        <ArrowDownToLineIcon
          className={
            compact
              ? "ui-icon-12 shrink-0"
              : "ui-icon-12 shrink-0 @min-[216px]/sidebar-header:hidden"
          }
        />
        {!compact && (
          <span className="hidden @min-[216px]/sidebar-header:inline">更新</span>
        )}
      </ActionButton>
    </UpdateReleaseNotes>
  );
}

export function UpdateSettings({
  updates,
}: {
  readonly updates: UpdatesService;
}) {
  const snapshot = useStore(updates.state, (s) => s.snapshot);
  const initialization = useStore(updates.state, (s) => s.initialization);
  const checking = useStore(updates.state, (s) => s.checking);
  const [address, setAddress] = useState<string | null>(null);
  const [interval, setInterval] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (!snapshot) {
    return (
      <section aria-label="Desktop 更新设置" className="flex flex-col gap-5">
        <SettingCard label="更新状态">
          <div className="space-y-3 px-4 py-3 text-sm">
            {initialization.phase === "unsupported" ? (
              <p role="status">请在 Desktop 客户端中检查更新。</p>
            ) : initialization.phase === "failed" ? (
              <>
                <p role="alert" className="text-danger-ink">
                  无法读取更新状态。{initialization.error}
                </p>
                <ActionButton
                  tone="secondary"
                  type="button"
                  className="min-h-8 px-3 py-1"
                  onClick={() => void updates.reloadStatus()}
                >
                  重试
                </ActionButton>
              </>
            ) : (
              <p role="status">正在读取更新状态…</p>
            )}
          </div>
          <ReleaseHistory openExternal={updates.openExternal} />
        </SettingCard>
      </section>
    );
  }
  const preferences = snapshot.preferences;
  return (
    <section aria-label="Desktop 更新设置" className="flex flex-col gap-5">
      <SettingCard label="Desktop 更新">
        <div className="flex items-center justify-between px-4 py-3 text-ui-base">
          <span className="font-medium text-ink">当前版本</span>
          <span className="text-ink-mute">{snapshot.currentVersion}</span>
        </div>
        <SettingRow label="自动检查更新" desc="启动时及每隔一段时间检查">
          <ToggleSwitch
            label="自动检查更新"
            checked={preferences.autoCheck}
            onChange={(checked) => {
              void updates.savePreferences({ autoCheck: checked })
                .then(() => setError(""))
                .catch((e: unknown) => setError(String(e)));
            }}
          />
        </SettingRow>
        <SettingRow
          label="检查间隔（分钟）"
          htmlFor="update-interval"
          desc="支持 1–1440 分钟"
        >
          <input
            type="number"
            id="update-interval"
            aria-label="检查间隔（分钟）"
            min={1}
            max={1440}
            step={1}
            disabled={!preferences.autoCheck}
            className={`${settingsInputClass} max-w-24`}
            value={interval ?? String(preferences.checkIntervalMinutes)}
            onChange={(e) => setInterval(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={() => {
              if (interval === null) return;
              const minutes = Number(interval);
              if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
                setError("检查间隔必须为 1–1440 分钟的整数");
                return;
              }
              void updates.savePreferences({ checkIntervalMinutes: minutes })
                .then(() => {
                  setInterval(null);
                  setError("");
                })
                .catch((e: unknown) => setError(String(e)));
            }}
          />
        </SettingRow>
        <SettingRow
          label="自动下载更新"
          desc="发现新版后自动下载安装包"
        >
          <ToggleSwitch
            label="自动下载更新"
            checked={preferences.autoDownload}
            onChange={(checked) => {
              void updates.savePreferences({ autoDownload: checked })
                .then(() => setError(""))
                .catch((e: unknown) => setError(String(e)));
            }}
          />
        </SettingRow>

        <SettingRow label="空闲时自动安装" desc={snapshot.installed ? "安装包准备好后，等会话、任务结束且文件已保存时自动重启升级" : "便携版请手动下载并替换"}>
          <ToggleSwitch
            label="空闲时自动安装"
            checked={preferences.autoInstall}
            disabled={!snapshot.installed}
            onChange={(checked) => {
              void updates.savePreferences({ autoInstall: checked })
                .then(() => setError(""))
                .catch((e: unknown) => setError(String(e)));
            }}
          />
        </SettingRow>

        <SettingRow label="更新加速服务器" htmlFor="update-server">
          <input
            id="update-server"
            aria-label="更新加速服务器"
            className={settingsInputClass}
            value={address ?? preferences.server}
            onChange={(e) => setAddress(e.target.value)}
            onBlur={() => {
              if (address !== null)
                void updates.savePreferences({ server: address })
                  .then(() => {
                    setAddress(null);
                    setError("");
                  })
                  .catch((e: unknown) => setError(String(e)));
            }}
          />
        </SettingRow>
        {(["acceleration", "contribute"] as const).map((key) => (
          <SettingRow
            key={key}
            label={
              key === "acceleration" ? "使用服务器加速下载" : "帮助分发更新"
            }
            desc={key === "contribute" ? "仅上传已验证的官方安装包" : undefined}
          >
            <ToggleSwitch
              label={
                key === "acceleration"
                  ? "使用服务器加速下载"
                  : "帮助分发更新（仅上传已验证的官方安装包）"
              }
              checked={preferences[key]}
              onChange={(checked) => {
                void updates.savePreferences({ [key]: checked })
                  .then(() => setError(""))
                  .catch((e: unknown) => setError(String(e)));
              }}
            />
          </SettingRow>
        ))}
      </SettingCard>
      <SettingCard label="更新状态">
        <div className="px-4 py-3">
          <p className="mb-3 text-sm" role="status">
            {snapshot.phase === "downloading"
              ? `下载中 ${snapshot.progress}%`
              : snapshot.available
                ? `发现新版本 ${snapshot.available.version}，等待下载`
                : snapshot.ready
                  ? `可更新至 ${snapshot.ready.version}`
                  : checking || snapshot.phase === "checking"
                    ? "正在检查更新…"
                    : snapshot.phase === "no-release"
                      ? "尚未发布可用的签名更新"
                      : snapshot.phase === "up-to-date"
                        ? "当前已是最新版本"
                        : snapshot.phase === "error"
                          ? "更新检查未完成"
                          : "尚未检查更新"}
          </p>
          {snapshot.sourceMessages.length > 0 ? (
            <ul
              aria-label="更新来源状态"
              className="mb-3 space-y-1 text-xs text-ink-mute"
            >
              {snapshot.sourceMessages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          ) : null}
          {error || snapshot.error ? (
            <p className="mb-2 text-sm text-danger-ink">
              {error || snapshot.error}
            </p>
          ) : null}
          {snapshot.uploadError ? (
            <p className="mb-2 text-sm text-ink-mute">
              帮助分发暂未完成，下轮重试；不影响本机更新。
            </p>
          ) : null}
          <ActionButton
            tone="secondary"
            type="button"
            disabled={
              checking ||
              snapshot.phase === "checking" ||
              snapshot.phase === "downloading"
            }
            className="min-h-8 px-3 py-1 text-sm"
            onClick={() => {
              void updates.check()
                .catch((e: unknown) => setError(String(e)));
            }}
          >
            检查更新
          </ActionButton>
          {snapshot.available && snapshot.installed ? (
            <ActionButton
              tone="secondary"
              type="button"
              className="ml-2 min-h-8 px-3 py-1 text-sm"
              disabled={
                checking ||
                snapshot.phase === "checking" ||
                snapshot.phase === "downloading"
              }
              onClick={() => {
                void updates.download()
                  .catch((e: unknown) => setError(String(e)));
              }}
            >
              下载 {snapshot.available.version}
            </ActionButton>
          ) : null}
          {snapshot.available && snapshot.installed && preferences.autoInstall && (
            <span className="ml-2 text-ui-caption text-ink-mute">下载完成后将在空闲时自动安装</span>
          )}
          {snapshot.ready ? (
            <ActionButton
              tone="secondary"
              type="button"
              className="ml-2 min-h-8 px-3 py-1 text-sm"
              onClick={() => updates.setDialog(true)}
            >
              查看更新
            </ActionButton>
          ) : null}
        </div>
        <ReleaseHistory currentVersion={snapshot.currentVersion} openExternal={updates.openExternal} />
      </SettingCard>
    </section>
  );
}

export function UpdateController({
  updates,
  workbench,
  watchIdle,
}: {
  readonly updates: UpdatesService;
  readonly workbench: UpdateExit;
  readonly watchIdle?: () => () => void;
}) {
  useEffect(() => watchIdle?.(), [watchIdle]);
  const open = useStore(updates.state, (s) => s.dialog);
  const snapshot = useStore(updates.state, (s) => s.snapshot);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState("");
  const [exitWork, setExitWork] = useState<readonly string[]>([]);
  const confirmBusy = exitWork.length > 0;
  useEffect(() => {
    if (!open || !confirmBusy || installing) return;
    const timer = setInterval(() => {
      const current = workbench.getExitWork("update");
      setExitWork((previous) =>
        previous.length === current.length && previous.every((work, i) => work === current[i])
          ? previous
          : current,
      );
    }, 500);
    return () => clearInterval(timer);
  }, [open, confirmBusy, installing, workbench]);
  if (!open || !snapshot?.ready) return null;
  const ready = snapshot.ready;
  const dismiss = () => {
    if (installing) return;
    setExitWork([]);
    setError("");
    updates.setDialog(false);
  };
  const install = async () => {
    if (!snapshot.installed) {
      try {
        await updates.openExternal(
          `https://github.com/pi-ixel/Awesome-Agent-Workflow/releases/tag/desktop-v${ready.version}`,
        );
      } catch (error) {
        setError(String(error));
      }
      return;
    }
    const currentWork = workbench.getExitWork("update");
    const force = currentWork.length > 0;
    if (currentWork.some((work) => !exitWork.includes(work))) {
      setExitWork(currentWork);
      return;
    }
    setExitWork(currentWork);
    setInstalling(true);
    setError("");
    try {
      const result = await updates.install(ready.version, force, workbench);
      if (result !== "installed") {
        setInstalling(false);
        setExitWork(result === "busy" ? workbench.getExitWork("update") : []);
      }
    } catch (e) {
      setError(String(e));
      setInstalling(false);
      setExitWork([]);
    }
  };
  const ConfirmButton = confirmBusy ? DangerButton : "button";
  return (
    <ModalShell label="Desktop 更新" onDismiss={dismiss}>
      <section className="p-6">
        <header className="flex items-center gap-3">
          <BrandMark alt="AAW Desktop" className="ui-icon-48" />
          <div>
            <h2
              id="desktop-update-title"
              className="text-ui-xl leading-snug font-semibold"
            >
              Desktop 更新
            </h2>
            <p className="mt-1 text-sm leading-5 text-ink-mute">
              {snapshot.currentVersion} → {ready.version}
            </p>
          </div>
        </header>
        <div className="my-4">
          <ReleaseNotes release={ready} openExternal={updates.openExternal} />
        </div>
        {!snapshot.installed ? (
          <p className="mb-4 text-sm">便携版请下载新版后手动替换。</p>
        ) : null}
        {confirmBusy ? (
          <div className="mb-4 space-y-1 text-ui-sm text-warn-ink" role="status">
            {exitWork.map((work) => <p key={work}>{work}</p>)}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mb-3 text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
        {error ? (
          <TextLink
            type="button"
            className="mb-3"
            onClick={() => {
              void updates.openFolder();
            }}
          >
            打开安装包位置
          </TextLink>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <ActionButton
            tone="secondary"
            type="button"
            disabled={installing}
            className="px-3 py-1.5 text-sm whitespace-nowrap"
            onClick={dismiss}
          >
            稍后
          </ActionButton>
          <ConfirmButton
            type="button"
            disabled={installing}
            className={`${confirmBusy ? "" : btnPrimary} px-3 py-1.5 text-sm whitespace-nowrap`}
            onClick={() => {
              void install().catch((e: unknown) => setError(String(e)));
            }}
          >
            {installing
              ? "正在准备安装…"
              : !snapshot.installed
                ? "打开下载页面"
                : confirmBusy
                  ? "确认更新"
                  : "重启更新"}
          </ConfirmButton>
        </div>
      </section>
    </ModalShell>
  );
}
