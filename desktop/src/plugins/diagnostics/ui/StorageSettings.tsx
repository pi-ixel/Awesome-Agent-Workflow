import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore } from "zustand/vanilla";
import { ActionButton, ToggleSwitch } from "../../../shared/ui/controls";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import { HardDriveIcon, TriangleAlertIcon, XIcon } from "../../../shared/ui/icons.tsx";
import {
  SettingCard,
  SettingRow,
  settingsNumberInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import type { DiagnosticsReader } from "../types.ts";
import type { StorageRow } from "../capture/storageRegistry.ts";
import {
  MIB,
  readThresholds,
  storageGroups,
  thresholdMiB,
  writeThresholds,
  type StorageGroup,
} from "../capture/storageThresholds.ts";
import { StorageView } from "./StorageView.tsx";
import { StorageLocationSetting } from "./StorageLocationSetting.tsx";
import {
  flushNativeConfiguration,
  loadNativeConfiguration,
  desktopManagedStorage,
  nativeConfigurationStatus,
  nativeConversationTextStatus,
} from "../../host/service.ts";


export function createStorageSettings(
  reader: Pick<DiagnosticsReader, "storage" | "onStorageCleaned"> &
    Partial<Pick<DiagnosticsReader, "isNative" | "status" | "setDebugLogging">>,
  openStorageSettings: () => void,
  pickStorageDirectory?: () => Promise<string | null>,
) {
  type Thresholds = Awaited<ReturnType<typeof readThresholds>>;
  const model = createStore(() => ({
    rows: [] as StorageRow[],
    usageRevision: 0,
    thresholds: undefined as Thresholds | undefined,
    notices: [] as StorageGroup[],
    readError: "",
    writeError: "",
    saving: false,
  }));
  const over = new Set<string>();
  let preferencesLoad: Promise<void> | undefined;
  let loadRevision = 0;

  async function refresh(revision: number) {
    const rows = (await reader.storage?.({ action: "usage" })) as
      StorageRow[] | undefined;
    if (!rows || revision !== loadRevision) return;
    const thresholds = model.getState().thresholds;
    const notices: StorageGroup[] = [];
    let hasLimitChanged = false;
    for (const group of storageGroups) {
      const bytes = groupBytes(rows, group);
      if (bytes === undefined || !thresholds) continue;
      if (bytes > thresholdMiB(thresholds, group) * MIB) {
        if (!over.has(group.id)) {
          notices.push(group);
          hasLimitChanged = true;
        }
        over.add(group.id);
      } else {
        hasLimitChanged = over.delete(group.id) || hasLimitChanged;
      }
    }
    model.setState((state) => ({
      rows,
      usageRevision:
        state.usageRevision +
        Number(
          hasLimitChanged ||
            rows.length !== state.rows.length ||
            rows.some((row, index) => {
              const previous = state.rows[index];
              return (
                !previous ||
                row.id !== previous.id ||
                row.agent !== previous.agent ||
                row.project !== previous.project ||
                row.bytes !== previous.bytes ||
                row.count !== previous.count ||
                row.protected !== previous.protected ||
                row.error !== previous.error
              );
            }),
        ),
      notices: [
        ...state.notices.filter((group) => over.has(group.id)),
        ...notices,
      ],
      readError: "",
    }));
  }

  function loadPreferences(): Promise<void> {
    if (model.getState().thresholds) return Promise.resolve();
    preferencesLoad ??= readThresholds()
      .then((thresholds) => {
        model.setState({ thresholds, readError: "" });
      })
      .finally(() => {
        preferencesLoad = undefined;
      });
    return preferencesLoad;
  }

  async function load() {
    const revision = ++loadRevision;
    try {
      await loadPreferences();
      await refresh(revision);
    } catch (error) {
      if (revision === loadRevision)
        model.setState({ readError: String(error) });
    }
  }

  async function save(group: StorageGroup, value: number): Promise<boolean> {
    const { thresholds, saving } = model.getState();
    if (!thresholds || saving) return false;
    model.setState({ saving: true, writeError: "" });
    const next = { ...thresholds, [group.id]: value };
    try {
      await writeThresholds(next);
      model.setState({ thresholds: next });
    } catch (error) {
      model.setState({ writeError: String(error) });
      return false;
    } finally {
      model.setState({ saving: false });
    }
    void load();
    return true;
  }

  function Settings({ active = true }: { readonly active?: boolean }) {
    const state = useStore(
      model,
      useShallow((state) => ({
        thresholds: state.thresholds,
        readError: state.readError,
        writeError: state.writeError,
        saving: state.saving,
        usageRevision: active ? state.usageRevision : 0,
      })),
    );
    useEffect(() => {
      if (!active) return;
      void loadPreferences().catch((error: unknown) => {
        model.setState({ readError: String(error) });
      });
    }, [active]);
    return (
      <section className="flex min-w-0 flex-col gap-5" aria-label="存储明细">
        {desktopManagedStorage.available() && (
          <StorageLocationSetting pickDirectory={pickStorageDirectory} />
        )}
        {reader.isNative?.() && reader.status && reader.setDebugLogging && (
          <DebugLoggingSetting
            active={active}
            readStatus={reader.status}
            setDebugLogging={reader.setDebugLogging}
          />
        )}
        {state.readError && (
          <p role="alert" className="text-ui-caption text-danger-ink">
            读取存储状态失败。{state.readError}{" "}
            <ActionButton
              tone="secondary"
              type="button"
              className="min-h-8 shrink-0 px-3 py-1 text-ui-base"
              onClick={() => void load()}
            >
              重试
            </ActionButton>
          </p>
        )}
        {state.writeError && (
          <p role="alert" className="text-ui-caption text-danger-ink">
            阈值未保存。{state.writeError}
          </p>
        )}
        <section aria-label="存储明细" className="min-w-0">
          <h3 className="mb-2 text-ui-base font-semibold text-ink">存储明细</h3>
          <StorageView
            request={reader.storage}
            active={active}
            revision={state.usageRevision}
            hasOwnScroll={false}
            reminderGroups={storageGroups.map((group) => ({
              ...group,
              render: (label) => (
                <ThresholdInput
                  group={group}
                  label={label}
                  threshold={thresholdMiB(state.thresholds ?? {}, group)}
                  disabled={!state.thresholds || state.saving}
                  exceeded={over.has(group.id)}
                  save={save}
                />
              ),
            }))}
          />
        </section>
      </section>
    );
  }

  function Monitor({ collapsed = false }: { readonly collapsed?: boolean }) {
    const panelId = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const popover = useRef<HTMLDivElement>(null);
    const { notices, rows, thresholds } = useStore(model);
    const configuration = useStore(nativeConfigurationStatus);
    const conversation = useStore(nativeConversationTextStatus);
    const failure = configuration.error || conversation.error;
    const notice = notices[0];
    const noticeBytes = notice ? groupBytes(rows, notice) : undefined;
    const [dismissedFailure, setDismissedFailure] = useState("");
    const backgroundFailure = rows.find(
      (row) =>
        row.id !== "configuration.native:failure" &&
        row.id.endsWith(":failure"),
    );
    const backgroundMessage = backgroundFailure?.error ?? "";
    useEffect(() => {
      const unsubscribe = reader.onStorageCleaned?.(() => void load());
      void load();
      const timer = setInterval(() => {
        void load();
      }, 15 * 60_000);
      return () => {
        unsubscribe?.();
        clearInterval(timer);
      };
    }, []);
    // 收起与展开共用一个监视器，切换侧栏不重启轮询，也不重置关闭状态。
    const background = backgroundFailure && backgroundMessage !== dismissedFailure
      ? backgroundFailure
      : undefined;
    if (!failure && !background && !notice) return null;
    const error = !!(failure || background);
    const title = failure
      ? (configuration.error ? "配置未保存" : "输入内容未保存")
      : background ? `${background.label}保存失败` : `${notice?.label}超限`;
    const detail = failure || (background ? backgroundMessage :
      notice && noticeBytes !== undefined
        ? `${(noticeBytes / MIB).toFixed(1)}/${thresholdMiB(thresholds ?? {}, notice)} MiB`
        : "");
    const Icon = error ? TriangleAlertIcon : HardDriveIcon;
    const tone = error ? "text-danger-ink" : "text-warn-ink";
    function dismiss() {
      popover.current?.hidePopover();
      if (background) setDismissedFailure(backgroundMessage);
      else model.setState((state) => ({ notices: state.notices.slice(1) }));
    }
    const content = (
      <SidebarFooterRow className={`min-w-0 gap-1 rounded-popover px-2 py-2 ${error ? "bg-danger-bg" : "bg-warn-bg"}`}>
        <Icon className={`ui-icon-16 mx-1 shrink-0 ${tone}`} />
        <div className="min-w-0 flex-1">
          <p className={`text-ui-sm font-medium [overflow-wrap:anywhere] ${tone}`}>{title}</p>
          {detail && (
            <p
              data-hint={detail}
              className={`text-ui-xs text-ink-subtle tabular-nums ${error ? "truncate" : "[overflow-wrap:anywhere]"}`}
            >
              {detail}
            </p>
          )}
        </div>
        {failure ? (
          <ActionButton
            size="compact"
            tone="secondary"
            disabled={configuration.saving || conversation.saving}
            onClick={() => void loadNativeConfiguration().then(() => flushNativeConfiguration())}
          >
            重试
          </ActionButton>
        ) : (
          <>
            <ActionButton
              tone="ghost"
              size="compact"
              className="shrink-0"
              onClick={() => {
                dismiss();
                openStorageSettings();
              }}
            >
              {background ? "查看存储" : "管理"}
            </ActionButton>
            <IconButton
              iconSize="compact"
              type="button"
              aria-label={background ? "关闭" : "关闭提醒"}
              data-hint="关闭提醒"
              className="grid shrink-0 place-items-center rounded-control text-ink-subtle hover:bg-hover hover:text-ink focus-visible:keyboard-focus-marker"
              onClick={dismiss}
            >
              <XIcon className="ui-icon-14" />
            </IconButton>
          </>
        )}
      </SidebarFooterRow>
    );
    return (
      <aside
        aria-label="存储提醒"
        className={collapsed ? `flex justify-center ${sidebarFooterInset}` : "min-w-0 px-3"}
      >
        {collapsed ? (
          <>
            <IconButton
              ref={trigger}
              type="button"
              iconSize="rail"
              popoverTarget={panelId}
              aria-label={title}
              aria-controls={panelId}
              data-hint={title}
              className={`grid place-items-center rounded-control hover:bg-hover focus-visible:keyboard-focus-marker ${tone}`}
            >
              <span className="relative">
                <Icon className="ui-icon-18" />
                <span className="absolute -top-1 -right-1 size-1.5 rounded-pill bg-current ring-2 ring-sidebar" />
              </span>
            </IconButton>
            <HintSurface
              open
              role="group"
              aria-label={title}
              id={panelId}
              ref={popover}
              popover="auto"
              onToggle={(event) => {
                if (event.newState !== "open" || !trigger.current) return;
                const bottom = trigger.current.getBoundingClientRect().bottom;
                event.currentTarget.style.bottom = `${Math.max(8, Math.min(window.innerHeight - bottom, window.innerHeight - event.currentTarget.offsetHeight - 8))}px`;
              }}
              className="fixed inset-auto left-12 m-0 w-72 max-w-[calc(100dvw-4rem)] p-1"
            >
              {content}
            </HintSurface>
          </>
        ) : <div role={failure ? "alert" : "status"}>{content}</div>}
      </aside>
    );
  }

  return { Settings, Monitor };
}

function groupBytes(
  rows: readonly StorageRow[],
  group: StorageGroup,
): number | undefined {
  if (group.id === "configuration") {
    const native = rows.find(
      (row) => row.id === "configuration.native" && !row.error,
    );
    if (native) return native.bytes;
  }
  const categories: readonly string[] = group.categories;
  const matching = rows.filter(
    (row) => categories.includes(row.id) && !row.error,
  );
  return matching.length
    ? matching.reduce((total, row) => total + row.bytes, 0)
    : undefined;
}

function ThresholdInput({
  group,
  label,
  threshold,
  disabled,
  exceeded,
  save,
}: {
  readonly group: StorageGroup;
  readonly label: string;
  readonly threshold: number;
  readonly disabled: boolean;
  readonly exceeded: boolean;
  readonly save: (group: StorageGroup, value: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={Math.floor(Number.MAX_SAFE_INTEGER / MIB)}
          step={1}
          aria-label={label + "提醒阈值（MiB）"}
          className={settingsNumberInputClass}
          disabled={disabled}
          value={draft ?? threshold}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          onBlur={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (draft === undefined) return;
            if (
              !Number.isSafeInteger(value) ||
              value < 1 ||
              value > Math.floor(Number.MAX_SAFE_INTEGER / MIB) ||
              value === threshold
            ) {
              setDraft(undefined);
              return;
            }
            void save(group, value).then((saved) => {
              if (saved) setDraft(undefined);
            });
          }}
        />
        <span className="shrink-0 text-ui-caption text-ink-mute">MiB</span>
      </div>
      {exceeded && <p className="text-xs text-warn-ink">已超过提醒阈值</p>}
    </div>
  );
}

function DebugLoggingSetting({
  active,
  readStatus,
  setDebugLogging,
}: {
  readonly active: boolean;
  readonly readStatus: DiagnosticsReader["status"];
  readonly setDebugLogging: NonNullable<DiagnosticsReader["setDebugLogging"]>;
}) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const switchId = useId();

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void readStatus()
      .then((status) => {
        if (!cancelled) {
          setEnabled(Boolean(status.debugLogging));
          setError("");
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [active, readStatus]);

  async function toggle(next: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await setDebugLogging(next);
      setEnabled(updated);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingCard label="诊断日志">
      <SettingRow
        label="采集 Debug 日志"
        htmlFor={switchId}
        desc="默认仅记录 info 及以上级别日志。排查问题时可手动开启，开启后前后端同时记录 debug 级日志；重启应用后自动恢复关闭。"
        footer={
          error ? (
            <p role="alert" className="text-ui-caption text-danger-ink">
              {error}
            </p>
          ) : undefined
        }
      >
        <ToggleSwitch
          id={switchId}
          label="采集 Debug 日志"
          checked={enabled}
          disabled={busy}
          pending={busy}
          onChange={(next) => {
            void toggle(next);
          }}
        />
      </SettingRow>
    </SettingCard>
  );
}
import {
  SidebarFooterRow,
  sidebarFooterInset,
} from "../../../shared/ui/SidebarFooterRow.tsx";
