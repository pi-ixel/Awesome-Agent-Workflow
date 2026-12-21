import { useEffect, useState, type ReactNode } from "react";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";

type Result<T> =
  | { readonly kind: "ready"; readonly data: T }
  | { readonly kind: "error"; readonly message: string };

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
              message:
                error instanceof Error
                  ? error.message
                  : "读取 CodeHub 数据失败。",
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
      <EmptyState
        density="compact"
        role="alert"
        title="读取失败"
        description={result.message}
        action={
          <ActionButton
            size="compact"
            tone="secondary"
            onClick={() => setAttempt((value) => value + 1)}
          >
            重试
          </ActionButton>
        }
      />
    );
  return children(result.data);
}
