import { UpdateCard } from "./UpdateCard.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import {
  SettingCard,
  SettingRow,
  settingsInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import type { UpdateSnapshot } from "../../host/types.ts";
import {
  Spinner,
  ProgressBar,
  ActionButton,
  ToggleSwitch,
  DangerButton,
  btnPrimary,
} from "../../../shared/ui/controls.tsx";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { ArrowDownToLineIcon, RefreshIcon } from "../../../shared/ui/icons.tsx";
import { ReleaseNotes, UpdateReleaseNotes } from "./UpdateReleaseNotes.tsx";
import { ReleaseHistory } from "./ReleaseHistory.tsx";
import { BrandMark } from "../../../shared/ui/BrandMark.tsx";
import type { UpdatesService } from "../service.ts";
import type { UpdateExit } from "../types.ts";
import "./updateButton.css";

function transferPhase(snapshot: UpdateSnapshot) {
  if (!snapshot.available) return null;
  if (snapshot.phase === "download-error") return "retry";
  if (snapshot.phase !== "downloading") return null;
  return snapshot.progress === 100 ? "verify" : "download";
}

function DownloadSummary({ snapshot }: { readonly snapshot: UpdateSnapshot }) {
  const phase = transferPhase(snapshot);
  const bytes = snapshot.downloadedBytes;
  const total = snapshot.available?.size;
  const rate = snapshot.bytesPerSecond;
  const mib = (value: number) => (value / 1048576).toFixed(2);
  return (
    <div className="flex flex-col gap-2 text-ui-sm tabular-nums">
      <div className="flex justify-between gap-2">
        <strong>AAW Desktop {snapshot.available?.version}</strong>
        <span className="shrink-0 text-ink-mute">
          {phase === "retry"
            ? "下载失败"
            : phase === "verify"
              ? "校验中"
              : "下载中"}
        </span>
      </div>
      <ProgressBar
        label="更新下载进度"
        max={100}
        value={snapshot.progress}
        className="update-meter h-1.5 w-full"
      />
      <div className="flex justify-between text-ui-caption text-ink-mute">
        <span>
          {total && bytes != null
            ? `${mib(bytes)} / ${mib(total)} MiB`
            : `${snapshot.progress}%`}
        </span>
        {phase === "download" && (
          <span>
            {rate
              ? rate >= 1048576
                ? mib(rate) + " MiB/s"
                : (rate / 1024).toFixed(1) + " KiB/s"
              : "—"}
          </span>
        )}
      </div>
      {phase === "retry" && (
        <span className="break-words text-warn-ink">{snapshot.error}</span>
      )}
    </div>
  );
}

function TransferDetails({ snapshot }: { readonly snapshot: UpdateSnapshot }) {
  const info = snapshot.transfer;
  if (!info) return null;
  const mib = (n: number) => (n / 1048576).toFixed(2) + " MiB";
  const size = snapshot.phase === "ready" ? info.received : info.size;
  const label = {
    server: "内网加速 · 完整更新",
    full: "完整更新",
    delta: "增量更新",
  }[info.route];
  return (
    <div className="mb-3 flex flex-col gap-2 text-ui-sm text-ink-mute tabular-nums">
      {snapshot.phase === "downloading" && (
        <DownloadSummary snapshot={snapshot} />
      )}
      <span>
        {label} · 下载 {mib(size)}
        {info.route === "delta" &&
          " · 比完整包节省 " + mib(Math.max(0, info.fullSize - size))}
      </span>
      <Disclosure summary="下载详情">
        <div className="flex flex-col gap-2 py-2 pl-5">
          <div className="flex justify-between">
            <span>应用安装包</span>
            <span>{mib(info.size)}</span>
          </div>
          {info.route === "delta" &&
            ["TinyASR 中文模型", "语音活动检测模型"].map((name) => (
              <div key={name} className="flex justify-between">
                <span>{name}</span>
                <span>已复用</span>
              </div>
            ))}
        </div>
      </Disclosure>
    </div>
  );
}

