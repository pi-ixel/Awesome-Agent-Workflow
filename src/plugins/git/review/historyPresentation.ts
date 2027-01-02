import type { GitHistoryPage } from "../../host/types.ts";

export type HistoryRow = GitHistoryPage["rows"][number];
export type FileStat = {
  path: string;
  status: string;
  added?: number;
  removed?: number;
  binary?: boolean;
};

export function decorations(raw: string) {
  const refs = raw.split(", ").filter(Boolean);
  const rank = (ref: string) =>
    ref === "HEAD" || ref.startsWith("HEAD -> ")
      ? 0
      : ref.startsWith("tag: ")
        ? 1
        : 2;
  return refs
    .sort((a, b) => rank(a) - rank(b))
    .map((label) => ({
      name: label.replace(/^(?:HEAD -> |tag: )/, ""),
      label,
      tag: label.startsWith("tag: "),
    }));
}

// Both hosts emit the same zero-delimited Git show --raw --numstat --no-renames
// format. Match by full path, including tabs and newlines, never by list index.
export function commitDetail(raw: string) {
  const [hash, parents, author, seconds, subject, message, ...records] =
    raw.split("\0");
  if (
    !hash ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash) ||
    message === undefined ||
    !seconds ||
    !Number.isFinite(Number(seconds))
  )
    return;
  const files = fileStats(records);
  if (!files) return;
  return {
    hash,
    parents: parents?.split(" ").filter(Boolean) ?? [],
    author,
    time: Number(seconds),
    subject,
    message: message.trim(),
    files,
  };
}

export function fileStats(records: string[]) {
  const files = new Map<string, FileStat>();
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!.replace(/^\r?\n/, "");
    if (!record) continue;
    if (record.startsWith(":")) {
      const status = / ([A-Z])$/.exec(record)?.[1];
      const path = records[++i];
      if (!status || !path) return;
      files.set(path, { path, status });
      continue;
    }
    const stat = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(record);
    if (!stat) return;
    const file = files.get(stat[3]!);
    if (!file) return;
    if (stat[1] === "-" || stat[2] === "-") file.binary = true;
    else {
      file.added = Number(stat[1]);
      file.removed = Number(stat[2]);
    }
  }
  return [...files.values()];
}

export function commitTime(seconds: number, now = new Date()) {
  const date = new Date(seconds * 1000);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const two = (n: number) => String(n).padStart(2, "0");
  if (date.toDateString() === now.toDateString())
    return two(date.getHours()) + ":" + two(date.getMinutes());
  if (date.toDateString() === yesterday.toDateString()) return "昨天";
  return (
    (date.getFullYear() === now.getFullYear()
      ? ""
      : String(date.getFullYear()).slice(-2) + "/") +
    two(date.getMonth() + 1) +
    "/" +
    two(date.getDate())
  );
}
