import type {
  GitHistoryPage,
  GitInspect,
} from "../../src/plugins/host/types.ts";

const hashes = [
  "b8ca427",
  "a72ce19",
  "97fa682",
  "6ba1712",
  "592ef10",
  "4c55e14",
  "3c27fea",
  "1633d28",
  "1a328fd",
].map((h) => h.padEnd(40, "0"));
const titles = [
  "完善分支搜索测试",
  "合并 feature/git 到 main",
  "增加分支切换确认",
  "更新项目说明",
  "添加分支搜索",
  "调整 Git 面板布局",
  "优化文件加载",
  "修复侧栏宽度",
  "初始化工作区",
];
const authors = [
  "陈晨",
  "林晓",
  "林晓",
  "陈晨",
  "林晓",
  "林晓",
  "陈晨",
  "林晓",
  "陈晨",
];
const times = [
  "11:36",
  "11:12",
  "11:02",
  "10:46",
  "10:20",
  "09:40",
  "09:20",
  "08:30",
  "08:01",
];
const refs = [
  "HEAD -> main",
  "",
  "feature/git",
  "",
  "",
  "",
  "tag: v1.2",
  "",
  "",
];
const parents = [[1], [3, 2], [4], [5], [5], [6], [7], [8], []];
const history: GitHistoryPage = {
  more: false,
  rows: titles.map((subject, i) => {
    const col = i === 2 || i === 4 ? 1 : 0;
    const [h, m] = times[i]!.split(":").map(Number);
    const date = new Date();
    date.setHours(h!, m, 0, 0);
    if (i >= 6) date.setDate(date.getDate() - (i - 5));
    return {
      subject,
      author: authors[i]!,
      refs: refs[i]!,
      time: date.getTime() / 1000,
      hash: hashes[i]!,
      parents: parents[i]!.map((n) => hashes[n]!),
      graph: {
        col,
        width: i >= 1 && i <= 4 ? 2 : 1,
        color: col,
        edges:
          i === 1
            ? [
                [0, 0, 0],
                [0, 1, 1],
              ]
            : i === 2 || i === 3
              ? [
                  [0, 0, 0],
                  [1, 1, 1],
                ]
              : i === 4
                ? [
                    [0, 0, 0],
                    [1, 0, 0],
                  ]
                : i === 8
                  ? []
                  : [[0, 0, 0]],
      },
    };
  }),
};
const longRow = {
  ...history.rows[0]!,
  subject: "修复跨项目切换时的历史记录与工作区选择".repeat(8),
  author: "ZCode Source Sync Bot",
  refs: "HEAD -> main, origin/main, origin/HEAD, tag: v4.2.0",
};
const sample = new URLSearchParams(location.search).has("long")
  ? { ...history, rows: [longRow, ...history.rows.slice(1)] }
  : history;
export const historyDesign = {
  history: () => Promise.resolve(sample),
  inspect: (q: GitInspect) => {
    if (q.kind === "fileImage")
      return Promise.resolve(
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      );
    if (q.kind === "filePatch")
      return Promise.resolve(
        [
          "diff --git a/" + q.path + " b/" + q.path,
          "@@ -1 +1 @@",
          "-            const selected = false;",
          "+            const selected = true;",
        ].join("\n"),
      );
    if (q.kind !== "detail") return Promise.resolve("比较内容");
    const r = sample.rows.find((row) => row.hash === q.hash)!;
    const files = ["GitPanel.tsx", "BranchDialog.tsx", "BranchSearch.tsx"];
    return Promise.resolve(
      [
        r.hash,
        r.parents.join(" "),
        r.author,
        r.time,
        r.subject,
        "统一分支列表与工作树的操作方式，保留本地和远程分支的关联信息。",
        ...files.flatMap((f, i) => [
          (i === 0 ? "\n" : "") + ":100644 100644 123 456 M",
          f,
        ]),
        ...(location.search.includes("history-images")
          ? [
              ":000000 100644 000 456 A",
              "edit.webp",
              ":100644 100644 123 456 M",
              "photo.png",
              ":100644 000000 123 000 D",
              "old.gif",
              "-\t-\tedit.webp",
              "-\t-\tphoto.png",
              "-\t-\told.gif",
            ]
          : []),
        ...files.map((f, i) => [[8, 10, 14][i], [3, 4, 6][i], f].join("\t")),
        "",
      ].join("\0"),
    );
  },
};
