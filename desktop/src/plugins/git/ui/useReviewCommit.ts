import { useState, useMemo, useEffect } from "react";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { GitChange, GitSnapshot, GitReply } from "../../host/types.ts";
import { changeKey } from "../review/review.ts";
import {
  commitBlock,
  bindCommit,
  toFiles,
  type Picks,
} from "../review/commitSelection.ts";
import type { ProjectGitQuery } from "../types.ts";

export type ReviewSelection = {
  picks: Picks;
  block: (file: GitChange) => string;
  update: (next: Picks) => void;
  pending: boolean;
};

export function useReviewCommit(
  data: GitSnapshot,
  execute: ProjectGitQuery["execute"],
  active: boolean,
  pending: boolean,
  resetError: () => void,
) {
  const [picks, set] = useState<Picks>(new Map());
  const [branch, remember] = useState(data.branch);
  const staged = useMemo(
    () =>
      new Set(
        data.changes.filter((c) => c.source === "staged").map((c) => c.path),
      ),
    [data],
  );
  const block = (file: GitChange) => commitBlock(file, staged);
  const selected = data.changes.filter(
    (c) => picks.has(changeKey(c)) && !block(c),
  );
  if (branch !== data.branch) {
    remember(data.branch);
    set(new Map());
  } else if (selected.length !== picks.size)
    set(new Map(selected.map((c) => [changeKey(c), picks.get(changeKey(c))!])));
  const selection: ReviewSelection = {
    picks,
    pending,
    block,
    update: (next) => {
      resetError();
      set(next);
    },
  };
  const filesKey =
    active && selected.length ? JSON.stringify(toFiles(selected)) : "";
  const [attempt, retry] = useState(0);
  const [snapshot, save] = useState<{
    data: GitSnapshot;
    filesKey: string;
    attempt: number;
    reply?: GitReply;
    error?: string;
  }>();
  useEffect(() => {
    if (!filesKey || !execute) return;
    let current = true;
    const timer = setTimeout(() => {
      void execute({
        kind: "preview",
        files: JSON.parse(filesKey) as ReturnType<typeof toFiles>,
      }).then(
        (reply) => {
          if (current) save({ filesKey, data, attempt, reply });
        },
        (reason) => {
          if (current)
            save({
              filesKey,
              data,
              attempt,
              error: describeUnknownError(reason),
            });
        },
      );
    }, 160);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [filesKey, data, execute, attempt]);
  if (snapshot && (snapshot.data !== data || snapshot.filesKey !== filesKey))
    save(undefined);
  const latest =
    snapshot?.data === data &&
    snapshot.filesKey === filesKey &&
    snapshot.attempt === attempt
      ? snapshot
      : undefined;
  const preview = latest?.reply;
  const bound = useMemo(() => {
    if (!preview) return;
    try {
      return bindCommit(
        preview,
        data.changes.filter((c) => picks.has(changeKey(c))),
        picks,
      );
    } catch (reason) {
      return { error: describeUnknownError(reason) };
    }
  }, [preview, data, picks]);
  const ready = bound && "files" in bound ? bound : undefined;
  const issue =
    latest?.error ?? (bound && "error" in bound ? bound.error : undefined);
  return {
    selection,
    selected,
    preview,
    ready,
    issue,
    retry: () => retry((i) => i + 1),
    clear: () => set(new Map()),
  };
}
