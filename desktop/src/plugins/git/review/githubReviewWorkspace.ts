import {
  readColumnWidth,
  saveColumnWidth,
} from "../../../shared/ui/controls/columnWidth.ts";
import { createStore } from "zustand";
import type { HostStorage } from "../../host/types.ts";
import { CodehubError } from "../codehub/errors.ts";
import type { CodehubCli } from "../codehub/cli.ts";
import {
  commentsOf,
  loadCodehubPersonalInbox,
  isOpenForInspection,
  projectOf,
  readGithubPull,
  type GithubRead,
} from "./codehubReview.ts";
import {
  inspectRequest,
  inspectionKey,
  mergeInspectionDrafts,
  type InspectionAssistant,
  type InspectionBatch,
  type InspectionResult,
} from "./inspection.ts";
import {
  createReviewGroupPreferences,
  type ReviewInbox,
  type LoadReviewInbox,
  type ReviewItem,
} from "./reviewGroups.ts";
import {
  createGithubDraftStorage,
  visibleReviewDrafts,
  githubCommentBody,
  githubDraftKey,
  reviewBodyLimit,
  reviewMarker,
  reviewTitleLimit,
  type GithubDraft,
  type GithubDraftScope,
  type GithubReviewText,
} from "./githubReviewDrafts.ts";

class ViewerChangedError extends Error {}

interface ReviewSnapshot {
  readonly viewer: string | null;
  readonly inbox:
    | { kind: "idle" | "loading" }
    | { kind: "error"; error: Error }
    | { kind: "ready"; groups: ReviewInbox; refreshing?: boolean };
  readonly batch: InspectionBatch | null;
  readonly scopes: Readonly<Record<string, readonly GithubDraft[]>>;
  readonly publishing: Readonly<Record<string, true | undefined>>;
}

