// 固定样本保持只读，用户添加的 Issue 仅保留在本次联调的临时目录。
import { randomUUID } from "node:crypto";
import {
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { parseArgs } from "node:util";

const me = { id: 17, username: "mock-reviewer", name: "模拟检视人" };
const author = { id: 21, username: "lin", name: "林溪" };
const scopes = [
  "assigned_to_me",
  "need_my_review",
  "created_by_me",
  "need_my_approve",
];
const examples = [
  ["yellow", "mr", "platform/desktop", 7400, 1, "修复会话切换后残留的审查状态"],
  ["open", "cr", "cloud/sdk", 1832, 1, "为请求增加超时保护", "open"],
  ["yellow", "cr", "infra/clients/http", 723, 1, "补齐客户端异常路径测试"],
  ["open", "mr", "platform/desktop", 1663, 1, "更新桌面端使用说明"],
  ["yellow", "mr", "platform/desktop", 7399, 0, "同步项目配置"],
  ["open", "cr", "cloud/sdk", 1831, 0, "统一错误消息"],
  ["open", "mr", "platform/desktop", 7400, 2, "优化文件定位"],
  ["yellow", "cr", "infra/clients/http", 722, 2, "记录重试次数"],
  ["yellow", "mr", "platform/desktop", 7000, 1, "已合并样本", "merged"],
  ["open", "cr", "cloud/sdk", 1800, 1, "已关闭样本", "closed"],
  ["open", "mr", "platform/desktop", 100, 3, "仅待审核样本"],
  ["open", "cr", "cloud/sdk", 1834, 1, "草稿样本", "opened", true],
];
const files = [
  {
    old_path: "src/review.ts",
    new_path: "src/review.ts",
    diff: "@@ -40,3 +40,4 @@\n export function refresh() {\n-  load();\n+  reset();\n+  loadLatest();\n }\n",
  },
  {
    old_path: "docs/guide.md",
    new_path: "docs/review.md",
    renamed_file: true,
    diff: "@@ -1 +1 @@\n-# 审查\n+# 代码审查\n",
  },
  { new_path: "images/review.png", new_file: true, binary: true, diff: "" },
];
function initialThreads(iid) {
  if (iid === 723) return [];
  return [
    {
      id: "discussion-1",
      resolvable: true,
      resolved: false,
      notes: [
        {
          id: "first",
          body: "切换项目时也需要清理旧状态吗？",
          author,
          position: { new_path: "src/review.ts", new_line: 41 },
        },
        { id: "second", body: "需要，已补充重置逻辑。", author: me },
      ],
    },
  ];
}
function fail(message) {
  console.error(message);
  process.exit(2);
}
function output(value) {
  console.log(JSON.stringify(value));
}
function sessionDir() {
  const value = process.env.AAW_CODEHUB_MOCK_DIR;
  if (!value || value === "readonly") return;
  if (!isAbsolute(value)) fail("模拟目录必须是绝对路径");
  const dir = realpathSync(value);
  const path = relative(realpathSync(tmpdir()), dir);
  if (!path || isAbsolute(path) || path === ".." || path.startsWith(".." + sep))
    fail("模拟目录必须位于系统临时目录下");
  return dir;
}

// 文件名只使用已匹配的样本键和随机 ID。每条独立写入，刷新不会读到半条数据。
function prefix(host, project, iid) {
  return host + "-" + iid + "-" + encodeURIComponent(project) + "-";
}
function createIssue(dir, request, opts) {
  if (!dir) fail("当前模拟会话只允许读取 Issue");
  if (!opts.H || !opts.body?.trim()) fail("请指定站点和 Issue 内容");
  if (!["old", "new"].includes(opts.side)) fail("无效的差异侧");
  const file = files.find((item) => item[opts.side + "_path"] === opts.path);
  const range = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(opts.line);
  const first = Number(range?.[1]);
  const last = Number(range?.[2] ?? first);
  if (
    !opts.path ||
    !file ||
    file.binary ||
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(last) ||
    (range?.[2] && last <= first)
  )
    fail("无效的 Issue 文件或行号");
  const thread = {
    id: randomUUID(),
    resolvable: true,
    resolved: false,
    path: opts.path,
    side: opts.side,
    line: first === last ? first : opts.line,
    notes: [
      {
        id: randomUUID(),
        author: me,
        body: opts.body,
        created_at: new Date().toISOString(),
      },
    ],
  };
  const key = prefix(request.site, request.path, request.data.iid);
  const target = join(dir, key + Date.now() + "-" + thread.id + ".json");
  writeFileSync(target + ".tmp", JSON.stringify(thread), {
    flag: "wx",
    mode: 0o600,
  });
  renameSync(target + ".tmp", target);
  output({ thread });
}

function run() {
  const args = process.argv.slice(2);
  // 以连字符开头的多行正文也是一个值，不应被 parseArgs 当作额外选项。
  const body = args.indexOf("--body");
  if (body >= 0 && args[body + 1] !== undefined)
    args.splice(body, 2, "--body=" + args[body + 1]);
  const {
    values: opts,
    positionals: [area, action, id, ...extra],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      ...Object.fromEntries(
        [
          "H",
          "p",
          "view",
          "state",
          "limit",
          "order-by",
          "sort",
          "scope",
          "source",
          "body",
          "path",
          "line",
          "side",
          "format",
        ].map((k) => [k, { type: "string" }]),
      ),
      personal: { type: "boolean" },
    },
  });
  if (extra.length) fail("多余的模拟命令参数");
  const isViewer = area === "user" && action === "view";
  if (isViewer && !opts.H) fail("未配置默认站点，请用 -H 指定站点");
  const host = opts.H ?? "yellow";
  if (!["yellow", "open"].includes(host) || opts.format !== "json")
    fail("站点或输出格式无效");
  if (
    (!isViewer && process.env.AAW_CODEHUB_MOCK_FAIL === host) ||
    process.env.AAW_CODEHUB_MOCK_FAIL === "all"
  )
    fail("模拟站点故障 " + host);
  if (isViewer) return output(me);
  const dir = sessionDir();
  const saved = dir
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .map((entry) => entry.name)
        .sort()
    : [];
  const issueFiles = (site, path, iid) => {
    const key = prefix(site, path, iid);
    return saved.filter((name) => name.startsWith(key));
  };
  const requests = examples.map(
    (
      [site, kind, path, iid, scope, title, state = "opened", draft = false],
      i,
    ) => ({
      site,
      kind,
      path,
      scope: scopes[scope],
      data: {
        iid,
        title,
        state,
        draft,
        author: scope === 2 ? me : author,
        ...(iid === 723
          ? {}
          : { target_project: { path_with_namespace: path } }),
        web_url:
          "https://" +
          site +
          ".example.invalid/" +
          path +
          "/-/" +
          (kind === "mr" ? "merge_requests" : "change_requests") +
          "/" +
          iid,
        updated_at: new Date(Date.UTC(2026, 10, 15 - i)).toISOString(),
        created_at: "2026-10-01T09:00:00Z",
        source_branch: "feature/" + iid,
        target_branch: "main",
        pipeline_status: i === 1 ? "running" : "success",
        approved_count: i % 3,
        notes_count: {
          notes_count:
            (initialThreads(iid)[0]?.notes.length ?? 0) +
            issueFiles(site, path, iid).length,
        },
        added_lines: 3,
        removed_lines: 2,
        diff_refs: {
          base_sha: "a".repeat(40),
          head_sha: String(iid).padStart(40, "b"),
        },
      },
    }),
  );
  if (area === "project" && action === "view" && opts.view === "simple") {
    const project = requests.find((r) => r.path === id) ?? fail("项目不存在");
    return output({
      id: 1,
      path_with_namespace: id,
      develop_mode: project.kind === "mr" ? "normal" : "cr",
    });
  }
  if (["mr", "cr"].includes(area) && action === "list") {
    if (
      opts["order-by"] !== "updated_at" ||
      opts.sort !== "desc" ||
      opts.limit !== (opts.personal ? "50" : "100")
    )
      fail("列表参数错误");
    const items = requests
      .filter(
        (r) =>
          r.site === host &&
          r.kind === area &&
          (opts.personal
            ? r.scope === opts.scope || opts.scope === "all"
            : r.path === opts.p) &&
          (opts.state === "all" || ["open", "opened"].includes(r.data.state)),
      )
      .map((r) => r.data);
    if (opts.personal && items[0]?.iid === 7400) items.push(items[0]);
    return output(host === "open" ? { data: { items } } : items);
  }
  const request = requests.find(
    (r) =>
      r.site === host &&
      r.path === opts.p &&
      r.data.iid === Number(id) &&
      (area === r.kind || area === "review"),
  );
  if (!request) fail("请求的站点、项目、类型或编号不匹配");
  if (area !== "review" && action === "view")
    return output({
      ...request.data,
      description:
        "本地模拟请求，验证 **" +
        host +
        " " +
        area.toUpperCase() +
        "** 的文件差异和讨论。",
      changed_files: files.length,
    });

  if (area !== "review" && action === "changes")
    return output({ changes: files });
  if (area === "review" && action === "create")
    return createIssue(dir, request, opts);
  if (
    area !== "review" ||
    action !== "list" ||
    opts.source !== "all" ||
    opts.limit !== "100"
  ) {
    fail("不支持的 Issue 命令或参数");
  }
  const threads = initialThreads(request.data.iid);
  if (dir) {
    for (const name of issueFiles(host, request.path, request.data.iid)) {
      threads.push(JSON.parse(readFileSync(join(dir, name), "utf8")));
    }
  }
  output({ discussions: threads.length ? threads : null });
}
run();
