/** Supervisor 的演示回复：用规则代替模型，只为走通交互。 */
import type { BoardTask } from "../../src/plugins/taskBoard/board/state.ts";
import {
  projectName,
  repo,
  site,
  statusText,
  groupOf,
  type Model,
} from "./model.ts";

const projectWords: readonly (readonly [RegExp, string, string])[] = [
  [/company-site|登录|首页|官网|网站|页面/, site, "company-site"],
  [
    /aaw-desktop|看板|桌面|desktop|发布|启动|会话|依赖|接口|文档/i,
    repo,
    "aaw-desktop",
  ],
];

export function inferProject(text: string): {
  readonly path: string;
  readonly word: string;
} | null {
  for (const [pattern, path] of projectWords) {
    const word = pattern.exec(text)?.[0];
    if (word) return { path, word };
  }
  return null;
}

/** 把一句话整理成名称、目标和完成标准。 */
export function readRequest(raw: string) {
  const text = raw
    .trim()
    .replace(/^(?:请|帮我|麻烦|你)+/, "")
    .replace(/[。.!！]+$/, "");
  const match =
    /[，,。；;\s]*([^，,。；;]+?)(?:才算完成|才算完|就算完成|为准)$/.exec(text);
  const goal = match ? text.slice(0, match.index) : text;
  const title = goal
    .replace(/^把(.+?)(?:修了|修好|修复|修一下)(?:一下)?$/, "修复$1")
    .replace(/^把(.+?)(整理|升级|更新|清理|优化|补齐)(?:一下|了|好)?$/, "$2$1");
  return { title, goal, criteria: match?.[1] ?? "" };
}

export interface Reply {
  readonly tools: readonly string[];
  readonly text: string;
}

export function respond(
  model: Model,
  request: string,
  context: {
    readonly selected: readonly string[];
    readonly tasks: readonly BoardTask[];
    readonly createTask: (title: string) => void;
  },
): Reply {
  const { items } = model.store.getState();
  const open = items.filter((item) => item.status !== "done");

  // 快捷指令和指定任务：沿用看板原有的能力。
  if (request.length > 80 || context.selected.length) {
    const titles = context.selected.length
      ? context.selected
      : context.tasks
          .filter((task) => task.column !== "done")
          .map((task) => task.title);
    return {
      tools: ["查看任务", "查看会话进展"],
      text: `共 ${titles.length} 项：\n\n${titles.map((title, index) => `${index + 1}. **${title}**`).join("\n")}`,
    };
  }
  const task = /^(?:记一条待办|新建待办|记待办)[：:\s]*(.+)$/.exec(request);
  if (task) {
    context.createTask(task[1]!);
    return { tools: ["新建任务"], text: `已记到看板待办：**${task[1]!}**` };
  }
  if (
    /(手上|在做什么|有什么|进展|到哪|怎么样|接着说|哪些事)/.test(request) &&
    !/^把|修/.test(request)
  ) {
    if (!open.length)
      return { tools: ["查看跟进项"], text: "现在没有在跟进的事。" };
    const names = { need: "需要你", active: "进行中", done: "已结束" };
    return {
      tools: ["查看跟进项"],
      text: (["need", "active"] as const)
        .map((group) => {
          const list = open.filter((item) => groupOf(item) === group);
          return list.length
            ? `**${names[group]}**\n${list.map((item) => `- ${item.title}：${statusText(item)}${item.note && item.status !== "queued" ? `，${item.note}` : ""}`).join("\n")}`
            : "";
        })
        .filter(Boolean)
        .join("\n\n"),
    };
  }
  const waiting = open.find(
    (item) => item.status === "proposed" && !item.project,
  );
  const named = inferProject(request);
  if (waiting && named && request.length <= 20 && !/^把|修/.test(request)) {
    model.edit(waiting.id, { project: named.path });
    return {
      tools: ["修改跟进项"],
      text: `「${waiting.title}」放在 **${projectName(named.path)}**，确认后开始。`,
    };
  }

  const parts = request
    .split(/[；;\n]+|[，,。]\s*(?:另外|还有|顺便|再)[，,]?/)
    .map((part) => part.trim())
    .filter(Boolean);
  const created = parts.map((part) => {
    const read = readRequest(part);
    const project = inferProject(part);
    model.create(
      {
        ...read,
        project: project?.path ?? null,
        reason: project
          ? `提到「${project.word}」，属于 ${projectName(project.path)}`
          : "",
        origin: `你说：${part}`,
      },
      "supervisor",
    );
    return { title: read.title, project };
  });
  const missing = created.filter((item) => !item.project);
  return {
    tools: created.map((item) => `新建跟进项：${item.title}`),
    text: missing.length
      ? `${created.length > 1 ? `整理成 ${created.length} 项。` : ""}「${missing.map((item) => item.title).join("」「")}」属于哪个项目？\n\n- aaw-desktop\n- company-site`
      : created.length > 1
        ? `整理成 ${created.length} 项，可以分别确认：\n\n${created.map((item) => `- **${item.title}**，${projectName(item.project!.path)}`).join("\n")}`
        : `已整理成跟进项 **${created[0]!.title}**，确认后在 ${projectName(created[0]!.project!.path)} 新建会话开始。`,
  };
}