export function createCodehubReviewWorkspace(
  storage: HostStorage,
  cli: CodehubCli,
  isAiInspectionEnabled = false,
) {
  const drafts = createGithubDraftStorage(storage);
  const treeWidthKey = "aaw-desktop/layout/review-tree-width/v1";
  const state = createStore<ReviewSnapshot>(() => ({
    viewer: null,
    inbox: { kind: "idle" },
    batch: null,
    scopes: {},
    publishing: {},
  }));
  const lifetime = new AbortController();
  const assertOpen = () => lifetime.signal.throwIfAborted();
  const get = (scope: GithubDraftScope) =>
    state.getState().scopes[githubDraftKey(scope)] ?? drafts.read(scope);
  // 仅过滤读取结果，保存人工批注时仍保留此前生成的 AI 草稿。
  const readDrafts = (scope: GithubDraftScope) =>
    visibleReviewDrafts(get(scope), isAiInspectionEnabled);
  const save = (scope: GithubDraftScope, next: readonly GithubDraft[]) => {
    drafts.save(scope, next);
    state.setState((current) => ({
      scopes: { ...current.scopes, [githubDraftKey(scope)]: next },
    }));
  };
  const update = (
    scope: GithubDraftScope,
    id: string,
    transform: (draft: GithubDraft) => GithubDraft,
  ) =>
    save(
      scope,
      get(scope).map((draft) => (draft.id === id ? transform(draft) : draft)),
    );
  let pendingInbox: AbortController | undefined;

  async function verifyViewer(expected?: string, signal?: AbortSignal) {
    const user = await cli.user();
    assertOpen();
    signal?.throwIfAborted();
    const viewer = user?.username ?? user?.name ?? user?.id?.toString() ?? null;
    if (!viewer) throw new CodehubError("auth");
    if (expected && viewer !== expected) {
      throw new ViewerChangedError("CodeHub 账号已变更，请切回原账号后重试。");
    }
    if (!expected) state.setState({ viewer });
  }
  const read: GithubRead = { codehub: cli };
  let active: AbortController | undefined;

  function resetInspection() {
    active?.abort();
    active = undefined;
    state.setState({ batch: null });
  }

  function resetInbox() {
    pendingInbox?.abort();
    pendingInbox = undefined;
    resetInspection();
    state.setState({ viewer: null, inbox: { kind: "idle" } });
  }

  // 侧栏常驻，只有用户打开工作区才读取个人待办。重复进入复用本次账号的结果。
  async function openInbox(
    accountId: string,
    load?: LoadReviewInbox,
    isRetry = false,
  ) {
    const { inbox, viewer } = state.getState();
    if (
      pendingInbox ||
      lifetime.signal.aborted ||
      (!isRetry && inbox.kind !== "idle")
    )
      return;
    const controller = new AbortController();
    pendingInbox = controller;
    const { signal } = controller;
    const previous = inbox.kind === "ready" ? inbox : undefined;
    state.setState({
      inbox: previous ? { ...previous, refreshing: true } : { kind: "loading" },
    });
    try {
      await verifyViewer(previous ? (viewer ?? undefined) : undefined, signal);
      const groups = load
        ? await load(accountId, signal)
        : await loadCodehubPersonalInbox(signal, read);
      signal.throwIfAborted();
      state.setState({
        inbox: {
          kind: "ready",
          groups: load
            ? {
                ...groups,
                inspection: groups.inspection.filter(isOpenForInspection),
              }
            : groups,
        },
      });
    } catch (cause) {
      if (signal.aborted) return;
      const error =
        cause instanceof Error ? cause : new CodehubError("unknown");
      if (
        previous &&
        !(cause instanceof ViewerChangedError) &&
        viewer === state.getState().viewer
      ) {
        state.setState({
          inbox: {
            kind: "ready",
            groups: {
              ...previous.groups,
              warning: "刷新失败，保留上次结果。" + error.message,
            },
          },
        });
      } else {
        state.setState({ inbox: { kind: "error", error } });
      }
    } finally {
      if (pendingInbox === controller) pendingInbox = undefined;
    }
  }

  async function run(
    items: readonly ReviewItem[],
    assist: InspectionAssistant,
  ) {
    const viewer = state.getState().viewer;
    if (
      !isAiInspectionEnabled ||
      !viewer ||
      active ||
      !items.length ||
      lifetime.signal.aborted
    )
      return;
    const queue = new Map(items.map((item) => [inspectionKey(item), item]));
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    const results: Record<string, InspectionResult> = {};
    const report = (
      phase: InspectionBatch["phase"],
      current?: InspectionBatch["current"],
    ) => {
      if (active === controller)
        state.setState({
          batch: { phase, total: queue.size, results: { ...results }, current },
        });
    };
    try {
      for (const [key, item] of queue) {
        if (signal.aborted) break;
        results[key] = { state: "running" };
        const startedAt = Date.now();
        report("running", {
          item,
          startedAt,
          updatedAt: startedAt,
          phase: "reading",
        });
        try {
          await verifyViewer(viewer);
          signal.throwIfAborted();
          const { revision, suggestions, skipped } = await inspectRequest(
            item,
            read,
            assist,
            signal,
            (progress) => {
              if (!signal.aborted && results[key]?.state === "running")
                report("running", {
                  item,
                  startedAt,
                  updatedAt: Date.now(),
                  ...progress,
                });
            },
          );
          await verifyViewer(viewer);
          signal.throwIfAborted();
          const scope = {
            viewer,
            repository: item.repository,
            number: item.number,
            revision,
          };
          const before = get(scope);
          const next = mergeInspectionDrafts(before, suggestions);
          const generated = next.length - before.length;
          if (generated) save(scope, next);
          results[key] = { state: "done", generated, skipped, revision };
        } catch (cause) {
          if (signal.aborted) {
            delete results[key];
            break;
          }
          results[key] = {
            state: "failed",
            message:
              cause instanceof Error ? cause.message : "检视失败，请重试。",
          };
          if (
            cause instanceof ViewerChangedError ||
            state.getState().viewer !== viewer
          ) {
            controller.abort();
            break;
          }
        }
      }
    } finally {
      report(signal.aborted ? "stopped" : "done");
      if (active === controller) active = undefined;
    }
  }
  function validate(input: GithubReviewText) {
    const title = input.title.trim(),
      body = input.body.trim();
    if (
      !body ||
      title.length > reviewTitleLimit ||
      body.length > reviewBodyLimit
    )
      throw new Error("请输入有效的批注标题和正文。");
    return { title, body };
  }
  return {
    state,
    groupPreferences: createReviewGroupPreferences(storage),
    treeWidth: {
      read: () => readColumnWidth(storage, treeWidthKey),
      save: (width: number | null) =>
        saveColumnWidth(storage, treeWidthKey, width ?? 0),
    },
    read,
    isAiInspectionEnabled,
    readDrafts,
    connect: () => verifyViewer(),
    openInbox,
    resetInbox,
    load(scope: GithubDraftScope) {
      const key = githubDraftKey(scope);
      if (state.getState().scopes[key] === undefined)
        state.setState((current) => ({
          scopes: { ...current.scopes, [key]: drafts.read(scope) },
        }));
    },

    add(scope: GithubDraftScope, draft: GithubDraft, input: GithubReviewText) {
      assertOpen();
      save(scope, [
        ...get(scope),
        { ...draft, ...validate(input), state: "pending" },
      ]);
    },
    edit(scope: GithubDraftScope, id: string, input: GithubReviewText) {
      assertOpen();
      if (state.getState().publishing[id]) return;
      const text = validate(input);
      update(scope, id, (draft) =>
        draft.state === "pending" ? { ...draft, ...text } : draft,
      );
    },
    skip(scope: GithubDraftScope, id: string, isSkipped: boolean) {
      assertOpen();
      if (state.getState().publishing[id]) return;
      update(scope, id, (draft) =>
        draft.state === "published"
          ? draft
          : {
              ...draft,
              state: isSkipped ? "skipped" : "pending",
            },
      );
    },
    async publish(scope: GithubDraftScope, id: string) {
      assertOpen();
      if (!scope.revision.trim())
        throw new Error("缺少提交版本，无法发布批注。请刷新请求。");
      const draft = readDrafts(scope).find(
        (note) => note.id === id && note.state === "pending",
      );
      if (!draft || state.getState().publishing[id]) return;
      state.setState((current) => ({
        publishing: { ...current.publishing, [id]: true },
      }));
      try {
        await verifyViewer(scope.viewer);
        const { repository, number, revision } = scope;

        const project = projectOf(repository);
        const find = async () => {
          const threads = await cli.threads(project, number, repository.host);
          assertOpen();
          return commentsOf(threads).find(
            (comment) =>
              comment.body.trimEnd().endsWith(reviewMarker(id)) &&
              (!comment.user || comment.user.login === scope.viewer),
          );
        };
        // 超时后可能已经写入。重试先按草稿标记回查，避免重复发布。
        let result = await find();
        if (!result) {
          const pr = await readGithubPull(
            repository,
            number,
            lifetime.signal,
            read,
          );
          if (pr.head.sha !== revision || pr.state !== "open")
            throw new Error("请求已更新或关闭，请打开最新版本后再审查。");
          assertOpen();
          await cli.createReview(
            project,
            number,
            {
              body: githubCommentBody(draft),
              path: draft.path,
              line: String(draft.line),
              side: draft.side === "LEFT" ? "old" : "new",
            },
            repository.host,
          );
          result = await find();
          if (!result)
            throw new Error("提交后暂未读到批注，请刷新确认。草稿已保留。");
        }
        update(scope, id, (note) => ({ ...note, state: "published" }));
        return result;
      } finally {
        state.setState((current) => {
          const publishing = { ...current.publishing };
          delete publishing[id];
          return { publishing };
        });
      }
    },

    async reply(scope: GithubDraftScope, discussion: string, body: string) {
      await verifyViewer(scope.viewer);
      await cli.reply(
        projectOf(scope.repository),
        scope.number,
        discussion,
        body,
        scope.repository.host,
      );
    },
    async resolve(
      scope: GithubDraftScope,
      discussion: string,
      resolved: boolean,
    ) {
      await verifyViewer(scope.viewer);
      await cli.resolve(
        projectOf(scope.repository),
        scope.number,
        discussion,
        resolved,
        scope.repository.host,
      );
    },
    run,
    cancelInspection(this: void) {
      active?.abort();
    },
    resetInspection,
    dispose() {
      resetInbox();
      lifetime.abort();
    },
  };
}
export type GithubReviewWorkspace = ReturnType<
  typeof createCodehubReviewWorkspace
>;
