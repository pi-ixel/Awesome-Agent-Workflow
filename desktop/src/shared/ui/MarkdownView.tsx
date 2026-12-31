import { FileDisplayIcon } from "./file-icons/fileDisplay.tsx";
import { resolveIconName } from "./file-icons/fileDisplayHelpers.ts";
import { useHintImage, type ReadHintImage } from "./controls/hintImage.ts";
import { ReferenceLink, referenceClass } from "./ReferenceLink.tsx";
import { TextLink } from "./TextLink.tsx";
import { copyText } from "./clipboard.ts";
import { ContextMenu } from "./ContextMenu.tsx";
import { remarkWebReferences } from "./markdown/webLinks.ts";
/**
 * Markdown 渲染(移植 ZCode 的管线形态):streamdown 流式 markdown 组件
 * + 官方插件族(@streamdown/cjk 中日韩排版、code shiki 双主题高亮、math
 * KaTeX 单美元公式、mermaid 图表),组件映射覆盖块级元素。
 *
 * 与 ZCode 的差异(刻意保留):
 * - desktop 的文件引用链接(fileRoot + onOpenFile)与 renderLocalImage
 *   通道是右栏文件预览的既有约定,原样保留;
 * - 表格走简化版 MarkdownTable(原生横向滚动,未移植自绘虚拟滚动条);
 * - 图片本地加载走 Tauri asset 协议(ZCode 走 fileService)。
 *
 * 单美元公式启发式与连续图片块归一化逐行移植自 ZCode message.tsx /
 * markdown-image.tsx,保证 `$5-$10`、`$HOME` 这类伪公式不被 KaTeX 吞掉。
 *
 * 本地文件链接通道(对齐 ZCode):streamdown 默认的 rehype-harden 会在
 * 自定义 a 渲染器之前把 file:// 与裸文件名链接拦成「[blocked]」灰字。
 * 这里在 harden 之前先用前置 rehype 插件把本地文件目标规整成安全层放行
 * 的形态(盘符 → /D:/x、裸/相对路径 → ./x),harden/URL 归一之后再由
 * resolveLocalReference 对称还原交给 resolveFileReference 分流。
 */
import {
  cloneElement,
  Component,
  createContext,
  Fragment,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type ContextType,
} from "react";
import type { Element } from "hast";
import type { BlockProps, Components } from "streamdown";
import {
  Block,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  parseMarkdownIntoBlocks,
  Streamdown,
  useIsCodeFenceIncomplete,
} from "streamdown";
import { cjk } from "@streamdown/cjk";
import { createMathPlugin } from "@streamdown/math";
import type { Pluggable, PluggableList, Plugin } from "unified";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import type { Logger } from "../logging/logger.ts";
import { LoggerContext, useLogger } from "../logging/react.ts";
import { MarkdownAppearance } from "./markdown/theme.ts";
import {
  MarkdownPageFiles,
  MarkdownSystemBrowser,
  type ReplyFileActions,
} from "./markdown/systemBrowser.ts";
import {
  isAbsolutePath,
  pathKey,
  resolveFileReference,
  workspaceTargetPath,
  type FileReference,
} from "../panelPaths.ts";
import { basenameOf } from "../workspaceText.ts";
import {
  CircleHelpIcon,
  FolderGlyph,
  TriangleAlertIcon,
} from "./icons.tsx";
import { Checkbox } from "./controls.tsx";
import { IconButton } from "./IconButton.tsx";
import { useFeedback } from "./feedback.ts";
import {
  rehypeReadingMarkup,
  scrollToMarkdownHeading,
} from "./markdown/readingMarkup.ts";
import "./markdown/reading.css";
import { CodeBlock } from "./markdown/CodeBlock.tsx";
import {
  findMarkdownCodeRenderer,
  MarkdownCodeRenderers,
  type MarkdownCodeRenderer,
} from "./markdown/codeRenderers.ts";
import { shouldRenderMermaidCodeBlock } from "./markdown/mermaidLanguage.ts";
import {
  MarkdownImage,
  MarkdownImageParagraph,
  normalizeConsecutiveMarkdownImageBlocks,
} from "./markdown/MarkdownImage.tsx";
import { MarkdownTable } from "./markdown/MarkdownTable.tsx";
import {
  bareReplyFileTargetPrefix,
  decodeReplyTarget,
  linkReplyFileTargets,
  replyFileTargetPrefix,
  resolveReplyFile,
} from "./markdown/replyFileTargets.ts";
import { observeOnceVisible } from "./markdown/visibleReference.ts";


const mathPlugin = createMathPlugin({ singleDollarTextMath: true });

// ------------------------------------------------- 单美元公式启发式(移植)

const markdownFencePattern = /^(?: {0,3})(`{3,}|~{3,})/;
const likelyMathSyntaxPattern = /[\\{}^_=+\-*/<>|()[\]∇∂∫∑√∞≈≠≤≥±×÷πΠα-ωΑ-Ω]/u;
const texCommandPattern = /\\[A-Za-z]+/;
const simpleMathIdentifierPattern =
  /^(?:[A-Za-z]|[a-z][A-Za-z0-9]{1,2}|\d+(?:\.\d+)?)$/;
const compactCurrencyRangePrefixPattern =
  /^(?:\d[\d,]*(?:\.\d+)?|\.\d+)[+\-*/]$/;
const compactCurrencyAmountStartPattern = /^(?:\d|\.\d)/;

function getMarkdownFence(
  line: string,
): { marker: string; length: number } | null {
  const match = markdownFencePattern.exec(line);
  if (match === null) {
    return null;
  }
  const sequence = match[1] ?? "";
  return { marker: sequence[0] ?? "", length: sequence.length };
}

function isEscapedMarkdownCharacter(text: string, index: number): boolean {
  let slashCount = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor--) {
    slashCount++;
  }
  return slashCount % 2 === 1;
}

function isSingleDollarDelimiter(text: string, index: number): boolean {
  return (
    text[index] === "$" &&
    text[index - 1] !== "$" &&
    text[index + 1] !== "$" &&
    !isEscapedMarkdownCharacter(text, index)
  );
}

function findClosingSingleDollarDelimiter(
  text: string,
  startIndex: number,
): number {
  for (let index = startIndex; index < text.length; index++) {
    if (isSingleDollarDelimiter(text, index)) {
      return index;
    }
  }
  return -1;
}

function isLikelySingleDollarMath(content: string): boolean {
  if (content === "" || content !== content.trim() || /[\r\n]/.test(content)) {
    return false;
  }
  if (
    texCommandPattern.test(content) ||
    likelyMathSyntaxPattern.test(content)
  ) {
    return true;
  }
  if (!/\s/.test(content) && simpleMathIdentifierPattern.test(content)) {
    return true;
  }
  return false;
}

function isLikelyCompactCurrencyRangeText(
  text: string,
  closingIndex: number,
  content: string,
): boolean {
  if (!compactCurrencyRangePrefixPattern.test(content)) {
    return false;
  }
  return compactCurrencyAmountStartPattern.test(text.slice(closingIndex + 1));
}

function normalizeSingleDollarMathInText(text: string): string {
  if (!text.includes("$")) {
    return text;
  }
  // 网址里的美元符号属于原始参数，不能补上公式转义符。
  if (text.includes("://")) {
    let cursor = 0;
    let result = "";
    for (const match of text.matchAll(/https?:\/\/[^\s<>`]+/giu)) {
      result += normalizeDollarSegment(text.slice(cursor, match.index), true) + match[0];
      cursor = match.index + match[0].length;
    }
    return result + normalizeDollarSegment(text.slice(cursor));
  }
  return normalizeDollarSegment(text);
}

