import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { FileSearchIcon } from "../../../shared/ui/icons.tsx";
import { CodehubError, type CodehubErrorKind } from "../codehub/errors.ts";
import type { CodehubCli } from "../codehub/cli.ts";
import type {
  CodehubInstallProgress,
  CodehubInstallResult,
} from "../../host/types.ts";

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

const installFailures = {
  install: [
    "CodeHub CLI 安装失败",
    "请检查内网连接和 npm 全局安装权限后重试。",
  ],
  timeout: ["CodeHub CLI 安装超时", "请检查内网连接后重试。"],
  verify: [
    "安装后未找到可用的 CodeHub CLI",
    "无法从 npm 全局目录启动 CodeHub CLI。",
  ],
  persist: ["无法保存 CodeHub CLI 路径", "请检查应用数据目录的写入权限。"],
  launch: [
    problemTitles.launch,
    "请检查安装是否完整、当前账号是否有执行权限。",
  ],
  version: [problemTitles.version, "当前版本不支持所需的命令或参数。"],
} as const;

export function CodehubProblem({
  error,
  retry,
  install,
  loadingLabel,
}: {
  error?: Error;
  retry: () => void;
  install?: CodehubCli["install"];
  loadingLabel: string;
}) {
  const kind = error instanceof CodehubError ? error.kind : "unknown";
  const isCliProblem =
    kind === "missing" || kind === "launch" || kind === "version";
  const [progress, setProgress] = useState<CodehubInstallProgress>();
  const [result, setResult] = useState<CodehubInstallResult>();
  const [attempt, setAttempt] = useState(0);
  const started = useRef(-1);
  const retryAfterInstall = useEffectEvent(retry);

  // 安装后重新读取期间保持挂载。若同一版本仍不兼容，等待手动重试。
  useEffect(() => {
    if (!install || !isCliProblem || started.current === attempt) return;
    let active = true;
    const check = async () => {
      // 跳过严格模式下随即清理的首次挂载。
      await Promise.resolve();
      if (!active) return;
      started.current = attempt;
      let next: CodehubInstallResult;
      try {
        next = await install((event) => {
          if (active) setProgress(event);
        });
      } catch {
        next = { installed: false, failure: "install" };
      }
      if (!active) return;
      setResult(next);
      if (next.installed) retryAfterInstall();
    };
    void check();
    return () => {
      active = false;
    };
  }, [attempt, install, isCliProblem]);

  if (!error)
    return (
      <div
        className="flex items-center gap-2 px-3 py-4 text-ui-sm text-ink-mute"
        role="status"
      >
        <Spinner />
        {loadingLabel}
      </div>
    );
  let title = problemTitles[kind];
  let description = kind === "missing" ? undefined : error.message;
  let action = isCliProblem ? "重新检测" : "重试";
  let onClick = retry;
  if (install && isCliProblem) {
    if (!result)
      return (
        <EmptyState
          icon={<Spinner />}
          title={progress?.message || "正在检测 CodeHub CLI…"}
          description={progress?.output}
        />
      );
    if (result.missing?.length) {
      title = "未检测到 Node.js/npm，请先安装后重新检测";
      description = undefined;
    } else if (!result.installed) {
      const failure = result.failure ?? "install";
      [title, description] = installFailures[failure];
      if (failure !== "launch" && failure !== "version") action = "重试安装";
    }
    onClick = () => {
      setProgress(undefined);
      setResult(undefined);
      setAttempt((value) => value + 1);
    };
  }
  return (
    <EmptyState
      role="alert"
      icon={<FileSearchIcon />}
      title={title}
      description={description}
      action={
        <ActionButton size="compact" tone="secondary" onClick={onClick}>
          {action}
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
  install,
  loadingLabel,
  children,
}: {
  load: (signal: AbortSignal) => Promise<T>;
  install?: CodehubCli["install"];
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
  if (result?.kind !== "ready")
    return (
      <CodehubProblem
        error={result?.error}
        loadingLabel={loadingLabel}
        install={install}
        retry={() => setAttempt((value) => value + 1)}
      />
    );
  return children(result.data);
}
