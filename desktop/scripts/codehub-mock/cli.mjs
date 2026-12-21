// 只读固定样本，每次写操作向本次联调的临时目录追加一条事件。
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
function fail(message) {
  console.error(message);
  process.exit(2);
}
function output(value) {
  console.log(JSON.stringify(value));
}
function run() {
  const dir = process.env.AAW_CODEHUB_MOCK_DIR;
  if (!dir || !existsSync(dir))
    fail("请指定独立的模拟目录 AAW_CODEHUB_MOCK_DIR");
  const {
    values: opts,
    positionals: [area, action, id],
  } = parseArgs({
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
          "severity",
          "discussion",
          "format",
        ].map((k) => [k, { type: "string" }]),
      ),
      personal: { type: "boolean" },
    },
  });
  const host = opts.H ?? "yellow";
  if (!["yellow", "open"].includes(host) || opts.format !== "json")
    fail("站点或输出格式无效");
  if (
    process.env.AAW_CODEHUB_MOCK_FAIL === host ||
    process.env.AAW_CODEHUB_MOCK_FAIL === "all"
  )
    fail("模拟站点故障 " + host);
  if (area === "user" && action === "view") return output(me);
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
        notes_count: { notes_count: 2 },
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
  if (action === "view")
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
  if (action === "changes") return output({ changes: files });
  if (area !== "review") fail("未知命令");
  const log = join(
    dir,
    host + "-" + encodeURIComponent(request.path) + "-" + id + ".jsonl",
  );
  const threads = [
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
  if (existsSync(log)) {
    for (const line of readFileSync(log, "utf8").trim().split("\n")) {
      const event = JSON.parse(line);
      if (event.thread) threads.push(event.thread);
      else {
        const thread = threads.find((t) => t.id === event.discussion);
        if (event.note) thread.notes.push(event.note);
        else thread.resolved = event.resolved;
      }
    }
  }
  if (action === "list" && opts.source === "all" && opts.limit === "100")
    return output({ discussions: threads });
  const note = {
    id: randomUUID(),
    body: opts.body,
    author: me,
    created_at: new Date().toISOString(),
  };
  const discussion = opts.discussion;
  if (action !== "create" && !threads.some((t) => t.id === discussion))
    fail("找不到讨论");
  if (["create", "reply"].includes(action) && !opts.body?.trim())
    fail("批注不能为空");
  let event;
  if (action === "create") {
    event = {
      thread: {
        id: randomUUID(),
        resolvable: true,
        resolved: false,
        path: opts.path,
        line: opts.line,
        side: opts.side,
        severity: opts.severity,
        notes: [note],
      },
    };
  } else if (action === "reply") event = { discussion, note };
  else if (["resolve", "unresolve"].includes(action))
    event = { discussion, resolved: action === "resolve" };
  else fail("不支持的讨论命令");
  appendFileSync(log, JSON.stringify(event) + "\n");
  output(event);
}
run();