function normalizeDollarSegment(text: string, beforeUrl = false): string {
  if (!text.includes("$")) return text;
  let output = "";
  for (let index = 0; index < text.length; index++) {
    if (!isSingleDollarDelimiter(text, index)) {
      output += text[index];
      continue;
    }
    const closingIndex = findClosingSingleDollarDelimiter(text, index + 1);
    if (closingIndex === -1) {
      // 不让未闭合的价格符号和后面网址中的美元符号配成公式。
      output += beforeUrl ? "\\$" : text[index];
      continue;
    }
    const content = text.slice(index + 1, closingIndex);
    if (isLikelyCompactCurrencyRangeText(text, closingIndex, content)) {
      // `$5-$10` 这类紧凑价格区间的第二个 `$` 会被误当成公式闭合符
      output += "\\$";
      continue;
    }
    if (isLikelySingleDollarMath(content)) {
      output += text.slice(index, closingIndex + 1);
      index = closingIndex;
      continue;
    }
    // `$5 ... $10` / `$HOME ... $PATH` 这类普通文本只转义当前 `$`
    output += "\\$";
  }
  return output;
}

function normalizeSingleDollarMathOutsideInlineCode(line: string): string {
  let output = "";
  let cursor = 0;
  while (cursor < line.length) {
    const codeStart = line.indexOf("`", cursor);
    if (codeStart === -1) {
      output += normalizeSingleDollarMathInText(line.slice(cursor));
      break;
    }
    output += normalizeSingleDollarMathInText(line.slice(cursor, codeStart));
    let codeFenceEnd = codeStart + 1;
    while (line[codeFenceEnd] === "`") {
      codeFenceEnd++;
    }
    const codeMarker = line.slice(codeStart, codeFenceEnd);
    const codeEnd = line.indexOf(codeMarker, codeFenceEnd);
    if (codeEnd === -1) {
      output += normalizeSingleDollarMathInText(line.slice(codeStart));
      break;
    }
    output += line.slice(codeStart, codeEnd + codeMarker.length);
    cursor = codeEnd + codeMarker.length;
  }
  return output;
}

/** 围栏外的伪 `$...$` 转义,真 LaTeX 才放行给 KaTeX。 */
function normalizeMessageSingleDollarMath(markdown: string): string {
  if (!markdown.includes("$")) return markdown;
  // 仅网址带有美元符号时，无需逐行扫描代码围栏、公式再重建整条消息。
  if (markdown.includes("://")) {
    const parts = /https?:\/\/[^\s<>\x60]+|\$/gi;
    let part = parts.exec(markdown);
    while (part && part[0] !== "$") part = parts.exec(markdown);
    if (!part) return markdown;
  }
  let output = "";
  let cursor = 0;
  let activeFence: { marker: string; length: number } | null = null;
  while (cursor < markdown.length) {
    const newlineIndex = markdown.indexOf("\n", cursor);
    const lineEnd = newlineIndex === -1 ? markdown.length : newlineIndex;
    const line = markdown.slice(cursor, lineEnd);
    const newline = newlineIndex === -1 ? "" : "\n";
    const fence = getMarkdownFence(line);
    if (activeFence !== null) {
      output += line + newline;
      if (
        fence !== null &&
        fence.marker === activeFence.marker &&
        fence.length >= activeFence.length
      ) {
        activeFence = null;
      }
    } else {
      output += normalizeSingleDollarMathOutsideInlineCode(line) + newline;
      if (fence !== null) {
        activeFence = fence;
      }
    }
    cursor = lineEnd + newline.length;
  }
  return output;
}

// --------------------------------------------- 删除线 singleTilde(对齐 GFM)

/** remark 插件条目的具体形态(统一 plugin + options 的二元组)。 */
type RemarkPluginTuple = [attacher: Plugin, options: Record<string, unknown>];

/**
 * remark-gfm 与 streamdown CJK 删除线扩展都默认开启 singleTilde,后者还会
 * 覆盖前者的解析结果;两处必须同时关闭,才能让 `~text~` 按规范保留原文。
 * (移植 ZCode message.tsx disableSingleTilde)
 */
function disableSingleTilde(plugin: Pluggable): Pluggable {
  if (typeof plugin === "function") {
    const entry: RemarkPluginTuple = [plugin, { singleTilde: false }];
    return entry;
  }
  if (!Array.isArray(plugin)) {
    return plugin; // preset 等复合形态不动
  }
  const attacher = plugin[0];
  const existingOptions: unknown = plugin[1];
  const entry: RemarkPluginTuple = [
    attacher,
    {
      ...(typeof existingOptions === "object" && existingOptions !== null
        ? existingOptions
        : {}),
      singleTilde: false,
    },
  ];
  return entry;
}

// 显式传 remarkPlugins 会整体覆盖 streamdown 默认列表;codeMeta 等其余
// 默认插件原样保留,仅把 gfm 换成关闭 singleTilde 的版本。
const markdownRemarkPlugins: PluggableList = Object.entries(
  defaultRemarkPlugins,
).map(([name, plugin]) =>
  name === "gfm" ? disableSingleTilde(plugin) : plugin,
);
markdownRemarkPlugins.push(remarkWebReferences);

// CJK 删除线扩展(singleTilde 缺省 true)随 cjk 插件的 remarkPluginsAfter
// 注入,须重建 cjk 插件对象替换该条目。
const markdownCjkRemarkPluginsAfter = cjk.remarkPluginsAfter.map((plugin) => {
  const attacher = Array.isArray(plugin) ? plugin[0] : plugin;
  return attacher === remarkCjkFriendlyGfmStrikethrough
    ? disableSingleTilde(plugin)
    : plugin;
});

