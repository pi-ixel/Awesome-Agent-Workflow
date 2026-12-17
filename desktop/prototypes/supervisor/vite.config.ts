/**
 * 打成一个可以直接双击打开的 HTML。
 * 看板和助理用的是应用源码，迭代 1 要改的几处在这里以补丁方式加上，不动正式代码。
 */
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

const here = import.meta.dirname;
const desktop = resolve(here, "../..");
const views = resolve(here, "views.tsx").replaceAll("\\", "/");
const context = resolve(here, "context.ts").replaceAll("\\", "/");

type Patch = readonly [find: string, replace: string];
const patches: Readonly<Record<string, readonly Patch[]>> = {
  "taskBoard/assistant/AssistantPane.tsx": [
    [
      `速记拆解任务、梳理今日待办、生成日报/周报、批量调期或代派给
                        Agent。可先在上方「指定任务」圈定范围，或点右上角自定义快捷提示词。`,
      "说一件要做的事，或整理看板任务、生成日报。",
    ],
    ["告诉事务助理要整理、排期或派发什么", "说一件要做的事"],
    [
      "可以直接告诉我你要整理、排期或派发的任务。",
      "说一件要做的事，或整理看板任务。",
    ],
    ["助理已更新", "Supervisor 已更新"],
    ["事务助理", " Supervisor "],
    ["SparklesIcon", "BotIcon"],
  ],
  "taskBoard/assistant/session.ts": [
    [
      "代派单条且已明确项目的任务可直接调用 board_dispatch_task；批量派发（2 条及以上）或任务未挂项目时，先列出待派发清单（任务名 + 目标项目）请用户确认后再执行。",
      "派发一律先整理成跟进项，用户点「开始」后才执行。",
    ],
    ["事务助理", "Supervisor "],
  ],
  "taskBoard/ui/BoardViews.tsx": [
    [
      'leadingIcon={<SparklesIcon className="ui-icon-14" />}\n                  aria-pressed={assistantOpen}',
      'leadingIcon={<BotIcon className="ui-icon-14" />}\n                  aria-pressed={assistantOpen}',
    ],
    ["                  事务助理\n", "                  Supervisor\n"],
    ["  ChevronDownIcon,\n", "  BotIcon,\n  ChevronDownIcon,\n"],
    [
      'import { TaskDetail } from "./TaskDetail.tsx";',
      `import { TaskDetail } from "./TaskDetail.tsx";
import { TaskFollowUp, useTaskFollowUp } from "${views}";
import { useApp } from "${context}";`,
    ],
    [
      '  const isDone = task.column === "done";\n',
      `  const isDone = task.column === "done";
  const { handOver } = useApp();
  const followUp = useTaskFollowUp(task.id);
  const hasOpenFollowUp = followUp !== undefined && followUp.status !== "done";
`,
    ],
    [
      '    {\n      id: "dispatch",',
      `    {
      id: "hand-over",
      label: hasOpenFollowUp ? "打开跟进项" : "交给 Supervisor",
      icon: <BotIcon className="ui-icon-16" />,
      onSelect: () => handOver(task.id),
    },
    {
      id: "dispatch",`,
    ],
    [
      "            {!confirming && (\n              <IconButton\n                ref={sendButton}",
      `            {!confirming && !isDone && !hasOpenFollowUp && (
              <IconButton
                iconSize="compact"
                type="button"
                aria-label="交给 Supervisor"
                {...hintTooltipProps("交给 Supervisor")}
                onClick={(event) => {
                  event.stopPropagation();
                  handOver(task.id);
                }}
                className={\`rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink \${keyboardFocusClass}\`}
              >
                <BotIcon className="ui-icon-14" />
              </IconButton>
            )}
            {!confirming && (
              <IconButton
                ref={sendButton}`,
    ],
    [
      "        session ||\n        isSending ? (",
      "        session ||\n        followUp ||\n        isSending ? (",
    ],
    [
      "            {isSending && !session && (",
      "            <TaskFollowUp taskId={task.id} />\n            {isSending && !session && (",
    ],
  ],
  "taskBoard/ui/TaskDetail.tsx": [
    [
      'import { LinkStatusMark } from "./LinkStatusMark.tsx";',
      `import { LinkStatusMark } from "./LinkStatusMark.tsx";
import { TaskFollowUp, useTaskFollowUp } from "${views}";
import { useApp } from "${context}";
import { BotIcon } from "../../../shared/ui/icons.tsx";`,
    ],
    [
      "  const projects = useProjects(project);\n  const lookup",
      `  const { handOver } = useApp();
  const followUp = useTaskFollowUp(task?.id ?? "");
  const projects = useProjects(project);
  const lookup`,
    ],
    [
      '          <section aria-label="会话">',
      `          <div className="flex min-h-7 items-center gap-2">
            <span className={fieldLabelClass}>跟进项</span>
            <div className="ml-auto">
              {task && <TaskFollowUp taskId={task.id} />}
              {(!followUp || followUp.status === "done") && (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  leadingIcon={<BotIcon className="ui-icon-14" />}
                  onClick={() =>
                    withTask((current) => {
                      void run(board.change(current.id, edits()))
                        .then(() => handOver(current.id))
                        .catch(() => {});
                    })
                  }
                >
                  交给 Supervisor
                </ActionButton>
              )}
            </div>
          </div>
          <section aria-label="会话">`,
    ],
  ],
};

const prototypePatches: Plugin = {
  name: "supervisor-prototype-patches",
  enforce: "pre",
  transform(code, id) {
    const path = id.replaceAll("\\", "/").split("?")[0]!;
    const entry = Object.entries(patches).find(([file]) =>
      path.endsWith(`/src/plugins/${file}`),
    );
    if (!entry) return;
    let next = code.replaceAll("\r\n", "\n");
    for (const [find, replace] of entry[1]) {
      if (!next.includes(find))
        throw new Error(`原型补丁对不上 ${entry[0]}：${find.slice(0, 60)}`);
      next = next.replaceAll(find, () => replace);
    }
    return { code: next, map: null };
  },
};

/** 把脚本和样式写进 HTML，产物不依赖任何外部文件。 */
const singleFile: Plugin = {
  name: "supervisor-prototype-single-file",
  enforce: "post",
  generateBundle(_options, bundle) {
    const html = bundle["index.html"];
    if (html?.type !== "asset") throw new Error("没有生成 index.html");
    let source = String(html.source)
      .replace(/<script type="module"[^>]*><\/script>/g, "")
      .replace(/<link rel="stylesheet"[^>]*>/g, "");
    for (const [name, file] of Object.entries(bundle)) {
      if (file.type === "chunk") {
        const code = file.code.replaceAll("</script", "<\\/script");
        source = source.replace(
          "</body>",
          () => `<script type="module">${code}</script></body>`,
        );
      } else if (name.endsWith(".css")) {
        source = source.replace(
          "</head>",
          () => `<style>${String(file.source)}</style></head>`,
        );
      } else continue;
      delete bundle[name];
    }
    html.source = source;
  },
};

export default defineConfig({
  root: here,
  plugins: [prototypePatches, react(), tailwindcss(), singleFile],
  server: { fs: { allow: [desktop] }, port: 4190 },
  build: {
    outDir: resolve(here, "dist"),
    emptyOutDir: true,
    assetsInlineLimit: () => true,
    cssCodeSplit: false,
    modulePreload: false,
    chunkSizeWarningLimit: 50_000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
