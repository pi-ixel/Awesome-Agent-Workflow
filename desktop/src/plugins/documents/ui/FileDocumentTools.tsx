import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { UiIcon } from "../../../shared/ui/UiIcon.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../shared/ui/TreeMotion.tsx";
import type { DocumentsService } from "../service.ts";
import type { MarkdownEditorApi } from "./MarkdownSourceEditor.tsx";
import { FileAnnotations } from "./FileAnnotations.tsx";
import { createPortal } from "react-dom";
import { SearchIcon, ChevronRightIcon, EllipsisIcon } from "../../../shared/ui/icons.tsx";
import { FindBar, findActionClass, findFieldClass } from "../../../shared/ui/controls/FindBar.tsx";
import { ActionButton, keyboardFocusClass, rowSelectedClass } from "../../../shared/ui/controls.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import type { MarkdownFindOption } from "./markdownFind.ts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { MarkdownOutline } from "../../../shared/ui/markdown/MarkdownOutline.tsx";
import { scrollToMarkdownHeading } from "../../../shared/ui/markdown/readingMarkup.ts";
import { fileHeadings, fileTextRanges } from "./fileDocumentIndex.ts";

const noFindSubscription = () => () => {};
const noFindSnapshot = () => null;
const markdownFindOptions: readonly { key: MarkdownFindOption; label: string }[] = [
  { key: "caseSensitive", label: "区分大小写" },
  { key: "regexp", label: "正则表达式" },
  { key: "wholeWord", label: "全词匹配" },
];
export function FileDocumentTools({
  documents,
  editor,
  toolbar,
  project,
  scope,
  path,
  text,
  markdown,
  source,
  reveal,
  children,
}: {
  documents: DocumentsService;
  editor?: MarkdownEditorApi | null;
  toolbar?: HTMLElement | null;
  project?: string;
  scope: string;
  path: string;
  text: string;
  markdown: boolean;
  source: boolean;
  reveal: (line: number) => void;
  children: ReactNode;
}) {
  const [outline, setOutline] = useState(false);
  const outlineButton = useRef<HTMLButtonElement>(null);
  const closeOutline = useCallback(() => setOutline(false), []);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [ranges, setRanges] = useState<Range[]>([]);
  const [section, setSection] = useState(0);
  const content = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const { menu, open: openMenu, dismiss: dismissMenu } = useMenuController();
  const editorFind = editor?.find;
  const editorMatches = useSyncExternalStore(
    editorFind?.subscribe ?? noFindSubscription,
    editorFind?.getSnapshot ?? noFindSnapshot,
  );
  const headings = useMemo(
    () => (markdown ? fileHeadings(text) : []),
    [text, markdown],
  );
  const { tree, roots } = useMemo(() => {
    const stack: number[] = [];
    const roots: number[] = [];
    const children = headings.map((): number[] => []);
    const tree = headings.map((heading, i) => {
      while (stack.length && headings[stack.at(-1)!]!.level >= heading.level)
        stack.pop();
      const ancestors = [...stack];
      const parent = stack.at(-1);
      (parent === undefined ? roots : children[parent]!).push(i);
      stack.push(i);
      return {
        ...heading,
        ancestors,
        depth: ancestors.length,
        children: children[i]!,
      };
    });
    return { tree, roots };
  }, [headings]);
  const [expanded, setExpanded] = useState<ReadonlySet<number> | null>(null);
  const isExpanded = (i: number) =>
    expanded ? expanded.has(i) : tree[i]?.depth === 0;
  const toggle = (i: number) =>
    setExpanded((current) => {
      const next = new Set(
        current ?? tree.flatMap((node, j) => (node.depth === 0 ? [j] : [])),
      );
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const branches = tree.flatMap((node, index) => node.children.length ? [index] : []);
  const allExpanded = branches.length > 0 && branches.every(isExpanded);
  const toggleAllLabel = allExpanded ? "全部折叠" : "全部展开";
  const iconButton =
    "flex size-7 shrink-0 items-center justify-center rounded-control text-ink-subtle transition-colors hover:bg-surface-hover hover:text-ink";
  const name = `file-find-${scope.replace(/[^a-z0-9]/gi, "")}`;
  useEffect(() => documents.fileFind.register(scope), [documents, scope]);
  const openFind = useCallback(() => {
    if (!open) {
      const selected = editorFind?.selectedText();
      if (selected) setQuery(selected);
      if (!editorFind) reveal(Number.MAX_SAFE_INTEGER);
      setOpen(true);
    }
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [editorFind, open, reveal]);
  const closeFind = useCallback(() => {
    setOpen(false);
    if (editorFind) editorFind.focus();
    else searchButton.current?.focus();
  }, [editorFind]);
  const move = useCallback((direction: number) => {
    if (editorFind) editorFind.move(direction);
    else setIndex((i) =>
      ranges.length ? (i + direction + ranges.length) % ranges.length : 0,
    );
  }, [editorFind, ranges.length]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (documents.fileFind.owner(event) !== scope) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopImmediatePropagation();
        openFind();
      } else if (open && event.key === "Escape" && !menu && !event.isComposing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeFind();
      } else if ((event.key === "F3" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g")) &&
        (open || editorFind)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (open || editorMatches?.query.valid) move(event.shiftKey ? -1 : 1);
        else openFind();
      }
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [documents, scope, open, openFind, closeFind, editorFind, editorMatches?.query.valid, menu, move]);
  useEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open, source]);
  useEffect(() => {
    if (open) editorFind?.show(query);
    else editorFind?.close();
  }, [editorFind, open, query]);
  useEffect(() => () => editorFind?.close(), [editorFind]);
  useEffect(() => {
    const root = content.current;
    if (!root || !open || editor) return;
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setRanges(fileTextRanges(root, query));
        setIndex(0);
      }, 100);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [open, query, source, text, editor]);
  useEffect(() => {
    const registry = CSS.highlights;
    if (!registry || typeof Highlight === "undefined") return;
    if (open && !editorFind) {
      registry.set(name, new Highlight(...ranges));
      registry.set(
        `${name}-active`,
        new Highlight(...(ranges[index] ? [ranges[index]] : [])),
      );
    }
    return () => {
      registry.delete(name);
      registry.delete(`${name}-active`);
    };
  }, [ranges, index, name, open, editorFind]);
  useEffect(() => {
    if (open && !editorFind)
      ranges[index]?.startContainer.parentElement?.scrollIntoView?.({
        block: "center",
      });
  }, [ranges, index, open, editorFind]);
  useEffect(() => {
    const root = content.current;
    if (!root || !outline) return;
    const targets = Array.from(
      root.querySelectorAll<HTMLElement>(
        source ? "[data-file-line]" : "[data-markdown-slug]",
      ),
    );
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = root.getBoundingClientRect().top + 32;
        let low = 0;
        let high = targets.length;
        while (low < high) {
          const middle = Math.floor((low + high) / 2);
          if (targets[middle]!.getBoundingClientRect().top <= top)
            low = middle + 1;
          else high = middle;
        }
        const active = targets[Math.max(0, low - 1)];
        const sourceLine = Number(active?.dataset.fileLine);
        if (!source) setSection(Math.max(0, low - 1));
        else if (Number.isFinite(sourceLine)) {
          let index = headings.length - 1;
          while (index >= 0 && headings[index]!.line > sourceLine) index -= 1;
          setSection(Math.max(0, index));
        }
      });
    };
    root.addEventListener("scroll", update, true);
    update();
    return () => {
      root.removeEventListener("scroll", update, true);
      cancelAnimationFrame(frame);
    };
  }, [outline, source, headings]);
  function jump(i: number) {
    const heading = headings[i];
    if (!heading) return;
    if (editor) {
      editor.reveal(heading.line);
      return;
    }
    if (source) reveal(heading.line);
    requestAnimationFrame(() => {
      const root = content.current;
      const element = source
        ? root?.querySelector(`[data-file-line="${heading.line}"]`)
        : root?.querySelectorAll("h1,h2,h3,h4,h5,h6")[i];
      if (element instanceof HTMLElement) scrollToMarkdownHeading(element);
      setSection(i);
    });
  }
  function renderBranch(i: number) {
    const heading = tree[i]!;
    const expanded = isExpanded(i);
    const active = section === i ||
      (tree[section]?.ancestors.includes(i) && !expanded);
    const hasChildren = heading.children.length > 0;
    const branchId = `outline-${scope}-${i}`;
    return (
      <div key={`${heading.line}-${i}`}>
        <div
          className={`flex items-center rounded-control ${active ? rowSelectedClass + " text-ink" : "text-ink-soft hover:bg-surface-hover"}`}
          style={{ paddingLeft: `${heading.depth * 10}px` }}
        >
          {hasChildren ? (
            <IconButton iconSize="compact"
              type="button"
              className={`flex shrink-0 items-center justify-center rounded-control hover:bg-hover ${keyboardFocusClass}`}
              aria-label={`${expanded ? "折叠" : "展开"} ${heading.title}`}
              aria-expanded={expanded}
              aria-controls={branchId}
              onClick={() => toggle(i)}
            >
              <ChevronRightIcon className={`ui-icon-12 ${treeChevronClass} ${expanded ? "rotate-90" : ""}`} />
            </IconButton>
          ) : (
            <span className="w-5 shrink-0" />
          )}
          <NavigationRow
            layout="compound"
            data-hint={heading.title}
            aria-current={section === i ? "location" : undefined}
            className={`py-1.5 pr-2 ${heading.level === 1 ? "text-ui-base font-semibold" : heading.level === 2 ? "text-ui-caption font-medium" : "text-ui-sm font-normal"}`}
            onClick={() => jump(i)}
          >
            <span className="min-w-0 truncate">{heading.title}</span>
          </NavigationRow>
        </div>
        {hasChildren && (
          <TreeBranch id={branchId} open={expanded}>
            {heading.children.map(renderBranch)}
          </TreeBranch>
        )}
      </div>
    );
  }
  const matchCount = editorFind ? editorMatches?.matchCount ?? 0 : ranges.length;
  const activeIndex = editorFind ? editorMatches?.activeIndex ?? -1 : ranges.length ? index : -1;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-file-search-scope={scope}
    >
      <style>{`::highlight(${name}) { background: var(--color-find-highlight); color: var(--color-ink); } ::highlight(${name}-active) { background: var(--color-find-highlight-active); color: var(--color-find-highlight-active-ink); }`}</style>
      {toolbar
        ? createPortal(
            <>
              {markdown && (
                <IconButton
                  ref={outlineButton}
                  type="button"
                  aria-label="大纲"
                  data-hint="大纲"
                  aria-expanded={outline}
                  className={`${iconButton} ${outline ? "bg-selected text-ink" : ""}`}
                  onClick={() => setOutline((v) => !v)}
                >
                  <UiIcon
                    className="ui-icon-14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  >
                    <path d="M4 5h16M8 12h12M8 19h12M4 10v9" />
                  </UiIcon>
                </IconButton>
              )}
              <IconButton
                ref={searchButton}
                type="button"
                aria-label="搜索文件"
                data-hint="搜索文件（Ctrl+F）"
                className={`${iconButton} ${open ? "bg-selected text-ink" : ""}`}
                onClick={openFind}
              >
                <SearchIcon className="ui-icon-14" />
              </IconButton>
            </>,
            toolbar,
          )
        : null}
      {project && (
        <FileAnnotations
          documents={documents}
          root={content}
          project={project}
          path={path}
          text={text}
          source={source}
          instance={scope}
          reveal={reveal}
          sourceEditor={editor}
        />
      )}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {outline && (
          <MarkdownOutline
            label="文件大纲"
            trigger={outlineButton}
            onClose={closeOutline}
            count={headings.length}
            actions={
              branches.length > 0 && (
                <IconButton
                  type="button"
                  aria-label={toggleAllLabel}
                  data-hint={toggleAllLabel}
                  className={iconButton}
                  onClick={() =>
                    setExpanded(new Set(allExpanded ? [] : branches))
                  }
                >
                  <UiIcon
                    className="ui-icon-14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path
                      d={
                        allExpanded
                          ? "m8 3 4 4 4-4M8 21l4-4 4 4M5 12h14"
                          : "m8 7 4-4 4 4M8 17l4 4 4-4M5 12h14"
                      }
                    />
                  </UiIcon>
                </IconButton>
              )
            }
          >
            {roots.map(renderBranch)}
          </MarkdownOutline>
        )}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={content} className="flex min-h-0 min-w-0 flex-1 flex-col">
            {children}
          </div>
          {open && (
            <FindBar
              label="文件查找"
              placeholder="搜索当前文件"
              query={query}
              matchCount={matchCount}
              activeIndex={activeIndex}
              onQueryChange={setQuery}
              onPrevious={() => move(-1)}
              onNext={() => move(1)}
              onClose={closeFind}
              inputRef={input}
              enterNavigates
              actions={editorFind && editorMatches && (
                <div className="flex shrink-0 items-center gap-0.5 border-l border-line pl-1.5">
                  <ActionButton
                    tone="ghost"
                    aria-expanded={replaceOpen}
                    className="shrink-0 px-1.5 text-ui-caption"
                    onClick={() => setReplaceOpen((expanded) => !expanded)}
                  >
                    替换
                  </ActionButton>
                  <IconButton iconSize="compact"
                    type="button"
                    aria-label="更多查找选项"
                    data-hint="更多查找选项"
                    aria-haspopup="menu"
                    aria-expanded={!!menu && !menu.closing}
                    className={findActionClass}
                    onClick={(event) => {
                      if (menu && !menu.closing) {
                        dismissMenu();
                        return;
                      }
                      openMenu("markdown-find", "更多查找选项", [
                        ...markdownFindOptions.map(({ key, label }) => ({
                          id: key,
                          label,
                          checked: editorMatches.query[key],
                          onSelect: () => editorFind.setQuery({ [key]: !editorMatches.query[key] }),
                        })),
                        { type: "separator" },
                        { id: "select-matches", label: "选中全部匹配", disabled: !matchCount, onSelect: editorFind.selectAll },
                      ], { trigger: event.currentTarget });
                    }}
                  >
                    <EllipsisIcon className="ui-icon-14" />
                  </IconButton>
                </div>
              )}
            >
              {editorFind && editorMatches && replaceOpen && (
                <div className="flex min-h-9 items-center gap-1.5 border-t border-line px-2">
                  <input
                    aria-label="替换为"
                    placeholder="替换为"
                    className={findFieldClass}
                    value={editorMatches.query.replace}
                    onChange={(event) => editorFind.setQuery({ replace: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || event.nativeEvent.isComposing || !matchCount) return;
                      event.preventDefault();
                      editorFind.replace(false);
                    }}
                  />
                  <ActionButton tone="ghost" disabled={!matchCount} className="shrink-0 px-1.5 text-ui-caption"
                    onClick={() => editorFind.replace(false)}>
                    替换当前
                  </ActionButton>
                  <ActionButton tone="ghost" disabled={!matchCount} className="shrink-0 px-1.5 text-ui-caption"
                    onClick={() => editorFind.replace(true)}>
                    全部替换
                  </ActionButton>
                </div>
              )}
            </FindBar>
          )}
        </div>
      </div>
      {open && editorFind && menu && (
        <ContextMenu entries={menu.entries} placement={menu.placement} label={menu.label}
          trigger={menu.trigger} closing={menu.closing} onDismiss={dismissMenu} />
      )}
    </div>
  );
}
