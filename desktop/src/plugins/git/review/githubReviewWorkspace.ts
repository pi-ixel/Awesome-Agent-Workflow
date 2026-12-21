import {
  readColumnWidth,
  saveColumnWidth,
} from "../../../shared/ui/controls/columnWidth.ts";
import { createStore } from "zustand";
import type { HostStorage } from "../../host/types.ts";
import { CodehubError } from "../codehub/errors.ts";
import type { CodehubCli } from "../codehub/cli.ts";
import {
  loadCodehubPersonalInbox,
  isOpenForInspection,
  type GithubRead,
} from "./codehubReview.ts";
import {
  createReviewGroupPreferences,
  type ReviewInbox,
  type LoadReviewInbox,
} from "./reviewGroups.ts";
class ViewerChangedError extends Error {}

interface ReviewSnapshot {
  readonly viewer: string | null;
  readonly inbox:
    | { kind: "idle" | "loading" }
    | { kind: "error"; error: Error }
    | { kind: "ready"; groups: ReviewInbox; refreshing?: boolean };
  readonly notesHidden: boolean;
}

export function createCodehubReviewWorkspace(
  storage: HostStorage,
  cli: CodehubCli,
) {
  const treeWidthKey = "aaw-desktop/layout/review-tree-width/v1";
  const state = createStore<ReviewSnapshot>(() => ({
    viewer: null,
    inbox: { kind: "idle" },
    notesHidden: false,
  }));
  const lifetime = new AbortController();
  const assertOpen = () => lifetime.signal.throwIfAborted();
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

  function resetInbox() {
    pendingInbox?.abort();
    pendingInbox = undefined;
    state.setState({
      notesHidden: false,
      viewer: null,
      inbox: { kind: "idle" },
    });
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

  return {
    state,
    groupPreferences: createReviewGroupPreferences(storage),
    treeWidth: {
      read: () => readColumnWidth(storage, treeWidthKey),
      save: (width: number | null) =>
        saveColumnWidth(storage, treeWidthKey, width ?? 0),
    },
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
