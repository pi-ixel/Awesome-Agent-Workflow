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
  displayReviewBody,
  githubRepoKey,
  loadCodehubPersonalInbox,
  isOpenForInspection,
  projectOf,
  readGithubPull,
  type GithubRepository,
  type GithubRead,
} from "./codehubReview.ts";
import {
  createReviewGroupPreferences,
  type ReviewInbox,
  type LoadReviewInbox,
} from "./reviewGroups.ts";
class ViewerChangedError extends Error {}

export type IssueTarget = {
  repository: GithubRepository;
  number: number;
  revision: string;
  viewer: string;
};

export type IssueLocation = {
  path: string;
  startLine?: number;
  line: number;
  side: "old" | "new";
  quote: string;
};

export type IssueDraft = IssueLocation & {
  id: string;
  body: string;
  isSending?: boolean;
  isDeliveryUncertain?: boolean;
  needsResendConfirmation?: boolean;
  error?: string;
};

export function issueKey({
  repository,
  number,
  viewer,
  revision,
}: IssueTarget) {
  return JSON.stringify([
    viewer,
    githubRepoKey(repository),
    repository.kind,
    number,
    revision,
  ]);
}

export const issueLimit = 4000;

interface ReviewSnapshot {
  readonly viewer: string | null;
  readonly inbox:
    | { kind: "idle" | "loading" }
    | { kind: "error"; error: Error }
    | { kind: "ready"; groups: ReviewInbox; refreshing?: boolean };
  readonly notesHidden: boolean;
  readonly drafts: Readonly<Record<string, IssueDraft | undefined>>;
  readonly submitted: Readonly<Record<string, string | undefined>>;
}

