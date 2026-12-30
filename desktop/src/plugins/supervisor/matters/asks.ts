/**
 * 要问用户的事：首页一次只问一件，先等的先问。
 *
 * 他手上有好多件事，看到时多半已经忘了，所以每一句都先说清是哪个项目的哪件事。
 * 事项的名称写成 [[名称]]，界面上显示成能点开的引用。
 */
import { squash } from "../agent/quotes.ts";
import { noResultNote } from "./migrate.ts";
import { isOpen, isPressing, projectOf, type Matter } from "./model.ts";

/**
 * 要用户处理：等他决定、验收、授权，或那个对话停在等他允许的地方。
 * 侧栏的圈亮橙色、首页排着问的，都按这一个判断。
 */
export const needsUser = (matter: Matter, asking: readonly string[]) =>
  isOpen(matter) && (isPressing(matter.waiting) || asking.includes(matter.id));

export const askQueue = (
  matters: readonly Matter[],
  asking: readonly string[],
): readonly Matter[] => {
  const since = ({ waiting, updatedAt }: Matter) => waiting?.at ?? updatedAt;
  return matters
    .filter((matter) => needsUser(matter, asking))
    .sort((a, b) => since(a) - since(b));
};

const bare = (text: string) => text.trim().replace(/[。；，、.;,\s]+$/, "");
/** 第一句；「」里的句号不算断句。 */
const firstSentence = (text: string) =>
  /^(?:「[^」\n]*」|[^。！\n])+/.exec(text)?.[0] ?? text;
const hasName = (text: string) => /\[\[[^[\]\n]+\]\]/.test(text);

/** 问他的那句话。它自己写的已经说清是哪件事；没说清的、程序问的，在前面补上。 */
export function askText(
  matter: Matter,
  {
    projectName,
    request,
    isOwn = false,
  }: {
    readonly projectName: (path: string) => string;
    /** 停在哪次授权或提问上。 */
    readonly request?:
      | { readonly kind: "permission" | "questions"; readonly text: string }
      | undefined;
    /** 停下的是这件事自己的对话，不是派出去的执行会话。 */
    readonly isOwn?: boolean;
  },
): string {
  const project = projectOf(matter);
  const which = `${project ? `${projectName(project)} 的` : ""}[[${matter.title}]]`;
  const { waiting, goal, works } = matter;
  const isOneProject = new Set(works.map((work) => work.project)).size < 2;
  /** 它写了是哪件事，没写在哪个项目：只在一个项目里做的补上。 */
  const placed = (text: string) =>
    project && isOneProject && text.startsWith("[[")
      ? `${projectName(project)} 的${text}`
      : text;
  const stopped =
    request &&
    (request.kind === "permission"
      ? `${which}，要做这一步，你允许吗？\n\n\`${request.text.replaceAll("`", "'")}\``
      : `${which}，会话在问：${request.text}`);
  if (isOwn || !waiting)
    return stopped ?? `${which}，有一步要你允许才能接着做。`;
  const said = waiting.text.trim();
  // 程序记下的原因和以前写成一大段的，只取第一句。
  const lead = bare(firstSentence(said));
  switch (waiting.kind) {
    case "start":
      return goal && goal !== matter.title
        ? `${which}，我打算做成这样：${bare(goal)}。可以开始吗？`
        : `${which}，可以开始吗？`;
    case "session":
      return stopped ?? `${which}，执行会话停下来在等你。`;
    case "review":
      if (said === noResultNote)
        return `${which}停下来了，你看看结果，没问题我就收尾，行吗？`;
      return /[？?]\s*$/.test(said)
        ? hasName(said)
          ? placed(said)
          : `${which}，${said}`
        : `${hasName(lead) ? placed(lead) : `${which}做好了：${lead}`}。你看一眼，没问题我就收尾，行吗？`;
    case "failed":
      return `${which}没做下去：${lead}。要再试一次吗？`;
    default:
      return hasName(said) ? placed(said) : `${which}，${said}`;
  }
}

/** 去掉 [[ ]]，给通知和它自己看的纯文字。 */
export const plainAsk = (text: string) =>
  text.replace(/\[\[([^[\]\n]+)\]\]/g, "$1");

/** 它最后那句话已经在问他了：不用再摆一遍。 */
export function isAsked(reply: string, ask: string): boolean {
  const last = reply.trim().replace(/[*_`」）)\]]+$/, "");
  const wanted = squash(plainAsk(ask));
  return (
    /[？?]$/.test(last) ||
    (wanted !== "" && squash(plainAsk(reply)).includes(wanted))
  );
}