/** 关闭 CJK 删除线 singleTilde 后的 cjk 插件(remarkPlugins 字段同步重建)。 */
const markdownCjkPlugin: typeof cjk = {
  ...cjk,
  remarkPlugins: [...cjk.remarkPluginsBefore, ...markdownCjkRemarkPluginsAfter],
  remarkPluginsAfter: markdownCjkRemarkPluginsAfter,
};

// mermaid 不进静态插件族:引擎经 MermaidBlock 动态加载(省首屏约 2MB),
// 块级 mermaid 由 pre → CodeBlock 拦截后自渲染
const streamdownPlugins = {
  cjk: markdownCjkPlugin,
  math: mathPlugin,
};

// ------------------------------------------------- 本地文件链接前置改写

const fileUrlProtocolPattern = /^file:\/\//i;
const windowsDriveAbsolutePathPattern = /^[a-zA-Z]:[/\\]/;
const urlSchemePattern = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const markdownFileExtensionPattern = /\.[a-z0-9]+$/i;

/** hast 元素节点的最小结构面(rehype 插件内遍历用,不引入 hast 类型依赖)。 */
interface HastElementLike {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastElementLike[];
}

/** href 里的百分号编码(remark 会把 `\` 编成 %5C)先解码再判形态。 */
function decodeMarkdownHref(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/** file:// URL → 本地路径形态(盘符去前导 /,保留 #L 片段);UNC 原样。 */
function parseFileUrlTargetPath(href: string): string | null {
  try {
    const url = new URL(href);
    return `${url.hostname && url.hostname !== "localhost" ? `//${url.hostname}` : ""}${url.pathname}${url.hash}`.replace(
      /^\/([a-z]:\/)/i,
      "$1",
    );
  } catch {
    return null;
  }
}

/**
 * 是否值得按本地文件链接改写:file:// / Windows 盘符绝对路径,或带分隔符、
 * 带扩展名的裸相对路径。锚点、外链 scheme(https:、mailto:)不动。
 */
