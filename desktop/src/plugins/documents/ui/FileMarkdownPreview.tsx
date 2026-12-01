import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { documentTextIndex } from "./documentAnnotationIndex.ts";

const countFormat = new Intl.NumberFormat("zh-CN");
const ignoredForStatistics =
  "[data-markdown-count-ignore], [data-footnote-backref]";
const nonWhitespace = /\S/u;

function sourceLineCount(text: string) {
  const lines = text.match(/\r\n|[\r\n]/g)?.length ?? 0;
  return lines + (text && !/[\r\n]$/.test(text) ? 1 : 0);
}

/** Keep all text/anchors in the DOM, but let the browser skip offscreen layout.
 * This is deliberately file-preview-only: streaming chat keeps its own layout.
 */
export function FileMarkdownPreview(
  props: ComponentProps<typeof MarkdownView>,
) {
  const root = useRef<HTMLDivElement>(null);
  const [characters, setCharacters] = useState<{
    source: string;
    count: number;
  }>();
  const lineCount = useMemo(() => sourceLineCount(props.text), [props.text]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const { text } = documentTextIndex(element, ignoredForStatistics);
        let count = 0;
        for (const character of text) {
          if (nonWhitespace.test(character)) count++;
        }
        setCharacters((previous) =>
          previous?.source === props.text && previous.count === count
            ? previous
            : { source: props.text, count },
        );
      });
    };
    const observer = new MutationObserver(schedule);
    observer.observe(element, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    schedule();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [props.text]);
  useEffect(() => {
    const body = root.current?.querySelector("[data-markdown-theme] > div");
    if (!body || !CSS.supports?.("content-visibility", "auto")) return;
    // Small files gain little from containment. Headings stay laid out so the
    // outline can measure them without forcing every offscreen subtree open.
    const blocks = Array.from(body.children).filter(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && !/^H[1-6]$/.test(node.tagName),
    );
    if (blocks.length < 80) return;
    // Read all heights before writing styles. Exact initial placeholders avoid
    // changing the initial scrollbar/outline positions to rough estimates.
    const heights = blocks.map((node) => node.getBoundingClientRect().height);
    blocks.forEach((node, i) => {
      node.style.containIntrinsicBlockSize = `auto ${heights[i]}px`;
      node.style.contentVisibility = "auto";
    });
    return () => {
      blocks.forEach((node) => {
        node.style.removeProperty("content-visibility");
        node.style.removeProperty("contain-intrinsic-block-size");
      });
    };
  }, [props.text]);
  return (
    <>
      <div
        ref={root}
        role="region"
        aria-label="Markdown 正文"
        className="min-h-0 flex-1 overflow-auto p-4"
      >
        {/* Agent 写进 .md 的讲解图在预览里同样渲染（含带脚本的沙箱图） */}
        <MarkdownView {...props} canUseCodeRenderers />
      </div>
      <footer
        aria-label="Markdown 统计"
        data-file-find-ignore
        className="shrink-0 truncate border-t border-line px-4 py-1.5 text-ui-caption tabular-nums text-ink-mute"
      >
        {countFormat.format(lineCount)} 行 ·{" "}
        {characters?.source === props.text
          ? countFormat.format(characters.count)
          : "—"}{" "}
        字
      </footer>
    </>
  );
}
