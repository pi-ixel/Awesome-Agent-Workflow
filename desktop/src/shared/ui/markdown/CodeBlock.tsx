import { downloadText } from "./downloadText.ts";
import { MarkdownAppearance } from "./theme.ts";
import { IconButton } from "../IconButton.tsx";
/**
 * 代码块 chrome(移植自 ZCode components/ai-elements/code-block.tsx 的
 * 头栏与动作按钮;高亮本体来自 streamdown 的 @streamdown/code 插件,
 * 这里只包壳:语言图标 + 语言标签 + 换行切换 + 复制 + mermaid 分支与放大预览)。
 */
import {
  ArrowDownToLineIcon,
  ListFilterIcon,
  Maximize2Icon,
  WrapTextIcon,
} from "../icons.tsx";
import { SegmentedControl } from "../controls/SegmentedControl.tsx";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { CopyButton } from "../CopyButton.tsx";
import { hintTooltipProps } from "../controls/HintTooltip.tsx";
import { useLogger } from "../../logging/react.ts";
import { FileDisplayIcon } from "../file-icons/fileDisplay.tsx";
import { resolveIconName } from "../file-icons/fileDisplayHelpers.ts";
import { DiagramPreviewDialog } from "./DiagramPreviewDialog.tsx";
import { MermaidBlock } from "./MermaidBlock.tsx";
import {
  codeHashOf,
  isCodeVisible,
  markCodeVisibleAndFlush,
} from "./deferredCodePlugin.ts";
import {
  getCurrentMermaidDocumentVisibility,
  isMermaidLanguage,
  resolveMermaidAutoRenderDecision,
  shouldRenderMermaidCodeBlock,
} from "./mermaidLanguage.ts";


/** 语言 → 示例文件名(ZCode 同款映射,用作头栏标签并解析文件图标)。 */
const LANGUAGE_DISPLAY_FILE_BY_LANGUAGE: Record<string, string> = {
  bash: "script.sh",
  cjs: "index.cjs",
  css: "style.css",
  go: "main.go",
  html: "index.html",
  javascript: "index.js",
  js: "index.js",
  jsx: "component.jsx",
  json: "data.json",
  markdown: "README.md",
  md: "README.md",
  mermaid: "diagram.mmd",
  mmd: "diagram.mmd",
  mjs: "index.mjs",
  python: "main.py",
  py: "main.py",
  rs: "main.rs",
  rust: "main.rs",
  sh: "script.sh",
  shell: "script.sh",
  toml: "config.toml",
  ts: "index.ts",
  tsx: "component.tsx",
  typescript: "index.ts",
  yaml: "config.yaml",
  yml: "config.yml",
  zsh: "script.zsh",
};

export function resolveCodeBlockDisplayFile(language: string): string {
  const normalized = language.trim().toLowerCase();
  return (
    LANGUAGE_DISPLAY_FILE_BY_LANGUAGE[normalized] ??
    `code.${normalized === "" ? "txt" : normalized}`
  );
}

interface CodeBlockContextType {
  code: string;
  toggleWrapLongLines: () => void;
  wrapLongLines: boolean;
}

const CodeBlockContext = createContext<CodeBlockContextType>({
  code: "",
  toggleWrapLongLines: () => {},
  wrapLongLines: false,
});

/**
 * 页面可见性修订号(移植 ZCode useDocumentVisibilityRevision):mermaid
 * 候选块在 visibilitychange 时重算渲染预算——后台标签页攒下的块回前台后
 * 有机会补渲染。仅 mermaid 候选注册监听,普通代码块不批量挂监听。
 */
function useDocumentVisibilityRevision(enabled: boolean): number {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    if (
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function"
    ) {
      return;
    }

    const handleVisibilityChange = () => {
      setRevision((current) => current + 1);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled]);

  return revision;
}

/** 切换代码块的换行状态。 */
function CodeBlockWrapButton() {
  const { toggleWrapLongLines, wrapLongLines } = useContext(CodeBlockContext);
  const hint = hintTooltipProps("自动换行");
  return (
    <IconButton
      type="button"
      aria-label="自动换行"
      aria-pressed={wrapLongLines}
      onClick={toggleWrapLongLines}
      {...hint}
      className={`flex shrink-0 items-center justify-center rounded-control text-ink-faint transition-colors hover:bg-raised hover:text-ink ${
 wrapLongLines ? "bg-raised text-ink" : ""
 }`}
    >
      <WrapTextIcon />
    </IconButton>
  );
}