function shouldRewriteMarkdownFileTarget(href: string): boolean {
  if (/^https?:\/\//i.test(href)) return false;
  const path = decodeMarkdownHref(href);
  if (fileUrlProtocolPattern.test(path)) {
    return parseFileUrlTargetPath(path) !== null;
  }
  if (windowsDriveAbsolutePathPattern.test(path)) return true;
  if (
    path.startsWith("./") ||
    path.startsWith("/") ||
    path.startsWith("#") ||
    path.startsWith("../")
  ) {
    return false;
  }
  if (urlSchemePattern.test(path)) return false;
  return (
    path.includes("/") ||
    path.includes("\\") ||
    markdownFileExtensionPattern.test(path.split(/[/\\]/).at(-1) ?? "")
  );
}

/**
 * 规整成安全层放行的形态(经实测管线验证):
 * - file:///D:/x → /D:/x:harden 按普通 path 放行,且 URL 归一会保住盘符
 *   大小写;渲染层 resolveLocalReference 再对称剥掉前导 /。
 * - 裸文件名/相对路径 → ./x:parseUrl 对裸名返回 null 会被 harden 拦成
 *   [blocked],补 ./ 前缀走相对路径通道(harden 归一成 /x,渲染层还原)。
 * 行号后缀(:12 / #L5)随路径原样保留,由 resolveFileReference 解析。
 */
function rewriteMarkdownFileTarget(href: string): string {
  const decoded = decodeMarkdownHref(href);
  const path = fileUrlProtocolPattern.test(decoded)
    ? parseFileUrlTargetPath(decoded)
    : decoded;
  if (path === null || path.startsWith("//")) {
    return href; // file:// 解析失败或 UNC(file://host/share)不动
  }
  const normalized = path.replaceAll("\\", "/");
  if (windowsDriveAbsolutePathPattern.test(normalized)) {
    return `/${normalized}`;
  }
  return `./${normalized}`;
}

/** 在默认 raw/sanitize/harden 之前改写 a[href] 与 img[src] 的本地文件目标。 */
function rewriteLocalFileTargetsRehypePlugin() {
  return (tree: HastElementLike) => {
    const visitNode = (node: HastElementLike): void => {
      const targetProperty =
        node.tagName === "a" ? "href" : node.tagName === "img" ? "src" : null;
      if (
        node.type === "element" &&
        targetProperty !== null &&
        typeof node.properties?.[targetProperty] === "string" &&
        shouldRewriteMarkdownFileTarget(node.properties[targetProperty])
      ) {
        node.properties[targetProperty] = rewriteMarkdownFileTarget(
          node.properties[targetProperty],
        );
      }
      node.children?.forEach(visitNode);
    };
    visitNode(tree);
  };
}

// rehypePlugins 会整体替换 streamdown 默认管线(raw + sanitize + harden),
// 所以前置改写之后必须接回默认插件族;sanitize 的协议白名单按「第一个冒号
// 在第一个斜杠之后即相对路径」放行 /D:/x 与 ./x 形态。
const markdownRehypePlugins: PluggableList = [
  rewriteLocalFileTargetsRehypePlugin,
  ...Object.values(defaultRehypePlugins),
  rehypeReadingMarkup,
];

// URL 安全层会归一化点段。先保留原相对目标，避免把越界路径误读为项目内同名文件。
const replyRehypePlugins: PluggableList = [linkReplyFileTargets, ...markdownRehypePlugins];

/**
 * harden/URL 归一后的 href 还原:盘符形态(/D:/x)剥前导 / 保住大小写;
 * 其余 /x 是 dummy-base 归一产物,还原成工程相对路径 ./x。还原结果同时
 * 交给下游二次解析方(renderLocalImage → resolveFileReference)。
 */
function resolveRenderHref(href: string): string {
  if (/^\/[a-z]:\//i.test(href)) {
    return href.slice(1);
  }
  if (href.startsWith("/") && !href.startsWith("//")) {
    return `./${href.slice(1)}`;
  }
  return href;
}

/** 经 harden 还原后的本地文件引用分流(resolveFileReference 失败即外链)。 */
function resolveLocalReference(
  root: string,
  href: string,
  base?: string,
): FileReference | null {
  return resolveFileReference(root, resolveRenderHref(href), base);
}

/** 外链仅放行 HTTP 和 HTTPS。 */
function isExternalWebHref(href: string): boolean {
  try {
    const protocol = new URL(href).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

// ------------------------------------------------------------ 组件映射

/**
 * pre → CodeBlock 拦截链内渲染的 code 视作块级(streamdown 默认实现给子 code
 * 注入 data-block;AAW 的块级 code 一律经 pre 进 CodeBlock,用上下文等价判块,
 * 不再靠 className 猜——无语言围栏的 code 没有 language- 前缀,曾因此落进
 * inline 分支渲染成行内药丸)。
 */
const BlockCodeContext = createContext(false);
const LinkLabelContext = createContext(false);
interface ReplyFiles extends ReplyFileActions {
  readonly preview?: ReadHintImage;
  readonly canOpenUrl?: (url: string) => boolean;
  readonly root?: string;
}
type FileCheck = ReturnType<NonNullable<ReplyFiles["verify"]>>;

function createReplyChecks(files: ReplyFiles | undefined, isNameOnly: boolean) {
  if (!files?.verify || !files.open) return undefined;
  const verify = files.verify;
  const results = new Map<string, FileCheck>();
  let controller: AbortController | undefined;
  return {
    root: files.root,
    open: files.open,
    preview: files.preview,
    isNameOnly,
    check(path: string) {
      controller ??= new AbortController();
      const key = pathKey(workspaceTargetPath(files.root ?? "", path) ?? path);
      let result = results.get(key);
      if (!result) {
        result = verify(files.root ?? "", path, controller.signal).catch(() => null);
        results.set(key, result);
      }
      return result;
    },
    dispose() {
      controller?.abort();
      controller = undefined;
      results.clear();
    },
  };
}

const ReplyFilesContext = createContext<ReturnType<typeof createReplyChecks>>(undefined);
const ReplyStreamEnd = createContext(Number.POSITIVE_INFINITY);
const IsStreamingTail = createContext(false);

const ReplyMarkdownBlock = memo(function ReplyMarkdownBlock(props: BlockProps) {
  const checks = useContext(ReplyFilesContext);
  const openBlock = useContext(ReplyStreamEnd);
  const isComplete = !props.isIncomplete && props.index < openBlock;
  return (
    <ReplyFilesContext.Provider value={isComplete ? checks : undefined}>
      <IsStreamingTail.Provider value={props.index >= openBlock}>
        <Block {...props} />
      </IsStreamingTail.Provider>
    </ReplyFilesContext.Provider>
  );
});

/** 正文里写成 [[名称]] 的，认出来是什么就显示成能点开的引用，样子和文件一样。 */
export interface MarkdownReference {
  readonly icon: ReactNode;
  readonly hint?: string;
  readonly open: () => void;
}
export const MarkdownReferences = createContext<
  ((name: string) => MarkdownReference | undefined) | null
>(null);

const namePrefix = "#aaw-name-";
/** 代码里的方括号不动。 */
const linkNames = (text: string) =>
  text.replace(
    /(```[\s\S]*?(?:```|$)|`[^`\n]*`)|\[\[([^[\]\n]{1,60})\]\]/g,
    (whole, code: string | undefined, name: string) =>
      code === undefined
        ? `[${name}](${namePrefix}${encodeURIComponent(name.trim())})`
        : whole,
  );

function NamedReference({ name }: { readonly name: string }) {
  const found = useContext(MarkdownReferences)?.(name);
  return found ? (
    <ReferenceLink icon={found.icon} hint={found.hint} onClick={found.open}>
      {name}
    </ReferenceLink>
  ) : (
    name
  );
}


function fileLabel(text: string) {
  const suffix = /\.[a-z0-9]{1,12}(?:(?::\d+){1,2}|#L\d+(?:-L?\d+)?)?$/i.exec(text);
  if (!suffix || !suffix.index) return text;
  return (
    <>
      <span className="truncate">{text.slice(0, suffix.index)}</span>
      <span className="shrink-0">{suffix[0]}</span>
    </>
  );
}

function VerifiedReplyFile({
  reference,
  children,
  fileName,
  isCode = false,
  inTextBlock = false,
}: {
  readonly reference: FileReference;
  readonly children: ReactNode;
  readonly fileName?: string;
  readonly isCode?: boolean;
  readonly inTextBlock?: boolean;
}) {
  const checks = useContext(ReplyFilesContext);
  const { path } = reference;
  const node = useRef<HTMLSpanElement>(null);
  const lookup = useMemo(() => checks ? { checks, path } : null, [checks, path]);
  const [available, setAvailable] = useState<{ lookup: typeof lookup; target: Awaited<FileCheck> } | null>(null);
  useEffect(() => {
    if (!lookup || !node.current) return;
    let active = true;
    const stop = observeOnceVisible(node.current, () => {
      void lookup.checks.check(lookup.path).then((target) => {
        if (active) setAvailable(target ? { lookup, target } : null);
      });
    });
    return () => {
      active = false;
      stop();
    };
  }, [lookup]);
  const target = available?.lookup === lookup ? available?.target : null;
  const hintImageRef = useHintImage(target?.kind === "file" ? target.path : undefined, checks?.preview);
  if (!lookup) return <>{children}</>;
  return (
    <span ref={node}>
      {available?.lookup !== lookup ? children : (
        <TextLink
          type="button"
          className={inTextBlock ? "[white-space:inherit]" : referenceClass}
          aria-label={fileName}
          ref={hintImageRef}
          data-hint={path}
          onClick={(event) => {
            void Promise.resolve(lookup.checks.open(path, reference.line, event.currentTarget)).catch(() => {
              setAvailable((current) => current?.lookup === lookup ? null : current);
            });
          }}
        >
          {inTextBlock ? children : (
            <>
              {target?.kind === "directory" ? (
                <FolderGlyph isExpanded={false} className="ui-icon-16 shrink-0 self-center" />
              ) : (
                <FileDisplayIcon name={resolveIconName(reference.path)} className="ui-icon-16 shrink-0 self-center" />
              )}
              <span className="min-w-0 truncate">
                {fileName === undefined ? children : isCode ? <code>{fileLabel(fileName)}</code> : fileLabel(fileName)}
              </span>
            </>
          )}
        </TextLink>
      )}
    </span>
  );
}

const languageClassNamePattern = /(?:^|\s)language-([^\s]+)/;

function inspectCodeChildren(children: ReactNode): {
  language: string;
  text: string;
} {
  let language = "";
  let text = "";
  const visit = (node: ReactNode): void => {
    if (typeof node === "string" || typeof node === "number") {
      text += String(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node as readonly ReactNode[]) {
        visit(child);
      }
      return;
    }
    if (
      typeof node === "object" &&
      node !== null &&
      "props" in node &&
      typeof (node as { props?: unknown }).props === "object" &&
      (node as { props?: object }).props !== null
    ) {
      const element = node as {
        props: { className?: unknown; children?: ReactNode };
      };
      const className = element.props.className;
      if (language === "" && typeof className === "string") {
        language = languageClassNamePattern.exec(className)?.[1] ?? "";
      }
      visit(element.props.children);
    }
  };
  visit(children);
  return { language, text };
}

const nonPathCharacters = /[\p{Cc}`|<>*?]/u;
const standaloneRelativePath =
  /^(?:\.\.?[/\\]|[^\s:/\\]+[/\\]|[\p{L}\p{N}_.][\p{L}\p{N}_.%#:-]*$)/u;

function renderTextBlockReferences(text: string, root?: string): ReactNode {
  return text.split("\n").map((line, index) => {
    const newline = index === 0 ? "" : "\n";
    const target = line.trim();
    if (!target || nonPathCharacters.test(target) || /\s-[\w-]/.test(target))
      return newline + line;
    const reference = isAbsolutePath(target) || fileUrlProtocolPattern.test(target) ||
      standaloneRelativePath.test(target)
      ? resolveReplyFile(target.replaceAll("%", "%25"), root)
      : null;
    if (!reference) return newline + line;
    return (
      <Fragment key={index}>
        {newline}
        {line.slice(0, line.length - line.trimStart().length)}
        <VerifiedReplyFile
          reference={reference}
          inTextBlock
        >
          {target}
        </VerifiedReplyFile>
        {line.slice(line.trimEnd().length)}
      </Fragment>
    );
  });
}

/**
 * 行内/块级 code 双态渲染:BlockCodeContext 为真(pre → CodeBlock 拦截链内)
 * 即块级,继承正文色;否则行内药丸。
 */
function MarkdownCode({
  className,
  children,
  node: _node,
  ...props
}: ComponentProps<"code"> & { node?: unknown }) {
  void _node;
  const isBlock = useContext(BlockCodeContext);
  const isLinkLabel = useContext(LinkLabelContext);
  const files = useContext(ReplyFilesContext);
  if (isBlock) {
    const language = (languageClassNamePattern.exec(className ?? "")?.[1] ?? "").toLowerCase();
    const text = files?.open && (language === "" || language === "text")
      ? inspectCodeChildren(children).text
      : "";
    return (
      <code className={`font-mono text-ui-base text-ink ${className ?? ""}`}>
        {text && !shouldRenderMermaidCodeBlock(language, text)
          ? renderTextBlockReferences(text, files?.root)
          : children}
      </code>
    );
  }
  const codeClassName = `markdown-inline-code mx-0.5 rounded-control bg-inline-code px-1.5 py-0.5 font-mono text-ui-sm ${className ?? ""}`;
  const code = (
    <code className={codeClassName} {...props}>
      {children}
    </code>
  );
  const text = !isLinkLabel && files
    ? inspectCodeChildren(children).text
    : "";
  const absolute = isAbsolutePath(text.trim()) || fileUrlProtocolPattern.test(text.trim());
  const inlinePath = text.length > 0 && !/[\n\r`|<>*?]/.test(text) &&
    (/^(?:\.\.?[/\\]|[^\s/\\]+[/\\])/.test(text) ||
      /^[^\s]+\.[\w-]+(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?$/.test(text));
  if (!absolute && !inlinePath) return code;
  const reference = resolveReplyFile(text.replaceAll("%", "%25"), files?.root);
  if (!reference) return code;
  return (
    <VerifiedReplyFile
      key={reference.path}
      reference={reference}
      fileName={absolute ? basenameOf(reference.path) : text}
      isCode
    >
      {code}
    </VerifiedReplyFile>
  );
}

/** 递归裁剪代码子树末尾的空行:只动最后一个字符串叶子,shiki span 树安全。 */
function trimTrailingNewlinesInCodeTree(node: ReactNode): ReactNode {
  if (typeof node === "string") {
    return node.replace(/\n+$/, "");
  }
  if (typeof node === "object" && node !== null && Symbol.iterator in node) {
    // 数组 / Iterable<ReactNode>(React 19 节点形态):只裁最末一个叶子
    const items = [...node];
    for (let index = items.length - 1; index >= 0; index--) {
      const original = items[index];
      const trimmed = trimTrailingNewlinesInCodeTree(original);
      if (trimmed !== original) {
        items[index] = trimmed;
        return items;
      }
      if (trimmed !== "") {
        break;
      }
    }
    return node;
  }
  if (isValidElement(node)) {
    const children = (node.props as { children?: ReactNode }).children;
    const trimmed = trimTrailingNewlinesInCodeTree(children);
    if (trimmed !== children) {
      return cloneElement(node, undefined, trimmed);
    }
  }
  return node;
}

type MarkupProps = { children?: ReactNode; node?: Element };
type TaskChange = (line: number, source: string, checked: boolean) => void;
// 正文不变时 Streamdown 会复用旧的组件映射，链接和图片需从上下文读取当前文档的路径和操作。
interface MarkdownActionProps {
  readonly fileRoot?: string;
  readonly fileBase?: string;
  readonly onOpenFile?: (
    path: string,
    line?: number,
    anchor?: HTMLElement,
  ) => void;
  readonly assetUrl?: (path: string) => string | undefined;
  readonly renderLocalImage?: (src: string, alt: string) => ReactNode;
  readonly onToggleTask?: TaskChange;
  readonly onOpenExternal?: (url: string) => Promise<void>;
  readonly canOpenUrl?: ReplyFiles["canOpenUrl"];
}
const MarkdownActions = createContext<MarkdownActionProps & { isSystemBrowser: boolean }>({
  isSystemBrowser: false,
});

function MarkdownHeading({
  level: Heading,
  children,
  node,
}: MarkupProps & {
  level: "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
}) {
  const notify = useFeedback();
  const slug = node?.properties["data-markdown-slug"];
  const titleId = useId();
  return (
    <Heading aria-labelledby={titleId} data-markdown-slug={slug}>
      <span id={titleId} data-markdown-heading-text>
        {children}
      </span>
      {typeof slug === "string" && (
        <IconButton
          className="markdown-anchor rounded-control text-ink-mute hover:bg-surface-hover"
          aria-label={"复制章节锚点 #" + slug}
          iconSize="compact"
          data-markdown-count-ignore
          data-file-find-ignore
          onClick={(event) => {
            const heading = event.currentTarget.parentElement;
            if (heading) scrollToMarkdownHeading(heading);
            const clipboard = navigator.clipboard;
            if (typeof clipboard?.writeText !== "function")
              notify?.({ message: "剪贴板不可用", variant: "danger" });
            else
              void clipboard.writeText("#" + slug).then(
                () => notify?.({ message: "已复制章节锚点", variant: "ok" }),
                () =>
                  notify?.({ message: "复制章节锚点失败", variant: "danger" }),
              );
          }}
        >
          <span aria-hidden="true" className="font-mono text-ui-base">
            #
          </span>
        </IconButton>
      )}
    </Heading>
  );
}

const calloutLabels = {
  note: "备注",
  tip: "提示",
  important: "重要",
  warning: "警告",
  caution: "注意",
};

function MarkdownQuote({ node, children }: MarkupProps) {
  const callout = node?.properties["data-markdown-callout"];
  const label =
    typeof callout === "string" && Object.hasOwn(calloutLabels, callout)
      ? calloutLabels[callout as keyof typeof calloutLabels]
      : undefined;
  const Icon =
    callout === "warning" || callout === "caution"
      ? TriangleAlertIcon
      : CircleHelpIcon;
  return (
    <blockquote
      data-markdown-callout={label ? callout : undefined}
      className="my-4 rounded-popover border border-line bg-surface px-3 py-2 [&_p]:my-0 [&_p+p]:mt-2"
    >
      {label && (
        <div
          className="markdown-callout-title mb-1 flex items-center gap-1.5 text-ui-caption font-semibold"
          data-markdown-count-ignore
          data-file-find-ignore
        >
          <Icon className="ui-icon-14" />
          {label}
        </div>
      )}
      {children}
    </blockquote>
  );
}

function MarkdownTask({
  node,
  checked,
  type,
}: ComponentProps<"input"> & { node?: Element }) {
  const { onToggleTask: change } = useContext(MarkdownActions);
  const line = node?.properties["data-task-line"];
  const source = node?.properties["data-task-source"];
  if (type !== "checkbox") return null;
  const canToggle =
    !!change && typeof line === "number" && typeof source === "string";
  return (
    <Checkbox
      label={null}
      accessibleName={checked ? "取消勾选任务" : "勾选任务"}
      className="markdown-task-control inline-flex align-middle"
      checked={Boolean(checked)}
      disabled={!canToggle}
      onChange={(value) => {
        if (canToggle) change(line, source, value);
      }}
    />
  );
}

function buildMarkdownComponents(options: {
  logger: Logger;
  canRenderMedia: boolean;
  /** 消息级 streaming 透传 CodeBlock:流式期跳过 mermaid 分支。 */
  streaming: boolean;
}): Components {
  const { canRenderMedia, streaming, logger } = options;
  return {
    pre: function MarkdownPre({ children, node }) {
      const isIncomplete = useIsCodeFenceIncomplete();
      const renderers = useContext(MarkdownCodeRenderers);
      const { language, text } = inspectCodeChildren(children);
      const renderer = findMarkdownCodeRenderer(renderers, language);
      if (renderer !== undefined) {
        return (
          <renderer.View
            code={text.replace(/\n+$/, "")}
            language={language}
            isComplete={!(streaming && isIncomplete)}
            isStreaming={streaming}
          />
        );
      }
      if (streaming && isIncomplete) {
        return (
          <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-ui-sm">
            {text}
          </pre>
        );
      }
      return (
        <CodeBlock
          code={text}
          language={language}
          meta={
            typeof node?.properties?.["data-code-meta"] === "string"
              ? node.properties["data-code-meta"]
              : undefined
          }
          streaming={streaming}
          canRenderDiagram={canRenderMedia}
        >
          <BlockCodeContext.Provider value={true}>
            {trimTrailingNewlinesInCodeTree(children)}
          </BlockCodeContext.Provider>
        </CodeBlock>
      );
    },
    code: MarkdownCode,
    ...(canRenderMedia ? { p: MarkdownImageParagraph } : {}),
    img: function MarkdownImageContent({ src, alt, ...props }) {
      const { fileRoot, fileBase, renderLocalImage, assetUrl } =
        useContext(MarkdownActions);
      if (!canRenderMedia) return alt ? <span>{alt}</span> : null;
      if (typeof src === "string" && fileRoot !== undefined) {
        const reference = resolveLocalReference(fileRoot, src, fileBase);
        if (reference !== null && renderLocalImage !== undefined) {
          // 传还原后的 href,下游二次解析(renderLocalImage)不再见到 harden 伪影
          return <>{renderLocalImage(resolveRenderHref(src), alt ?? "")}</>;
        }
      }
      return (
        <MarkdownImage
          src={typeof src === "string" ? resolveRenderHref(src) : undefined}
          alt={typeof alt === "string" ? alt : undefined}
          workspacePath={fileRoot}
          assetUrl={assetUrl}
          {...props}
        />
      );
    },
    a: function MarkdownLink({ children, href, node }) {
      const isStreamingTail = useContext(IsStreamingTail);
      const [menu, setMenu] = useState<{ x: number; y: number; trigger: HTMLElement }>();
      const checks = useContext(ReplyFilesContext);
      const notify = useFeedback();
      const { fileRoot, fileBase, onOpenFile, onOpenExternal, canOpenUrl, isSystemBrowser } =
        useContext(MarkdownActions);
      const label = (
        <LinkLabelContext.Provider value={true}>
          {children}
        </LinkLabelContext.Provider>
      );
      const nameAt = typeof href === "string" ? href.indexOf(namePrefix) : -1;
      if (nameAt >= 0 && nameAt <= 1)
        return (
          <NamedReference
            name={decodeMarkdownHref(href!.slice(nameAt + namePrefix.length))}
          />
        );
      if (typeof href === "string" && /^\/?#.+/u.test(href) && !streaming) {
        const slug = decodeMarkdownHref(href.slice(href.indexOf("#") + 1));
        return (
          <TextLink
            type="button"
            onClick={(event) => {
              const document = event.currentTarget.closest(
                "[data-markdown-theme]",
              );
              const heading = Array.from(
                document?.querySelectorAll<HTMLElement>(
                  "[data-markdown-slug]",
                ) ?? [],
              ).find((node) => node.dataset.markdownSlug === slug);
              if (heading) scrollToMarkdownHeading(heading);
            }}
          >
            {label}
          </TextLink>
        );
      }
      if (typeof href === "string" && href.startsWith(replyFileTargetPrefix)) {
        const isBarePath = href.startsWith(bareReplyFileTargetPrefix);
        const prefix = isBarePath ? bareReplyFileTargetPrefix : replyFileTargetPrefix;
        const target = decodeReplyTarget(href.slice(prefix.length));
        const reference = checks && target ? resolveReplyFile(target, checks.root) : null;
        const isNameOnly = isBarePath && checks?.isNameOnly === true;
        return reference ? (
          <VerifiedReplyFile
            key={reference.path}
            reference={reference}
            inTextBlock={isBarePath && !isNameOnly}
            fileName={
              isNameOnly
                ? basenameOf(reference.path)
                : !isBarePath && typeof children === "string"
                  ? children
                  : undefined
            }
          >
            {label}
          </VerifiedReplyFile>
        ) : label;
      }
      if (fileRoot !== undefined && typeof href === "string" && !/^https?:\/\//i.test(href)) {
        const reference = resolveLocalReference(fileRoot, href, fileBase);
        if (reference !== null && onOpenFile !== undefined) {
          return (
            <TextLink
              type="button"
              className="inline-flex max-w-full items-baseline gap-1 wrap-anywhere align-baseline"
              data-hint={reference.path}
              onClick={(event) => onOpenFile(reference.path, reference.line, event.currentTarget)}
            >
              <FileDisplayIcon name={resolveIconName(reference.path)} className="ui-icon-16 shrink-0 self-center" />
              <span className="min-w-0 self-baseline">{label}</span>
            </TextLink>
          );
        }
      }
      const url = node?.data?.originalWebUrl ?? href;
      if (isStreamingTail && node?.data?.isBareUrlAtEnd) return label;
      if (onOpenExternal && typeof url === "string" && isExternalWebHref(url) && (canOpenUrl?.(url) ?? true)) {
        const link = (
          <TextLink
            type="button"
            className="wrap-anywhere font-medium"
            data-hint={url}
            aria-description={isSystemBrowser ? "用系统浏览器打开" : undefined}
            onContextMenu={(event) => {
              if (window.getSelection()?.isCollapsed === false) return;
              event.preventDefault();
              event.stopPropagation();
              setMenu({ x: event.clientX, y: event.clientY, trigger: event.currentTarget });
            }}
            onClick={() => {
              void onOpenExternal(url).catch((error: unknown) => {
                logger.warn("打开外链失败", { error });
                if (isSystemBrowser) {
                  notify?.({ message: "无法用系统浏览器打开链接", variant: "danger" });
                }
              });
            }}
          >
            {label}
            <span
              aria-hidden="true"
              data-markdown-count-ignore
              data-file-find-ignore
              className="ml-0.5 text-ui-caption whitespace-nowrap select-none"
            >
              {isSystemBrowser ? "↗ 系统浏览器" : "↗"}
            </span>
          </TextLink>
        );
        if (!menu) return link;
        return (
          <>
            {link}
            <ContextMenu
              label="链接菜单"
              trigger={menu.trigger}
              placement={{ x: menu.x, y: menu.y, side: "bottom" }}
              closing={false}
              onDismiss={() => setMenu(undefined)}
              entries={[{
                id: "copy-link",
                label: "复制链接",
                onSelect: () => {
                  void copyText(url).then((ok) =>
                    notify?.(ok
                      ? { message: "已复制链接", variant: "ok" }
                      : { message: "复制链接失败", variant: "danger" }),
                  );
                },
              }]}
            />
          </>
        );
      }
      // 锚点/自定义 scheme/无法解析的目标:不可点 span(ZCode 同款降级)
      return (
        <span
          className="wrap-anywhere"
          data-hint={typeof url === "string" ? url : undefined}
        >
          {label}
        </span>
      );
    },
    h1: (props) => <MarkdownHeading level="h1" {...props} />,
    h2: (props) => <MarkdownHeading level="h2" {...props} />,
    h3: (props) => <MarkdownHeading level="h3" {...props} />,
    h4: (props) => <MarkdownHeading level="h4" {...props} />,
    h5: (props) => <MarkdownHeading level="h5" {...props} />,
    h6: (props) => <MarkdownHeading level="h6" {...props} />,
    strong: ({ children }) => (
      <strong className="font-semibold">{children}</strong>
    ),
    blockquote: MarkdownQuote,
    input: MarkdownTask,
    ul: ({ children }) => (
      <ul className="my-3 list-disc space-y-1.5 pl-5 marker:text-ink-faint [&_ol]:my-1.5 [&_ul]:my-1.5">
        {children}
      </ul>
    ),
    ol: ({ children }) => (
      <ol className="my-3 list-decimal space-y-1.5 pl-6 marker:text-ink-faint [&_ol]:my-1.5 [&_ul]:my-1.5">
        {children}
      </ol>
    ),
    li: ({ children, node }) => (
      <li
        data-markdown-task={node?.properties["data-markdown-task"]}
        className="pl-1 [&>p]:my-0 [&>p]:inline"
      >
        {children}
      </li>
    ),
    table: MarkdownTable,
    th: ({
      children,
      node: _node,
      ...props
    }: ComponentProps<"th"> & { node?: unknown }) => {
      void _node;
      return (
        <th
          className="min-w-16 max-w-md whitespace-normal break-words border-b border-line px-2.5 py-1.5 text-left font-normal text-ink-faint"
          {...props}
        >
          {children}
        </th>
      );
    },
    td: ({
      children,
      node: _node,
      ...props
    }: ComponentProps<"td"> & { node?: unknown }) => {
      void _node;
      return (
        <td
          className="min-w-16 max-w-md whitespace-normal break-words border-b border-line px-2.5 py-1.5 align-top"
          {...props}
        >
          {children}
        </td>
      );
    },
    tr: ({
      children,
      node: _node,
      ...props
    }: ComponentProps<"tr"> & { node?: unknown }) => {
      void _node;
      return (
        <tr
          className="transition-colors last:[&>td]:border-b-0 hover:bg-hover/20"
          {...props}
        >
          {children}
        </tr>
      );
    },
  };
}

// ------------------------------------------------- 消息级渲染错误边界

type MarkdownRenderBoundaryProps = {
  readonly children: ReactNode;
  /** 出错时降级展示的 markdown 原文。 */
  readonly fallbackText: string;
  /** 内容变化时重置错误态(流式期间逐 chunk 自愈重试)。 */
  readonly resetKey: string;
};

type MarkdownRenderBoundaryState = {
  readonly error: string | null;
};

/**
 * 单条消息的 markdown 渲染异常在此降级为纯文本,不再冒泡到面板级边界
 * 打挂整个时间线(对齐 ZCode MessageResponseMarkdownBoundary)。
 */
class MarkdownRenderBoundary extends Component<
  MarkdownRenderBoundaryProps,
  MarkdownRenderBoundaryState
> {
  override state: MarkdownRenderBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): MarkdownRenderBoundaryState {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  static override contextType = LoggerContext;
  declare context: ContextType<typeof LoggerContext>;

  override componentDidCatch(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.context("markdown").warn("markdown 渲染失败，已降级为纯文本", {
      errorMessage: message,
      markdownLength: this.props.fallbackText.length,
    });
  }

  override componentDidUpdate(
    previousProps: MarkdownRenderBoundaryProps,
  ): void {
    if (
      this.state.error !== null &&
      previousProps.resetKey !== this.props.resetKey
    ) {
      this.setState({ error: null });
    }
  }

  override render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <div className="break-words whitespace-pre-wrap">
          {this.props.fallbackText}
        </div>
      );
    }
    return this.props.children;
  }
}

const noCodeRenderers: readonly MarkdownCodeRenderer[] = [];

function MarkdownViewBase({
  text,
  fileRoot,
  fileBase,
  replyFiles,
  onOpenFile,
  onOpenExternal,
  canOpenUrl,
  assetUrl,
  renderLocalImage,
  canRenderMedia = true,
  onToggleTask,
  streaming = false,
  canUseCodeRenderers = false,
  size = "base",
}: MarkdownActionProps & {
  readonly text: string;
  readonly replyFiles?: ReplyFiles;
  /** 关闭时，图片使用替代文字，图表围栏使用普通代码块。 */
  readonly canRenderMedia?: boolean;
  /** 流式输出中:streaming 解析模式 + remend 补全未闭合 markdown。 */
  readonly streaming?: boolean;
  /**
   * 启用工作台登记的代码块渲染器（如 ```visual 讲解图）：Agent 回答与
   * 文件预览打开；更新说明、工作流提示词等保持普通代码块。
   */
  readonly canUseCodeRenderers?: boolean;
  /** compact 用在卡片里：小一号字，标题不放大，段落贴紧。 */
  readonly size?: "base" | "compact" | "large";
}) {
  const systemBrowser = useContext(MarkdownSystemBrowser);
  // 独立页面嵌入的回复不能借用后台会话检查文件或打开隐藏的项目面板，页面自己能打开的除外。
  const pageFiles = useContext(MarkdownPageFiles);
  const projectFiles: ReplyFiles | undefined =
    pageFiles ?? (systemBrowser ? undefined : replyFiles);
  const checks = useMemo(
    () => createReplyChecks(projectFiles, projectFiles === pageFiles),
    [projectFiles, pageFiles],
  );
  const hasFiles = Boolean(replyFiles ?? projectFiles);
  useEffect(() => () => checks?.dispose(), [checks]);
  const { theme } = useContext(MarkdownAppearance);
  const registeredRenderers = useContext(MarkdownCodeRenderers);
  const logger = useLogger("markdown");
  // 保持组件类型稳定，正文或外层布局更新不能把已加载图片重新挂载。
  const components = useMemo(
    () => buildMarkdownComponents({ canRenderMedia, logger, streaming }),
    [canRenderMedia, streaming, logger],
  );
  const hasNames = useContext(MarkdownReferences) !== null;
  const { normalized, toggleTask } = useMemo(() => {
    const originalLines =
      onToggleTask && !streaming ? ([] as number[]) : undefined;
    const content = normalizeMessageSingleDollarMath(
      hasNames ? linkNames(text) : text,
    );
    const normalized = content.includes("![")
      ? normalizeConsecutiveMarkdownImageBlocks(content, originalLines)
      : content;
    const toggleTask: TaskChange | undefined =
      originalLines && onToggleTask
        ? (line, _renderedSource, checked) => {
            const originalLine = originalLines[line - 1] ?? line;
            const source = text.split(/\r\n|[\r\n]/u)[originalLine - 1];
            if (source !== undefined)
              onToggleTask(originalLine, source, checked);
          }
        : undefined;
    return { normalized, toggleTask };
  }, [hasNames, onToggleTask, streaming, text]);
  const actions = useMemo(
    () => ({
      fileRoot,
      fileBase,
      onOpenFile,
      assetUrl,
      renderLocalImage,
      onToggleTask: toggleTask,
      onOpenExternal: pageFiles?.openUrl ?? systemBrowser ?? onOpenExternal,
      isSystemBrowser: !pageFiles?.openUrl && Boolean(systemBrowser),
      canOpenUrl: canOpenUrl ?? projectFiles?.canOpenUrl,
    }),
    [
      fileRoot,
      fileBase,
      onOpenFile,
      assetUrl,
      renderLocalImage,
      toggleTask,
      onOpenExternal,
      systemBrowser,
      pageFiles?.openUrl,
      projectFiles?.canOpenUrl,
      canOpenUrl,
    ],
  );
  const blocks = useMemo(
    () => streaming ? parseMarkdownIntoBlocks(normalized) : undefined,
    [streaming, normalized],
  );
  // 段落分隔符落定后，正在输出的回复也能逐段验证路径。
  const openBlock = blocks
    ? blocks.length - Number(!/\r?\n[ \t]*\r?\n[ \t]*$/.test(normalized))
    : Number.POSITIVE_INFINITY;
  const parseReplyBlocks = useCallback(
    (markdown: string) =>
      blocks && markdown === normalized ? blocks : parseMarkdownIntoBlocks(markdown),
    [blocks, normalized],
  );
  return (
    // break-words:超长不可断 token(Windows 路径 / URL)按字符折行,不撑出横向滚动
    <div className="markdown-reading break-words" data-markdown-theme={theme} data-size={size}>
      <MarkdownRenderBoundary fallbackText={normalized} resetKey={normalized}>
        <MarkdownCodeRenderers.Provider value={canUseCodeRenderers ? registeredRenderers : noCodeRenderers}>
          <ReplyFilesContext.Provider value={checks}>
            <ReplyStreamEnd.Provider value={openBlock}>
              <MarkdownActions.Provider value={actions}>
                <Streamdown
                  animated={false}
                  isAnimating={streaming}
                  components={components}
                  // 只有真实流式输出使用 remend 补全语法，完成态收敛为 static。
                  mode={streaming ? "streaming" : "static"}
                  parseIncompleteMarkdown={streaming}
                  plugins={streamdownPlugins}
                  rehypePlugins={
                    hasFiles ? replyRehypePlugins : markdownRehypePlugins
                  }
                  remarkPlugins={markdownRemarkPlugins}
                  BlockComponent={hasFiles || streaming ? ReplyMarkdownBlock : undefined}
                  parseMarkdownIntoBlocksFn={
                    hasFiles || streaming ? parseReplyBlocks : undefined
                  }
                >
                  {normalized}
                </Streamdown>
              </MarkdownActions.Provider>
            </ReplyStreamEnd.Provider>
          </ReplyFilesContext.Provider>
        </MarkdownCodeRenderers.Provider>
      </MarkdownRenderBoundary>
    </div>
  );
}

/**
 * memo(按 props 浅比较):内容和文件链接处理不变时跳过整棵 Markdown 重解析
 * ——streamdown 的 unified 管线是消息流里最贵的渲染路径,配合条目级引用
 * 稳定,历史消息在流式期间零重渲。
 */
export const MarkdownView = memo(MarkdownViewBase);
