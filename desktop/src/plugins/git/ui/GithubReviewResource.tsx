import { useEffect, useState, type ReactNode } from "react";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { FileSearchIcon } from "../../../shared/ui/icons.tsx";
import { CodehubError, type CodehubErrorKind } from "../codehub/errors.ts";

const problemTitles: Record<CodehubErrorKind, string> = {
  missing: "未检测到 CodeHub CLI",
  launch: "无法启动 CodeHub CLI",
  version: "需要更新 CodeHub CLI",
  auth: "请重新登录 CodeAgent",
  permission: "CodeHub 访问受限",
  network: "无法连接 CodeHub",
  timeout: "CodeHub 请求超时",
  unknown: "暂时无法读取 CodeHub 数据",
};

export function CodehubProblem({
  error,
  retry,
}: {
  error: Error;
  retry: () => void;
}) {
  const kind = error instanceof CodehubError ? error.kind : "unknown";
  return (
    <EmptyState
      role="alert"
      icon={<FileSearchIcon />}
      title={problemTitles[kind]}
      description={kind === "missing" ? undefined : error.message}
      action={
        <ActionButton size="compact" tone="secondary" onClick={retry}>
          {kind === "missing" || kind === "launch" || kind === "version"
            ? "重新检测"
            : "重试"}
        </ActionButton>
      }
    />
  );
}

type Result<T> =
  | { readonly kind: "ready"; readonly data: T }
  | { readonly kind: "error"; readonly error: Error };

export function GithubReviewResource<T>({
  load,
  loadingLabel,
  children,
}: {
  load: (signal: AbortSignal) => Promise<T>;
  loadingLabel: string;
  children: (data: T) => ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    load: typeof load;
    attempt: number;
    result: Result<T>;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setSnapshot({ load, attempt, result: { kind: "ready", data } });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setSnapshot({
            load,
            attempt,
            result: {
              kind: "error",
              error:
                error instanceof Error ? error : new CodehubError("unknown"),
            },
          });
      },
    );
    return () => controller.abort();
  }, [load, attempt]);

  const result =
    snapshot?.load === load && snapshot.attempt === attempt
      ? snapshot.result
      : undefined;
  if (!result)
    return (
      <div
        className="flex items-center gap-2 px-3 py-4 text-ui-sm text-ink-mute"
        role="status"
      >
        <Spinner />
        {loadingLabel}
      </div>
    );
  if (result.kind === "error")
    return (
      <CodehubProblem
        error={result.error}
        retry={() => setAttempt((value) => value + 1)}
      />
    );
  return children(result.data);
}