/** mermaid 放大预览钮(渲染完成后可用)。 */
function CodeBlockPreviewButton({
  disabled,
  onClick,
}: {
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const hint = hintTooltipProps("放大查看(双击图表亦可)");
  return (
    <IconButton
      type="button"
      aria-label="放大预览图表"
      disabled={disabled}
      {...hint}
      onClick={onClick}
      className="flex shrink-0 items-center justify-center rounded-control text-ink-faint transition-colors hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
    >
      <Maximize2Icon />
    </IconButton>
  );
}

export type CodeBlockProps = HTMLAttributes<HTMLDivElement> & {
  /** 原始代码文本(复制 / mermaid 判定用)。 */
  readonly code: string;
  readonly language: string;
  readonly meta?: string;
  /** 高亮后的 pre > code 子树(由 streamdown 的 code 插件产出)。 */
  readonly children?: ReactNode;
  readonly appTheme?: "dark" | "warm";
  /**
   * 消息是否仍在流式输出(由 MarkdownView 的 pre 映射从消息级 streaming
   * 透传;缺省 false 兼容静态渲染)。流式期按 ZCode 跳过 mermaid 分支、
   * 只显示纯代码,完成后一次性入队渲染——避免逐 chunk 重挂 MermaidBlock
   * 反复占用全局串行渲染队列。
   */
  readonly streaming?: boolean;
};

export function CodeBlock({
  code,
  language,
  meta,
  children,
  appTheme,
  streaming = false,
  ...props
}: CodeBlockProps) {
  const appearance = useContext(MarkdownAppearance);
  const [isWrapped, setIsWrapped] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(false);
  const [isSource, setIsSource] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<{ code: string; svg: string } | null>(null);
  const previewSvg = preview?.code === code ? preview.svg : null;
  const setPreviewSvg = useCallback((svg: string | null) => {
    setPreview(svg === null ? null : { code, svg });
  }, [code]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // 最新代码哈希（流式期逐 chunk 变化）；IO 回调经此取当前块
  const hashRef = useRef<string>("");
  useLayoutEffect(() => {
    hashRef.current = codeHashOf(code);
  }, [code]);
  const closePreview = useCallback(() => setPreviewOpen(false), []);
  const toggleWrapLongLines = useCallback(() => {
    setIsWrapped((current) => !current);
    setShowLineNumbers(false);
  }, []);
  const contextValue = useMemo(
    () => ({ code, toggleWrapLongLines, wrapLongLines: isWrapped }),
    [code, isWrapped, toggleWrapLongLines],
  );
  const canRenderMermaidCode = shouldRenderMermaidCodeBlock(language, code);
  const documentVisibilityRevision =
    useDocumentVisibilityRevision(canRenderMermaidCode);
  // 渲染预算门禁(移植 ZCode):可见性 + 源码规模 + 复杂度评分,
  // 超限退纯文本——防巨型图在 native 层构造大 SVG 造成 OOM。
  const logger = useLogger("ui");
  const mermaidAutoRenderDecision = useMemo(() => {
    if (!canRenderMermaidCode) {
      return null;
    }

    return resolveMermaidAutoRenderDecision(code, {
      documentVisibilityState: getCurrentMermaidDocumentVisibility(),
    });
    // documentVisibilityRevision 不被读、只做重算触发器：visibilitychange
    // 后用当前页面可见性重评预算（ZCode 同款机制）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canRenderMermaidCode, code, documentVisibilityRevision]);
  const canRenderMermaid =
    canRenderMermaidCode && mermaidAutoRenderDecision?.shouldRender === true;
  // 流式期跳过 mermaid 分支(见 streaming prop 注释)
  const showMermaid = canRenderMermaid && !streaming;

  useEffect(() => {
    if (!mermaidAutoRenderDecision || mermaidAutoRenderDecision.shouldRender) {
      return;
    }

    logger.debug("[CodeBlock] Mermaid 自动渲染跳过", {
      reason: mermaidAutoRenderDecision.reason,
      ...mermaidAutoRenderDecision.metrics,
    });
  }, [logger, mermaidAutoRenderDecision]);

  const [previousShowMermaid, setPreviousShowMermaid] = useState(showMermaid);
  if (previousShowMermaid !== showMermaid) {
    setPreviousShowMermaid(showMermaid);
    if (!showMermaid) {
      setPreviewSvg(null);
      setPreviewOpen(false);
    }
  }

  // 首帧同步量位（useLayoutEffect 在绘制前跑）：本块在首屏视口内（±200px
  // 预高亮带）就立即标记可见并冲刷排队高亮——微任务在绘制前完成，首屏块
  // 不会出现素色闪烁。视口外块走下方 IO。mermaid 分支接管时不排高亮
  // （图渲染成功后 code 子树不可见；流式期/超预算退回的代码块照常高亮）。
  useLayoutEffect(() => {
    if (showMermaid) return;
    const hash = hashRef.current;
    if (isCodeVisible(hash)) return;
    const node = containerRef.current;
    if (node === null) return;
    const rect = node.getBoundingClientRect();
    if (rect.top < window.innerHeight + 200 && rect.bottom > -200) {
      markCodeVisibleAndFlush(hash);
    }
  });

  // 视口外块：进入视口（±200px 预高亮带）后冲刷高亮。观察的是节点而非
  // 代码内容，流式换哈希不重建观察器。
  useEffect(() => {
    if (showMermaid) return;
    const node = containerRef.current;
    if (node === null || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        const hash = hashRef.current;
        if (!isCodeVisible(hash)) {
          markCodeVisibleAndFlush(hash);
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [showMermaid]);

  // 头栏标签 = 原始语言 token（ZCode languageLabel 语义，空语言兜底
  // "text"）；语言映射的示例文件名只用于解析头栏文件图标。
  const displayFile = resolveCodeBlockDisplayFile(language.trim());
  const fileIconName = resolveIconName(displayFile);
  const languageLabel = language.trim() === "" ? "text" : language.trim();
  const lineCount = useMemo(
    () => code.replace(/\r?\n$/u, "").split("\n").length,
    [code],
  );
  const numbers = useMemo(
    () =>
      showLineNumbers
        ? Array.from({ length: lineCount }, (_, index) => index + 1).join("\n")
        : "",
    [lineCount, showLineNumbers],
  );

  return (
    <CodeBlockContext.Provider value={contextValue}>
      <div
        ref={containerRef}
        className="group relative my-4 w-full overflow-hidden rounded-popover border border-line bg-surface"
        data-language={language}
        data-markdown-count-ignore={canRenderMermaidCode || undefined}
        style={{
          containIntrinsicSize: "auto 200px",
          contentVisibility: "auto",
        }}
        {...props}
      >
        <div
          data-markdown-count-ignore
          data-file-find-ignore
          className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 text-ui-base text-ink-mute"
        >
          <span className="flex min-w-0 items-center gap-2">
            <FileDisplayIcon
              name={fileIconName}
              className="ui-icon-16 shrink-0"
            />
            <span className="min-w-0 truncate font-mono lowercase">
              {languageLabel}
            </span>
            <span className="markdown-mono shrink-0 text-ui-caption">
              {lineCount} 行
            </span>
            {meta && (
              <span
                className="min-w-0 truncate text-ui-caption"
                data-hint={meta}
              >
                {meta}
              </span>
            )}
          </span>
          <div className="-my-1 -mr-1 flex items-center gap-1">
            {/* 有意偏离 ZCode：启发式命中的无标注块也显示放大钮（ZCode 只看
                isMermaidLanguage，启发式块给出的是对图主体无效的换行钮）。 */}
            {isMermaidLanguage(language) || canRenderMermaid ? (
              <>
                {showMermaid && (
                  <SegmentedControl
                    groupLabel="Mermaid 显示方式"
                    value={isSource ? "source" : "diagram"}
                    options={[
                      { value: "diagram", label: "图表" },
                      { value: "source", label: "源码" },
                    ]}
                    onChange={(value) => setIsSource(value === "source")}
                  />
                )}
                <IconButton
                  appearance="toolbar"
                  iconSize="compact"
                  aria-label="导出 SVG"
                  disabled={!previewSvg}
                  onClick={() => {
                    if (!previewSvg) return;
                    downloadText(
                      "diagram.svg",
                      previewSvg,
                      "image/svg+xml;charset=utf-8",
                    );
                  }}
                >
                  <ArrowDownToLineIcon className="ui-icon-14" />
                </IconButton>
                <CodeBlockPreviewButton
                  disabled={!canRenderMermaid || previewSvg === null}
                  onClick={() => setPreviewOpen(true)}
                />
              </>
            ) : (
              <>
                <CodeBlockWrapButton />
                <IconButton
                  appearance="toolbar"
                  iconSize="compact"
                  aria-label={showLineNumbers ? "隐藏行号" : "显示行号"}
                  aria-pressed={showLineNumbers}
                  onClick={() => {
                    if (!showLineNumbers) setIsWrapped(false);
                    setShowLineNumbers((visible) => !visible);
                  }}
                >
                  <ListFilterIcon className="ui-icon-14" />
                </IconButton>
              </>
            )}
            <CopyButton
              getText={() => code}
              label={canRenderMermaidCode ? "复制 Mermaid 源码" : "复制代码"}
              iconOnly
              size="md"
            />
          </div>
        </div>
        <div className="min-w-0">
          {showMermaid && !isSource ? (
            <MermaidBlock
              key={code}
              code={code}
              theme={appTheme ?? appearance.theme}
              onOpenPreview={() => setPreviewOpen(true)}
              onPreviewSvgChange={setPreviewSvg}
            />
          ) : (
            <div className="flex min-w-0">
              {!!numbers && !isWrapped && (
                <pre
                  aria-hidden="true"
                  data-markdown-count-ignore
                  data-file-find-ignore
                  className="markdown-mono select-none border-r border-line px-2.5 py-2 text-right text-ui-sm leading-relaxed text-ink-mute"
                >
                  {numbers}
                </pre>
              )}
              <pre
                className={`markdown-mono min-w-0 flex-1 px-3 py-2 text-ui-sm leading-relaxed [&_code]:text-ui-sm ${isWrapped ? "whitespace-pre-wrap break-words" : "overflow-x-auto whitespace-pre"}`}
              >
                {showMermaid && isSource ? code : (children ?? code)}
              </pre>
            </div>
          )}
        </div>
        {previewSvg !== null && (
          <DiagramPreviewDialog
            key={String(previewOpen)}
            open={previewOpen}
            onClose={closePreview}
            svg={previewSvg}
          />
        )}
      </div>
    </CodeBlockContext.Provider>
  );
}