export function UpdateButton({
  updates,
  compact = false,
}: {
  readonly updates: Pick<
    UpdatesService,
    "state" | "setDialog" | "openExternal" | "download"
  >;
  readonly compact?: boolean;
}) {
  const snapshot = useStore(updates.state, (s) => s.snapshot);
  const checking = useStore(updates.state, (s) => s.checking);
  const [retryError, setRetryError] = useState("");
  if (!snapshot) return null;
  const phase = transferPhase(snapshot);
  const release = phase ? snapshot.available : snapshot.ready;
  if (!release) return null;
  const label =
    phase === "retry"
      ? "重试下载更新"
      : phase === "verify"
        ? "校验中"
        : phase === "download"
          ? `下载中 ${snapshot.progress}%`
          : "更新 Desktop";
  const icon =
    phase === "verify" ? (
      <Spinner className="ui-icon-12" />
    ) : phase === "retry" ? (
      <RefreshIcon className="ui-icon-12" />
    ) : (
      <ArrowDownToLineIcon className="ui-icon-12 shrink-0" />
    );
  return (
    <UpdateReleaseNotes
      key={release.version}
      release={release}
      openExternal={updates.openExternal}
      summary={
        phase ? (
          <>
            <DownloadSummary snapshot={snapshot} />
            {phase === "retry" && retryError && (
              <p role="alert">{retryError}</p>
            )}
          </>
        ) : undefined
      }
    >
      <ActionButton
        contentLayout="custom"
        tone="ghost"
        type="button"
        aria-label={label}
        disabled={phase === "retry" && checking}
        data-transfer={phase ?? "ready"}
        className={`update-capsule ${phase ? "update-transfer" : "update-button"} inline-flex min-h-[26px] ${compact ? "w-[30px]" : "w-[30px] @min-[216px]/sidebar-header:w-16"} shrink-0 items-center justify-center rounded-pill! px-0! text-ui-caption font-medium leading-none tabular-nums hover:brightness-110`}
        onClick={() => {
          if (phase !== "retry") return updates.setDialog(true);
          setRetryError("");
          void updates
            .download()
            .catch((error: unknown) => setRetryError(String(error)));
        }}
      >
        <span
          className={`relative inline-flex items-center justify-center ${compact ? "" : "@min-[216px]/sidebar-header:hidden"}`}
        >
          {phase === "download" && (
            <span
              aria-hidden="true"
              className="update-ring absolute size-6 rounded-pill"
              style={{
                backgroundImage: `conic-gradient(var(--color-ok-ink) ${snapshot.progress}%, var(--color-ok-line) 0)`,
              }}
            />
          )}
          {icon}
        </span>
        {!compact && (
          <span className="hidden h-full w-full items-center justify-center gap-0.5 @min-[216px]/sidebar-header:inline-flex">
            {phase === "download" ? (
              <>
                <span
                  aria-hidden="true"
                  className="update-fill absolute inset-y-0 left-0 motion-safe:transition-[width]"
                  style={{ width: snapshot.progress + "%" }}
                />
                {icon}
                {snapshot.progress}%
              </>
            ) : phase === "verify" ? (
              "校验中"
            ) : phase === "retry" ? (
              "重试"
            ) : (
              "更新"
            )}
          </span>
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
              void updates
                .savePreferences({ autoCheck: checked })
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
              void updates
                .savePreferences({ checkIntervalMinutes: minutes })
                .then(() => {
                  setInterval(null);
                  setError("");
                })
                .catch((e: unknown) => setError(String(e)));
            }}
          />
        </SettingRow>
        <SettingRow label="自动下载更新" desc="发现新版后自动下载安装包">
          <ToggleSwitch
            label="自动下载更新"
            checked={preferences.autoDownload}
            onChange={(checked) => {
              void updates
                .savePreferences({ autoDownload: checked })
                .then(() => setError(""))
                .catch((e: unknown) => setError(String(e)));
            }}
          />
        </SettingRow>

        <SettingRow
          label="空闲时自动安装"
          desc={
            snapshot.installed
              ? "每天 00:00–09:30，更新准备好且会话、任务已结束、文件已保存时，自动重启并安装。"
              : "便携版请手动下载并替换"
          }
        >
          <ToggleSwitch
            label="空闲时自动安装"
            checked={preferences.autoInstall}
            disabled={!snapshot.installed}
            onChange={(checked) => {
              void updates
                .savePreferences({ autoInstall: checked })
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
                void updates
                  .savePreferences({ server: address })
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
                void updates
                  .savePreferences({ [key]: checked })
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
              ? snapshot.progress === 100
                ? "校验中"
                : `下载中 ${snapshot.progress}%`
              : snapshot.phase === "paused"
                ? "已暂停下载"
                : snapshot.phase === "download-error"
                  ? "更新下载失败"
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
          <TransferDetails snapshot={snapshot} />
          {snapshot.voiceUpdates?.length ? (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-ui-sm">
              <span>{snapshot.voiceUpdates.join("、")}</span>
              {!snapshot.available && snapshot.phase !== "paused" && (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  disabled={checking}
                  onClick={() =>
                    void updates
                      .download()
                      .catch((error: unknown) => setError(String(error)))
                  }
                >
                  下载语音资源
                </ActionButton>
              )}
            </div>
          ) : null}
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
              void updates.check().catch((e: unknown) => setError(String(e)));
            }}
          >
            检查更新
          </ActionButton>
          {snapshot.phase === "downloading" && snapshot.transfer ? (
            <ActionButton
              tone="secondary"
              type="button"
              className="ml-2 min-h-8 px-3 py-1 text-sm"
              onClick={() =>
                void updates.pause().catch((e: unknown) => setError(String(e)))
              }
            >
              暂停下载
            </ActionButton>
          ) : (snapshot.available || snapshot.phase === "paused") &&
            snapshot.installed ? (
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
                void updates
                  .download()
                  .catch((e: unknown) => setError(String(e)));
              }}
            >
              {snapshot.phase === "paused"
                ? "继续下载"
                : "下载 " + snapshot.available?.version}
            </ActionButton>
          ) : null}
          {snapshot.available &&
            snapshot.installed &&
            preferences.autoInstall && (
              <span className="ml-2 text-ui-caption text-ink-mute">
                下载完成后将在 00:00–09:30 空闲时自动安装
              </span>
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
        <ReleaseHistory
          currentVersion={snapshot.currentVersion}
          openExternal={updates.openExternal}
        />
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
        previous.length === current.length &&
        previous.every((work, i) => work === current[i])
          ? previous
          : current,
      );
    }, 500);
    return () => clearInterval(timer);
  }, [open, confirmBusy, installing, workbench]);
  if (open && snapshot?.available && transferPhase(snapshot)) {
    return (
      <ModalShell
        label="Desktop 更新"
        onDismiss={() => updates.setDialog(false)}
      >
        <section className="flex flex-col gap-4 p-6">
          <DownloadSummary snapshot={snapshot} />
          <ReleaseNotes
            release={snapshot.available}
            openExternal={updates.openExternal}
          />
          <ActionButton
            size="regular"
            tone="secondary"
            className="self-end"
            onClick={() => updates.setDialog(false)}
          >
            关闭
          </ActionButton>
        </section>
      </ModalShell>
    );
  }
  if (
    !snapshot?.ready ||
    (!open && (!snapshot.installed || snapshot.phase !== "ready"))
  )
    return null;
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
    updates.setDialog(true);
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
  const feedback = (
    <>
      {confirmBusy ? (
        <div className="mb-4 space-y-1 text-ui-sm text-warn-ink" role="status">
          {exitWork.map((work) => (
            <p key={work}>{work}</p>
          ))}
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
    </>
  );
  const actions = (
    <>
      <ConfirmButton
        type="button"
        disabled={installing}
        className={`${confirmBusy ? "" : "update-restart " + btnPrimary} px-3 py-1.5 text-sm whitespace-nowrap`}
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
              : "立即重启"}
      </ConfirmButton>
    </>
  );
  // 设置本身是模态层，沿用原有二级弹窗以保留焦点和键盘操作。
  if (
    snapshot.installed &&
    !(open && document.querySelector('[data-modal-layer="settings"]'))
  ) {
    return (
      <UpdateCard
        manual={open}
        autoInstall={snapshot.preferences.autoInstall}
        key={ready.version}
        release={ready}
        currentVersion={snapshot.currentVersion}
        openExternal={updates.openExternal}
        dismiss={dismiss}
        installing={installing}
        actions={actions}
        feedback={feedback}
      />
    );
  }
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
        {feedback}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <ActionButton
            tone="secondary"
            type="button"
            disabled={installing}
            className="px-3 py-1.5 text-sm whitespace-nowrap"
            onClick={dismiss}
          >
            {snapshot.installed ? "稍后更新" : "稍后"}
          </ActionButton>
          {actions}
        </div>
      </section>
    </ModalShell>
  );
}
