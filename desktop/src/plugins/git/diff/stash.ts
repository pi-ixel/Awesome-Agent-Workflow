import { parsePatch } from "./patch.ts";

export type SavedChange = {
  id: string;
  branch: string;
  message: string;
  time: number;
};

export function savedChanges(text: string): SavedChange[] {
  return text.split(/\r?\n/).flatMap((row) => {
    const entry = /^([0-9a-f]{40,64}) (?:([0-9]{9,}) )?(.*)$/.exec(row);
    if (!entry) return [];
    const subject = entry[3]!;
    const source = /^(?:WIP on|On) (.+?): (.*)$/.exec(subject);
    return [
      {
        id: entry[1]!,
        time: Number(entry[2] ?? 0) * 1000,
        branch: source?.[1] || "—",
        message: source?.[2] || subject || "未填写备注",
      },
    ];
  });
}

export function savedTime(time: number, now: number) {
  if (!time) return "—";
  const minutes = Math.floor((now - time) / 60000);
  if (minutes >= 0 && minutes < 60)
    return minutes ? minutes + " 分钟前" : "刚刚";
  if (minutes >= 60 && minutes < 180)
    return Math.floor(minutes / 60) + " 小时前";
  const date = new Date(time);
  const today = new Date(now);
  const clock = date.toTimeString().slice(0, 5);
  if (date.toDateString() === today.toDateString()) return "今天 " + clock;
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "昨天 " + clock;
  return date.toLocaleDateString("zh-CN", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== new Date(now).getFullYear()
      ? { year: "numeric" }
      : {}),
  });
}

// Git 用八进制转义非 ASCII 字节，重命名的路径也需要解码。
function pathName(value: string) {
  if (!value.startsWith('"')) return value;
  const decoder = new TextDecoder();
  return value
    .slice(1, -1)
    .replace(/\\(?:[0-7]{3}(?:\\[0-7]{3})*|.)/g, (seq) => {
      if (seq.length === 2)
        return seq === "\\t" ? "\t" : seq === "\\n" ? "\n" : seq.slice(1);
      return decoder.decode(
        Uint8Array.from(seq.slice(1).split("\\"), (v) => parseInt(v, 8)),
      );
    });
}

export function savedFiles(patch: string) {
  return patch
    .split(/^(?=diff --git )/m)
    .filter((part) => part.startsWith("diff --git "))
    .map((part) => {
      const head = part.split(/^@@ /m, 1)[0]!;
      const added = /^new file mode /m.test(head);
      const deleted = /^deleted file mode /m.test(head);
      const rename = /^rename to (.+)$/m.exec(head)?.[1];
      const marker = (
        deleted ? /^--- ([^\t\r\n]+)/m : /^\+\+\+ ([^\t\r\n]+)/m
      ).exec(head)?.[1];
      const fallback = /^diff --git .+? ("?b\/.+)$/.exec(
        head.split("\n", 1)[0]!,
      )?.[1];
      const path = rename
        ? pathName(rename)
        : pathName(marker || fallback || "未知文件").replace(/^[ab]\//, "");
      const rows = parsePatch(part.replace(/\n$/, "")).filter(
        (r) =>
          r.kind !== "meta" ||
          r.text.startsWith("@@") ||
          r.text.startsWith("\\"),
      );
      return {
        path,
        name: path.split("/").pop()!,
        dir: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
        status: added ? "A" : deleted ? "D" : rename ? "R" : "M",
        adds: rows.filter((r) => r.kind === "add").length,
        dels: rows.filter((r) => r.kind === "del").length,
        rows,
        raw: part,
      };
    });
}
