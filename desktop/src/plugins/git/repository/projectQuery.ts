import { pullOptions } from "../../../shared/git/pullOptions.ts";
import { blameRows } from "./blame.ts";
import {
  normalizePath,
  insidePath,
  isRemoteProjectPath,
} from "../../../shared/panelPaths.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { GitAction, GitHost, GitReply } from "../../host/types.ts";
import type { ProjectGitQuery, ProjectGitState } from "../types.ts";

function redact(value: string) {
  return value
    .replace(
      /(?:authorization|proxy-authorization)\s*:[^\r\n]*|[a-z]+:\/\/\S+|(?:bearer|token|password|secret|access_token|private[-_]token|x-api-key)["']?[=:\s]+(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]+)|(?:gh[pousr]_|github_pat_)\w+/gi,
      "[已隐藏]",
    )
    .slice(0, 600);
}
// Never log user content, URLs, patches or authorization tokens.
function operationLabel(a: GitAction) {
  switch (a.kind) {
    case "fetch":
      return "git fetch " + (a.prune ? "--prune " : "--no-prune ") + a.remote;
    case "pull":
      return ["git pull",...pullOptions(a),a.remote,a.branch].join(" ");
    case "push":
      return (
        "git push " +
        (a.force ? "--force-with-lease " : "") +
        a.remote +
        " HEAD:refs/heads/" +
        a.branch
      );
    case "switch":
      return "git switch " + a.branch;
    case "commit":
      return a.amend ? "git commit --amend" : "git commit";
    case "delete":
      return a.token ? "git branch -d " + a.branch : "预览删除 " + a.branch;
    case "reset":
      return (
        (a.token ? "" : "预览 ") + "git reset --" + a.mode + " " + a.target
      );
    case "integrate":
      return "git " + a.mode + " " + a.target;
    case "resume":
      return "git " + a.operation + " --" + a.step;
    case "stash":
      return "git stash " + (a.step === "preview" ? "show" : a.step);
    default:
      return a.kind;
  }
}
const closedSnapshot: ProjectGitState = { loading: false };

/** 一个项目一份状态查询和监听；最后一个订阅者离开后释放原生资源。 */
export function createProjectGitQuery(
  project: string,
  services: Pick<
    GitHost,
    "status" | "watch" | "branches" | "action" | "history" | "inspect"
  >,
  lifecycle?: {
    isActive(): boolean;
    track(dispose: () => void): () => void;
  },
) {
  // Branches are requested only by the open picker or panel. Invalidation
  // drops the shared promise, so a late response cannot overwrite a newer read.
  let refs: ReturnType<NonNullable<GitHost["branches"]>> | undefined;
  let expires = 0;
  const branches =
    services.branches &&
    (() => {
      if (disposed || lifecycle?.isActive() === false)
        return Promise.reject(new Error("Git service is disposed"));
      if (refs && Date.now() < expires) return refs;
      const request = services.branches!(project);
      refs = request;
      expires = Date.now() + 10_000;
      void request.then(
        (rows) => {
          if (refs === request && rows.length > 1000) refs = undefined;
        },
        () => {
          if (refs === request) refs = undefined;
        },
      );
      return request;
    });
  let epoch = 0;
  let page:
    | { key: string; promise: ReturnType<NonNullable<GitHost["history"]>> }
    | undefined;
  let state: ProjectGitState = { loading: true };
  const listeners = new Set<() => void>();
  let disposed = false;
  let writing = false;
  let generation = 0,
    started = false;
  let watchKey = "",
    watchGeneration = 0;
  let stopWatch: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstInvalidation = 0;
  let registrationError: string | undefined;
  let activeTask: Promise<void> | undefined;
  let queuedTask: Promise<void> | undefined;
  let untrack: (() => void) | undefined;
  const publish = (next: ProjectGitState): void => {
    state = {
      log: state.log,
      ...next,
      watchError:
        [next.data?.watchWarning, registrationError]
          .filter(Boolean)
          .join("；") || undefined,
    };
    listeners.forEach((listener) => listener());
  };
  const invalidate = (): void => {
    epoch++;
    page = undefined;
    refs = undefined;
    if (!started) return;
    firstInvalidation ||= Date.now();
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        firstInvalidation = 0;
        void refresh();
      },
      Math.min(300, Math.max(0, 2000 - (Date.now() - firstInvalidation))),
    );
  };
  let lastStatusAt = 0;
  const onFocus = (): void => {
    // A healthy local watcher already invalidates on edits. Keep a fallback
    // for missed notifications after a long absence or watcher failure.
    if (
      stopWatch &&
      !state.watchError &&
      !state.error &&
      !state.data?.statsWarning &&
      !isRemoteProjectPath(project) &&
      performance.now() - lastStatusAt < 30_000
    )
      return;
    invalidate();
  };
  const watch = (paths: string[]): void => {
    const signature = JSON.stringify(paths);
    if (signature === watchKey) return;
    watchKey = signature;
    const version = ++watchGeneration;
    stopWatch?.();
    stopWatch = undefined;
    if (!paths.length) {
      registrationError = undefined;
      publish({ ...state });
      return;
    }
    const current = (): boolean => started && version === watchGeneration;
    const fail = (error: string): void => {
      if (!current()) return;
      // 注册失败与运行时错误都使本代失效：下一次状态刷新可以重新监听。
      // 先推进代际再停止旧监听，避免它的回调或迟到的注册结果覆盖新监听。
      watchGeneration++;
      watchKey = "";
      const stop = stopWatch;
      stopWatch = undefined;
      stop?.();
      registrationError = `自动监听失败：${error}；可手动刷新`;
      publish({ ...state });
    };
    void services
      .watch(
        paths.map((path) => ({ path, recursive: true })),
        () => {
          if (current()) invalidate();
        },
        fail,
      )
      .then((stop) => {
        if (!current()) stop();
        else {
          stopWatch = stop;
          registrationError = undefined;
          publish({ ...state });
          invalidate();
        }
      })
      .catch((error: unknown) => fail(describeUnknownError(error)));
  };
  const refresh = (): Promise<void> => {
    epoch++;
    page = undefined;
    refs = undefined;
    if (!started) return Promise.resolve();
    const version = generation;
    // A caller waits only for the read it requested. New filesystem events
    // must not extend an earlier operation's pending state indefinitely.
    if (activeTask) {
      queuedTask ??= activeTask.then(() => {
        if (version !== generation) return;
        queuedTask = undefined;
        return refresh();
      });
      return queuedTask;
    }
    publish({ ...state, loading: !state.data, error: undefined });
    activeTask = services
      .status(project)
      .then((data) => {
        if (!started || version !== generation) return;
        lastStatusAt = performance.now();
        publish({ data, loading: false });
        watch(data.watchPaths);
      })
      .catch((error: unknown) => {
        if (started && version === generation)
          publish({
            ...state,
            loading: false,
            error: describeUnknownError(error),
          });
      })
      .finally(() => {
        if (version === generation) activeTask = undefined;
      });
    return activeTask;
  };
  let background: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    epoch++;
    page = undefined;
    clearInterval(background);
    refs = undefined;
    started = false;
    untrack?.();
    untrack = undefined;
    generation++;
    watchGeneration++;
    activeTask = undefined;
    queuedTask = undefined;
    watchKey = "";
    firstInvalidation = 0;
    clearTimeout(timer);
    stopWatch?.();
    stopWatch = undefined;
    registrationError = undefined;
    window.removeEventListener("focus", onFocus);
    state = { loading: !disposed };
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    listeners.clear();
    stop();
  }
  let enabled = true;
  let fetching = false;
  const schedule = () => {
    clearInterval(background);
    if (!started || !enabled || !view.execute) return;
    background = setInterval(() => {
      if (
        writing ||
        fetching ||
        !state.data?.repoRoot ||
        !!state.error ||
        document.hidden ||
        !view.execute
      )
        return;
      const remote = state.data?.upstream?.split("/")[0] || "origin";
      fetching = true;
      void view
        .execute({ kind: "fetch", remote, prune: false })
        .catch(() => undefined)
        .finally(() => {
          fetching = false;
        });
    }, 600_000);
  };
  const view: ProjectGitQuery = {
    autoFetch: () => enabled,
    setAutoFetch: (value) => {
      enabled = value;
      schedule();
    },
    execute:
      services.action &&
      (async (action) => {
        if (disposed || lifecycle?.isActive() === false)
          throw new Error("Git service is disposed");
        const write =
          !(action.kind === "delete" && !action.token) &&
          !(action.kind === "reset" && !action.token) &&
          !(action.kind === "fileChange" && !action.token) &&
          !(action.kind === "stash" && action.step === "preview") &&
          !(action.kind === "remoteAddress" && (action.step === "list" || action.step === "test")) &&
          ![
            "cloneStatus",
            "cloneBranches",
            "assistWorkspace",
            "worktrees",
            "worktreeInfo",
            "worktreeTarget",
            "stashes",
            "conflict",
            "preview",
            "previewPush",
            "compare",
            "remotes",
          ].includes(action.kind);
        if (write && writing)
          throw new Error("当前仓库正在执行 Git 操作，请稍后重试");
        if (write) writing = true;
        const started = performance.now();
        const command = redact(operationLabel(action));
        const record = (
          ok: boolean,
          detail: string,
          trail?: GitReply["commands"],
        ) => {
          const code = /^Git [^ ]+ 失败（(-?\d+)）/.exec(detail);
          if (!disposed && listeners.size)
            publish({
              ...state,
              log: [
                ...(trail?.length
                  ? [...trail].reverse().map((row) => ({
                      command:
                        row.command === command.split(" ").slice(0, 2).join(" ")
                          ? command
                          : redact(row.command),
                      ok: row.exitCode === 0,
                      ms: row.ms,
                      exitCode: row.exitCode,
                      detail: redact(detail + " · " + row.detail),
                    }))
                  : [
                      {
                        command,
                        exitCode: ok ? 0 : code ? Number(code[1]) : null,
                        ok,
                        ms: Math.round(performance.now() - started),
                        detail,
                      },
                    ]),
                ...(state.log ?? []),
              ].slice(0, 30),
            });
        };
        try {
          const result = await services.action!(project, action);
          // 只记录操作摘要，预览补丁、文件正文和模型上下文不进入日志。
          const summary = [
            "fetch",
            "pull",
            "push",
            "switch",
            "commit",
            "resolve",
            "resume",
          ].includes(action.kind)
            ? redact(result.text)
            : "";
          record(true, summary || "完成", result.commands);
          return result;
        } catch (error) {
          const message = redact(describeUnknownError(error));
          record(false, message);
          // The original error may contain credentials. Keep it out of the UI error chain.
          return Promise.reject(new Error(message));
        } finally {
          if (write) {
            try {
              await refresh();
            } finally {
              writing = false;
            }
          }
        }
      }),
    inlineBlame: services.inspect
      ? async (file) => {
          if (disposed || lifecycle?.isActive() === false)
            throw new Error("Git service is disposed");
          const { repoRoot } = state.data ?? (await services.status(project));
          if (
            !repoRoot ||
            !insidePath(repoRoot, file) ||
            !insidePath(project, file)
          )
            throw new Error("文件不属于当前 Git 项目");
          const path = normalizePath(file).slice(
            normalizePath(repoRoot).replace(/\/$/, "").length + 1,
          );
          const raw = await view.inspect!({ kind: "blame", path, hash: "" });
          return blameRows(raw);
        }
      : undefined,
    inspect: services.inspect
      ? async (request) => {
          if (disposed || lifecycle?.isActive() === false)
            throw new Error("Git service is disposed");
          return services.inspect!(project, request);
        }
      : undefined,
    history: services.history
      ? (query) => {
          if (disposed || lifecycle?.isActive() === false)
            return Promise.reject(new Error("Git service is disposed"));
          const key = JSON.stringify(query);
          if (page?.key === key) return page.promise;
          const version = epoch;
          const promise = services.history!(project, query).then((result) => {
            if (version !== epoch)
              throw new DOMException("历史查询已过期", "AbortError");
            return result;
          });
          page = { key, promise };
          void promise.catch(() => {
            if (page?.promise === promise) page = undefined;
          });
          return promise;
        }
      : undefined,
    branches,
    getSnapshot: () =>
      lifecycle?.isActive() === false ? closedSnapshot : state,
    refresh,
    invalidate,
    subscribe: (listener: () => void) => {
      if (disposed || lifecycle?.isActive() === false) return () => {};
      listeners.add(listener);
      if (!started) {
        started = true;
        schedule();
        untrack = lifecycle?.track(dispose);
        generation++;
        queueMicrotask(() => void refresh());
        window.addEventListener("focus", onFocus);
      }
      return () => {
        listeners.delete(listener);
        // StrictMode 同步重放订阅不释放；真正离开后迟到注册/响应均失效。
        queueMicrotask(() => {
          if (!listeners.size && started) stop();
        });
      };
    },
  };
  return {
    view,
    isActive: () => started,
    dispose,
  };
}