export function createCodehubReviewWorkspace(
  storage: HostStorage,
  cli: CodehubCli,
) {
  function columnWidth(key: string) {
    return {
      read: () => readColumnWidth(storage, key),
      save: (width: number | null) => saveColumnWidth(storage, key, width ?? 0),
    };
  }
  const state = createStore<ReviewSnapshot>(() => ({
    viewer: null,
    inbox: { kind: "idle" },
    notesHidden: false,
    drafts: {},
    submitted: {},
  }));
  const lifetime = new AbortController();
  const assertOpen = () => lifetime.signal.throwIfAborted();
  let pendingInbox: AbortController | undefined;

  async function verifyViewer(expected?: string, signal?: AbortSignal) {
    const user = await cli.user();
    assertOpen();
    signal?.throwIfAborted();
    // 同名账号不能共用草稿。只有显示名时可读待办，但没有可用于提交的身份。
    const viewer =
      user?.username ?? (user?.id === undefined ? null : "id:" + user.id);
    if (!viewer && !user?.name) throw new CodehubError("auth");
    if (expected && viewer !== expected) {
      throw new ViewerChangedError("CodeHub 账号已变更，请切回原账号后重试。");
    }
    if (!expected) state.setState({ viewer });
  }
  const read: GithubRead = { codehub: cli };

  function resetInbox() {
    pendingInbox?.abort();
    pendingInbox = undefined;
    state.setState({
      notesHidden: false,
      drafts: {},
      submitted: {},
      viewer: null,
      inbox: { kind: "idle" },
    });
  }

  // 草稿只留在本次工作台内，切换请求时保留，切换账号时一并清空。
  function setDraft(key: string, draft?: IssueDraft) {
    const drafts = { ...state.getState().drafts };
    if (draft) drafts[key] = draft;
    else delete drafts[key];
    state.setState({ drafts });
  }

  async function submitIssue(target: IssueTarget) {
    const key = issueKey(target);
    const draft = state.getState().drafts[key];
    if (
      !draft ||
      state.getState().viewer !== target.viewer ||
      draft.isSending ||
      !draft.body.trim() ||
      draft.body.length > issueLimit
    )
      return;
    const { viewer, repository, number, revision } = target;
    const { host } = repository;
    const project = projectOf(repository);
    const marker = `<!-- aaw-review:${draft.id} -->`;
    const pending = { ...draft, isSending: true, error: undefined };
    setDraft(key, pending);
    const isCurrent = () =>
      state.getState().viewer === viewer &&
      state.getState().drafts[key] === pending;
    let hasAttemptedCreate = false;
    try {
      if (!host || !revision || !viewer)
        throw new Error("缺少站点、版本或账号信息，请重新打开请求。");
      await verifyViewer(viewer);
      if (!isCurrent()) return;
      // 超时后即使已确认重发，也要再查一次，避免刚写入的 Issue 重复创建。
      const existing =
        draft.isDeliveryUncertain &&
        commentsOf(await cli.threads(project, number, host)).find((comment) =>
          comment.body.includes(marker),
        );
      if (!isCurrent()) return;
      if (existing && existing.user?.login !== viewer)
        throw new Error(
          "已找到相同标记的 Issue，无法确认作者为当前账号。请刷新核对。",
        );
      if (existing && displayReviewBody(existing).trim() !== draft.body.trim())
        throw new Error(
          "上次提交的 Issue 已存在，本次修改尚未提交。请刷新核对，取消后可重新提 Issue。",
        );
      if (!existing) {
        // 列表有数量上限，且服务端刚完成的写入可能还不可见。
        if (draft.isDeliveryUncertain && !draft.needsResendConfirmation) {
          setDraft(key, {
            ...draft,
            isSending: false,
            needsResendConfirmation: true,
            error:
              "上次提交可能已成功，当前列表中未找到。请先在 CodeHub 核对，确认没有重复后再提交。",
          });
          return;
        }
        const current = await readGithubPull(
          repository,
          number,
          lifetime.signal,
          read,
        );
        if (!isCurrent()) return;
        if (current.state !== "open" || current.head.sha !== revision)
          throw new Error("请求已更新或关闭，请重新打开最新版本后再提 Issue。");
        // 读回讨论和核对版本期间，用户仍可能在桌面端以外切换 CLI 账号。
        await verifyViewer(viewer);
        if (!isCurrent()) return;
        hasAttemptedCreate = true;
        await cli.createReview(
          project,
          number,
          {
            path: draft.path,
            startLine: draft.startLine,
            line: draft.line,
            side: draft.side,
            body: draft.body.trim() + "\n\n" + marker,
          },
          host,
        );
      }
      if (!isCurrent()) return;
      // 提交期间可能切走再回来，由当前挂载的请求页面刷新 Issue 列表。
      state.setState((previous) => {
        const drafts = { ...previous.drafts };
        delete drafts[key];
        return { drafts, submitted: { ...previous.submitted, [key]: marker } };
      });
      return marker;
    } catch (error) {
      if (!isCurrent()) return;
      const isRejected =
        error instanceof CodehubError &&
        ["permission", "auth", "missing", "version"].includes(error.kind);
      // 新一次尝试被拒绝，不能据此排除更早的写入已经成功。
      setDraft(key, {
        ...draft,
        isSending: false,
        isDeliveryUncertain:
          draft.isDeliveryUncertain || (hasAttemptedCreate && !isRejected),
        needsResendConfirmation: false,
        error:
          error instanceof Error
            ? error.message
            : "提交 Issue 失败，请稍后重试。",
      });
    }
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
      if (cause instanceof ViewerChangedError) resetInbox();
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

  return {
    state,
    groupPreferences: createReviewGroupPreferences(storage),
    treeWidth: columnWidth("aaw-desktop/layout/review-tree-width/v1"),
    notesWidth: columnWidth("aaw-desktop/layout/review-notes-width/v1"),
    editIssue(key: string, draft?: IssueDraft) {
      const current = state.getState().drafts[key];
      if (current?.isSending) return;
      if (draft && current?.id === draft.id && current.isDeliveryUncertain) {
        setDraft(key, {
          ...draft,
          isDeliveryUncertain: true,
          needsResendConfirmation: false,
          error: "上次提交结果尚未确认，请先核对 Issue 列表。",
        });
      } else setDraft(key, draft);
    },
    submitIssue,
    read,
    openInbox,
    resetInbox,
    setNotesHidden(hidden: boolean) {
      state.setState({ notesHidden: hidden });
    },
    dispose() {
      resetInbox();
      lifetime.abort();
    },
  };
}
export type GithubReviewWorkspace = ReturnType<
  typeof createCodehubReviewWorkspace
>;
