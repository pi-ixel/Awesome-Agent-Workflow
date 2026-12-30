import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserCleanupResult,
  BrowserDataCatalogEntry,
  BrowserPermission,
} from "../../../contracts/browser/types.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { InlineConfirm } from "../../../shared/ui/InlineConfirm.tsx";
import { SettingCard } from "../../../shared/ui/SettingsPageParts.tsx";
import { projectFolderPath } from "../../../shared/panelPaths.ts";
import type { HostService } from "../../host/service.ts";
import type { BrowserSettingsSession } from "./settings.tsx";

type CleanupScope = "cache" | "site" | "session" | "workspace" | "all";
interface CleanupAction {
  readonly scope: CleanupScope;
  readonly label: string;
  readonly target: string | undefined;
  readonly run?: (taskId: string) => Promise<BrowserCleanupResult>;
}

export function BrowserDataSettings({
  host,
  workspaceId,
  sessionId,
  browser,
  active = true,
  onGlobalClear,
}: {
  readonly host: HostService["browser"];
  readonly workspaceId?: string;
  readonly sessionId?: string;
  readonly browser?: BrowserSettingsSession;
  readonly active?: boolean;
  readonly onGlobalClear?: () => Promise<void>;
}) {
  const [catalog, setCatalog] = useState<BrowserDataCatalogEntry[]>([]);
  const [affected, setAffected] = useState<string[]>([]);
  const [permissions, setPermissions] = useState<BrowserPermission[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<CleanupAction | null>(null);
  const [completed, setCompleted] = useState<{
    action: CleanupAction;
    result: BrowserCleanupResult;
  } | null>(null);
  const [isCleaning, setCleaning] = useState(false);
  const [activeTask, setActiveTask] = useState<string | null>(null);
  const cleanupInFlight = useRef(false);
  const cleanupTrigger = useRef<HTMLButtonElement>(null);
  const cleanupPrompt = useRef<HTMLDivElement>(null);
  const address =
    browser?.activeTab?.lifecycle === "ready"
      ? browser.activeTab.committedUrl
      : null;
  const site =
    address && /^https?:\/\//i.test(address)
      ? new URL(address).origin
      : undefined;

  const load = useCallback(async () => {
    const [entries, preview, sitePermissions] = await Promise.all([
      host.dataCatalog(),
      sessionId ? host.cleanupPreview(sessionId) : undefined,
      sessionId ? host.permissionSnapshot(sessionId) : [],
    ]);
    return { entries, preview, sitePermissions };
  }, [host, sessionId]);
  const applyData = useCallback((data: Awaited<ReturnType<typeof load>>) => {
    setCatalog(data.entries);
    setAffected(data.preview?.affected ?? []);
    setPermissions(data.sitePermissions);
  }, []);
  useEffect(() => {
    if (!active || !host.isAvailable()) return;
    let isMounted = true;
    let unsubscribe = () => {};
    void load()
      .then((data) => {
        if (isMounted) applyData(data);
      })
      .catch((cause) => {
        if (isMounted) setError(String(cause));
      });
    if (sessionId) {
      void host
        .onPermission(({ sessionId: owner, permission }) => {
          if (!isMounted || owner !== sessionId) return;
          setPermissions((current) => [
            ...current.filter(
              (item) =>
                item.origin !== permission.origin ||
                item.permissionKind !== permission.permissionKind,
            ),
            permission,
          ]);
        })
        .then((release) => {
          if (isMounted) unsubscribe = release;
          else release();
        })
        .catch((cause) => {
          if (isMounted) setError(String(cause));
        });
    }
    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [active, applyData, host, load, sessionId]);

  const scopeResult = async (
    scope: CleanupScope,
    operation: Promise<string>,
  ) => {
    const status = await operation;
    return { status, items: [{ itemId: scope, status }] };
  };
  const actions: CleanupAction[] = [
    {
      scope: "cache",
      label: "清除共享浏览器缓存",
      target: sessionId,
      run:
        sessionId && browser?.hasReadyTab
          ? () => scopeResult("cache", host.clearCache(sessionId))
          : undefined,
    },
    {
      scope: "site",
      label: "清除当前站点",
      target: site,
      run:
        sessionId && site
          ? () => scopeResult("site", host.clearSiteData(sessionId, site))
          : undefined,
    },
    {
      scope: "session",
      label: "清除当前会话数据",
      target: sessionId,
      run: sessionId
        ? () => scopeResult("session", host.clearSessionData(sessionId))
        : undefined,
    },
    {
      scope: "workspace",
      label: "清除当前工作区",
      target: workspaceId && projectFolderPath(workspaceId),
      run: workspaceId
        ? (taskId) => host.clearWorkspaceData(workspaceId, taskId)
        : undefined,
    },
    {
      scope: "all",
      label: "清除全部浏览器数据",
      target: "将清除所有会话的网站数据，并退出 AAW",
      run: (taskId) => host.clearAllData(taskId),
    },
  ];

  function dismissCleanup() {
    setConfirmation(null);
    cleanupTrigger.current?.focus({ preventScroll: true });
  }

  async function executeCleanup(action: CleanupAction) {
    if (!action.run || cleanupInFlight.current) return;
    const taskId = crypto.randomUUID();
    cleanupInFlight.current = true;
    setCleaning(true);
    setCompleted(null);
    if (action.scope === "workspace" || action.scope === "all")
      setActiveTask(taskId);
    try {
      const result = await action.run(taskId);
      if (action.scope === "all" && result.status === "completed" && onGlobalClear) {
        await onGlobalClear();
        return;
      }
      setCompleted({ action, result });
      if (cleanupPrompt.current?.contains(document.activeElement))
        dismissCleanup();
      else setConfirmation(null);
      applyData(await load());
      await browser?.refresh();
      setError(null);
    } catch (cause) {
      setError(String(cause));
    } finally {
      cleanupInFlight.current = false;
      setCleaning(false);
      setActiveTask(null);
    }
  }

  async function changePermission(permission: BrowserPermission) {
    if (!sessionId) return;
    try {
      if (permission.decision === "allow") {
        await host.revokePermission(
          sessionId,
          permission.origin,
          permission.permissionKind,
        );
      } else {
        await host.decidePermission(
          sessionId,
          permission.origin,
          permission.permissionKind,
          true,
        );
      }
      setPermissions(await host.permissionSnapshot(sessionId));
      setError(null);
    } catch (cause) {
      setError(String(cause));
    }
  }

  const shownCatalog = sessionId
    ? catalog.filter((entry) => entry.sessionId === sessionId)
    : catalog;
  return (
    <div className="space-y-6">
      <SettingCard label="浏览器数据">
        <div className="space-y-3 px-4 py-3 text-ui-sm">
          {!host.isAvailable() ? (
            <p className="text-ink-muted">当前环境无法管理浏览器数据。</p>
          ) : (
            <>
              <div aria-label="数据分区列表" className="space-y-1">
                {shownCatalog.length === 0 && (
                  <p className="text-ink-muted">暂无浏览器会话记录</p>
                )}
                {shownCatalog.map((entry) => (
                  <div
                    key={entry.partitionId}
                    className="flex flex-wrap justify-between gap-2"
                  >
                    <span>{entry.activeTabCount} 个活动标签</span>
                    <span>
                      {entry.occupancy.bytes === null
                        ? `占用未知 · ${entry.occupancy.reason ?? "无法读取"}`
                        : `${entry.occupancy.bytes} 字节（${entry.occupancy.status === "actual" ? "实际" : "估算"}）`}
                    </span>
                  </div>
                ))}
              </div>
              {affected.length > 0 && (
                <p className="text-ink-muted">
                  当前会话的数据 · {affected.join("、")}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {actions.map((action) => (
                  <ActionButton
                    key={action.scope}
                    tone={
                      action.scope === "session" ||
                      action.scope === "workspace" ||
                      action.scope === "all"
                        ? "danger"
                        : "secondary"
                    }
                    size="compact"
                    disabled={!action.run}
                    onClick={(event) => {
                      if (cleanupInFlight.current) return;
                      cleanupTrigger.current = event.currentTarget;
                      setConfirmation(action);
                    }}
                  >
                    {action.label}
                  </ActionButton>
                ))}
              </div>
              {confirmation && (
                <div ref={cleanupPrompt}>
                  <InlineConfirm
                    key={confirmation.scope}
                    label="确认清理浏览器数据"
                    message={
                      <span role="alert" className="[overflow-wrap:anywhere]">
                        {confirmation.label} · {confirmation.target}。
                        {(confirmation.scope === "cache" || confirmation.scope === "site") && " 此操作影响所有会话。"}
                        {(confirmation.scope === "session" || confirmation.scope === "workspace") && " 共享网站登录态将保留。"}
                        已完成的子项不会因取消而回滚。
                        {["session", "workspace", "all"].includes(
                          confirmation.scope,
                        ) && " 该范围内的标签恢复快照也会清理。"}
                      </span>
                    }
                    confirmLabel="确认清理"
                    busy={isCleaning}
                    onConfirm={() => void executeCleanup(confirmation)}
                    onCancel={dismissCleanup}
                  />
                </div>
              )}
              {activeTask && (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  onClick={() =>
                    void host
                      .cancelCleanup(activeTask)
                      .catch((cause) => setError(String(cause)))
                  }
                >
                  取消剩余子项
                </ActionButton>
              )}
              {completed && (
                <section
                  aria-label="清理结果"
                  className="rounded-control border border-line p-3"
                >
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="[overflow-wrap:anywhere]">
                      {completed.action.label}结果 · {completed.action.target}
                    </span>
                    <strong>{completed.result.status}</strong>
                  </div>
                  <ul className="mt-2 space-y-1">
                    {completed.result.items.map((item) => (
                      <li
                        key={item.itemId}
                        className="flex justify-between gap-3"
                      >
                        <code>{item.itemId}</code>
                        <span>{item.status}</span>
                      </li>
                    ))}
                  </ul>
                  {(completed.result.status !== "completed" ||
                    completed.result.items.some(
                      (item) => item.status !== "completed",
                    )) && (
                    <ActionButton
                      tone="secondary"
                      size="compact"
                      className="mt-2"
                      disabled={isCleaning}
                      onClick={() => void executeCleanup(completed.action)}
                    >
                      重试该范围清理
                    </ActionButton>
                  )}
                </section>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="text-danger-ink">
              {error}
            </p>
          )}
        </div>
      </SettingCard>
      <SettingCard label="站点权限">
        <div aria-label="站点权限列表" className="space-y-2 px-4 py-3 text-ui-sm">
          {permissions.length === 0 && (
            <p className="text-ink-muted">当前会话没有站点权限记录</p>
          )}
          {permissions.map((permission) => (
            <div
              key={`${permission.origin}:${permission.permissionKind}`}
              className="flex items-center gap-2"
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {permission.origin} · {permission.permissionKind} ·{" "}
                {permission.decision === "allow" ? "已允许" : "已拒绝"}
              </span>
              <ActionButton
                tone="secondary"
                size="compact"
                onClick={() => void changePermission(permission)}
              >
                {permission.decision === "allow" ? "撤销" : "允许"}
              </ActionButton>
            </div>
          ))}
        </div>
      </SettingCard>
    </div>
  );
}
