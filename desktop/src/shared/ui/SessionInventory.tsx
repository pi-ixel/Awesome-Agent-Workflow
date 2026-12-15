import { useCallback, useEffect, useRef, useState } from "react";
import type { Inventory } from "../../contracts/agent/inventory.ts";
import { redactText } from "../logging/logPrivacy.ts";
import { ActionButton } from "./controls.tsx";
import { ModalShell } from "./ModalShell.tsx";

/** 用户主动查看时才取清单，配置页和消息发送都不等待它。 */
export function SessionInventory({
  sessionId,
  kind,
  read,
}: {
  sessionId: string;
  kind: "tools" | "skills";
  read: (id: string, kind: "tools" | "skills") => Promise<Inventory>;
}) {
  const request = useRef(0);
  const [result, setResult] = useState<Inventory>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const label = kind === "tools" ? "会话工具" : "会话技能";
  function close() {
    request.current++;
    setPending(false);
    setError(undefined);
    setResult(undefined);
  }
  const refresh = useCallback(async () => {
    const latest = ++request.current;
    setPending(true);
    setError(undefined);
    try {
      const value = await read(sessionId, kind);
      if (latest === request.current) setResult(value);
    } catch (reason) {
      if (latest === request.current)
        setError(
          redactText(reason instanceof Error ? reason.message : "无法获取清单"),
        );
    } finally {
      if (latest === request.current) setPending(false);
    }
  }, [kind, read, sessionId]);
  useEffect(
    () => result?.onInvalidated?.(() => void refresh()),
    [refresh, result],
  );
  return (
    <>
      <ActionButton
        tone="secondary"
        size="compact"
        onClick={() => void refresh()}
      >
        {label}
      </ActionButton>
      {(result || pending || error) && (
        <ModalShell label={label} onDismiss={close}>
          <div className="space-y-3 p-4 text-ui-sm text-ink">
            <header className="flex items-center gap-2">
              <h2 className="mr-auto font-medium">{label}</h2>
              <ActionButton
                tone="secondary"
                size="compact"
                disabled={pending}
                onClick={() => void refresh()}
              >
                刷新
              </ActionButton>
              <ActionButton tone="secondary" size="compact" onClick={close}>
                关闭
              </ActionButton>
            </header>
            {pending && <p role="status">正在向 Agent 查询…</p>}
            {error && (
              <p role="alert" className="text-danger-ink">
                {error}
              </p>
            )}
            {result && (
              <>
                <p className="text-ink-mute">
                  {error ? "上次成功 · 已过期 · " : ""}
                  {
                    {
                      session: "当前会话上报",
                      workspace: "工作区清单",
                      directory: "工作目录清单",
                    }[result.scope]
                  }{" "}
                  · {new Date(result.observedAt).toLocaleTimeString()} ·{" "}
                  {result.names.length} 项
                </p>
                {result.scope !== "session" && (
                  <p>
                    当前 Agent 仅返回目录范围的清单，具体会话的加载情况未知。
                  </p>
                )}
                <ul>
                  {result.names.map((name) => (
                    <li key={name} className="break-all py-1">
                      {name}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </ModalShell>
      )}
    </>
  );
}
