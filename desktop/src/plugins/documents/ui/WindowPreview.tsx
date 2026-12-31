import { useDocumentControls } from "../editor/workbenchBindings.ts";
import {
  memo,
  useEffectEvent,
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  startTransition,
} from "react";
import {
  settingsTextareaClass,
  fieldSurfaceClass,
} from "../../../shared/ui/inputStyles.ts";
import hljs from "highlight.js/lib/common";
import { ActionButton, Listbox } from "../../../shared/ui/controls.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { usePanelLocation } from "../../../shared/ui/panelLocation.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import { encodedMark, receiveEncoded, type EncodedTarget } from "../search/encodedHit.ts";
import { receiveLocation, type Grant } from "../search/textLocation.ts";
import { isRemoteProjectPath, pathKey } from "../../../shared/panelPaths.ts";
import type { DocumentsService } from "../service.ts";
import {
  advance,
  initial,
  markdownPrefix,
  type Context,
  blockSize,
  sourceSegment,
  editedText,
  decodePage,
  type Page,
  type Encoding,
  type WindowInfo,
} from "../files/textWindow.ts";

const encodings = ["utf-8", "utf-16le", "utf-16be", "gb18030"].map((value) => ({
  value,
  label: value.toUpperCase(),
}));
const Block = memo(function Block({
  page,
  language,
  formatted,
  prefix,
}: {
  page: Page;
  language: string;
  formatted: boolean;
  prefix: string;
}) {
  const [rich, setRich] = useState(false);
  useEffect(() => {
    if (!formatted) return;
    const timer = setTimeout(() => startTransition(() => setRich(true)), 30);
    return () => clearTimeout(timer);
  }, [formatted]);
  if (formatted && rich && /^(md|markdown)$/.test(language))
    return <MarkdownView text={prefix + page.text} canRenderMedia={false} />;
  if (formatted && rich && hljs.getLanguage(language)) {
    const html = hljs
      .highlight(prefix + page.text, { language, ignoreIllegals: true })
      .value.replace(/^(<span class="hljs-comment">)\/\*\n/, "$1");
    return (
      <pre
        className="m-0 whitespace-pre-wrap break-all"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return <pre className="m-0 whitespace-pre-wrap break-all">{page.text}</pre>;
});

const button = (
  busy: boolean,
  name: string,
  click: () => void,
  disabled = false,
) => (
  <ActionButton
    tone="secondary"
    size="compact"
    onClick={click}
    disabled={busy || disabled}
  >
    {name}
  </ActionButton>
);

export function WindowPreview({
  documents,
  path,
  info,
  pinTab,
  grant,
  openFull,
  reload,
}: {
  documents: DocumentsService;
  path: string;
  info: WindowInfo;
  pinTab?:()=>void;
  grant?: Grant;
  openFull?: () => void;
  reload: () => void;
}) {
  const { saveCurrent } = useDocumentControls();
  const remote = isRemoteProjectPath(path);
  const [encoding, setEncoding] = useState(info.encoding);
  const [formatted, setFormatted] = useState(true);
  type ViewPage = Page & { highlight?: ReturnType<typeof encodedMark> };
  const [pages, setPages] = useState<ViewPage[]>([]);
  const [encoded, setEncoded] = useState<EncodedTarget>();
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(info.dirty);
  const [failure, setFailure] = useState("");
  const [location, locate] = useState<ReturnType<typeof sourceSegment>>();
  const [confirmFull, setConfirmFull] = useState(false);
  const [editing, setEditing] = useState<Page | null>(null);
  useLayoutEffect(()=>{if (dirty || editing) pinTab?.();},[dirty,editing,pinTab]);
  const viewport = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const language = path.split(".").at(-1)?.toLowerCase() ?? "text";
  const send = documents.textWindow!;
  const pending = useRef(false);
  const checkpoints = useRef(new Map<number, Context>());
  const [context, setContext] = useState<{
    index: number;
    state: Context;
  } | null>(null);
  const jump = useRef<number | null>(null);
  const remember = useCallback((index: number, state: Context) => {
    const cache = checkpoints.current;
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(index, state);
  }, []);
  const scan = useCallback(
    async (index: number, cancelled: () => boolean) => {
      let i = 0,
        state = initial;
      for (const [at, ctx] of checkpoints.current)
        if (at <= index && at > i) {
          i = at;
          state = ctx;
        }
      for (; i < index; i++) {
        if (cancelled()) return;
        const chunk = await send(path, { op: "read", offset: i * blockSize });
        if (cancelled() || !chunk) return;
        if (chunk.version !== info.version)
          throw Error("原文件已变化，请重新加载");
        state = advance(
          state,
          decodePage(chunk, i, encoding, state.end),
          language,
        );
        if (i % 64 === 63) remember(i + 1, state);
      }
      remember(index, state);
      return state;
    },
    [encoding, language, path, info.version, remember, send],
  );

  useLayoutEffect(() => {
    if (!openFull || !grant || dirty || editing || encoding !== "utf-8") return;
    return receiveLocation(grant, (target) => {
      if (
        !grant.current() ||
        !documents.isActive() ||
        pathKey(target.path) !== pathKey(path) ||
        !viewport.current?.isConnected ||
        viewport.current.closest('[hidden],[aria-hidden="true"]')
      )
        return false;
      const { start, end } = target.range;
      const hit = sourceSegment(
        target.text,
        start,
        end.line === start.line ? end.character - start.character : 1,
      );
      if (!hit || hit.byte >= info.bytes) return false;
      // Plain source needs no syntax context scan through preceding blocks.
      setFormatted(false);
      locate(hit);
      return true;
    });
  }, [grant, openFull, dirty, editing, encoding, path, info.bytes, documents]);
  useLayoutEffect(() => {
    if (!grant || encoding === "utf-8" || dirty || editing || remote) return;
    return receiveEncoded(grant, (target) => {
      if (!grant.current() || !documents.isActive() || !viewport.current?.isConnected ||
          viewport.current.closest('[hidden],[aria-hidden="true"]') ||
          pathKey(target.path) !== pathKey(path) || target.version !== info.version ||
          target.encoding !== encoding) return false;
      setFormatted(false);
      setEncoded(target);
      return true;
    });
  }, [grant, encoding, dirty, editing, remote, documents, path, info.version]);
  const generation = useRef(0);
  const anchor = useRef<{ index: number; top: number } | null>(null);
  const total = Math.ceil(info.bytes / blockSize);
  const panel = usePanelLocation();
  const slot = "segment/" + path;
  const [saved] = useState(() => {
    const [index, offset] = (panel?.read(slot) ?? "").split("/").map(Number);
    if (index !== undefined && Number.isInteger(index) && index >= 0 && index < total &&
        offset !== undefined && Number.isFinite(offset) && offset >= 0)
      return { index, offset };
  });
  const resume = useRef(saved);
  const [position, setPosition] = useState(saved?.index ?? 0);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!panel || !el || editing) return;
    const save = () => {
      const first = el.firstElementChild;
      if (!first) return;
      const top = el.getBoundingClientRect().top;
      const part = Array.from(el.children).find(child =>
        child.getBoundingClientRect().bottom > top + 1) ?? first;
      // 滚动缓冲区最多有三段，不能直接复用整个缓冲区的滚动距离。
      const offset = el.scrollTop + first.getBoundingClientRect().top -
        part.getBoundingClientRect().top;
      panel.save(slot, part.getAttribute("data-part") + "/" + Math.max(0, offset));
    };
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [panel, slot, editing]);

  const load = useCallback(
    async function request(
      index: number,
      how: "jump" | "before" | "after" = "jump",
    ) {
      if (
        index < 0 ||
        index >= total ||
        info.binary ||
        (how !== "jump" && pending.current)
      )
        return;
      if (pending.current) {
        jump.current = index;
        return;
      }
      const id = ++generation.current;
      pending.current = true;
      try {
        const gb =
          encoding === "gb18030"
            ? await scan(index, () => id !== generation.current)
            : undefined;
        if (id !== generation.current) return;
        const chunk = await send(path, {
          op: "read",
          offset: index * blockSize,
        });
        if (id !== generation.current || !chunk) return;
        if (chunk.version !== info.version)
          throw Error("文件已更改，请重新加载");
        const page: ViewPage = decodePage(chunk, index, encoding, gb?.end);
        if (encoded && encoding === encoded.encoding && !chunk.dirty && grant?.current()) {
          if (how === "jump" && index === encoded.index && page.end <= encoded.start && index + 1 < total) {
            jump.current = index + 1;
            return;
          }
          page.highlight = encodedMark(encoded, page, chunk);
        }
        setDirty(chunk.dirty);
        const el = viewport.current;
        const first =
          el &&
          Array.from(el.children).find(
            (n) =>
              n.getBoundingClientRect().bottom > el.getBoundingClientRect().top,
          );
        anchor.current =
          how !== "jump" && first
            ? {
                index: Number(first.getAttribute("data-part")),
                top: first.getBoundingClientRect().top,
              }
            : null;
        setPages((prev) =>
          how === "jump"
            ? [page]
            : how === "after"
              ? [...prev, page].slice(-3)
              : [page, ...prev].slice(0, 3),
        );
        if (how === "jump") setPosition(index);
        setFailure("");
      } catch (e) {
        if (id === generation.current)
          setFailure(
            e instanceof TypeError
              ? "无法按当前编码读取，请切换编码"
              : describeUnknownError(e),
          );
      } finally {
        if (id === generation.current) {
          pending.current = false;
          const next = jump.current;
          jump.current = null;
          if (next !== null && next !== index) void request(next);
        }
      }
    },
    [info, encoding, path, send, total, scan, encoded, grant],
  );
  useEffect(() => {
    const invalidate = () => {
      generation.current++;
    };
    checkpoints.current.clear();
    jump.current = null;
    const frame = requestAnimationFrame(() => {
      setContext(null);
      void load(encoded?.index ?? location?.index ?? resume.current?.index ?? 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      invalidate();
      pending.current = false;
    };
  }, [load,location,encoded]);
  useEffect(() => {
    const index = pages[0]?.index;
    if (
      index === undefined ||
      editing ||
      !formatted ||
      !(/^(md|markdown)$/.test(language) || hljs.getLanguage(language))
    )
      return;
    let stopped = false;
    void scan(index, () => stopped)
      .then((state) => {
        if (!state || stopped) return;
        setContext({ index, state });
        for (const page of pages) {
          state = advance(state, page, language);
          remember(page.index + 1, state);
        }
      })
      .catch((e) => {
        if (!stopped) setFailure(describeUnknownError(e));
      });
    return () => {
      stopped = true;
    };
  }, [pages, editing, formatted, language, scan, remember]);
  const visibility = useEffectEvent((visible: boolean) => {
    if (visible) {
      if (!pages.length && !pending.current && !failure) void load(position);
      return;
    }
    generation.current++;
    pending.current = false;
    jump.current = null;
    checkpoints.current.clear();
    setContext(null);
    setPages([]);
  });
  useEffect(() => {
    const target = viewport.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    let hidden = false;
    const observer = new IntersectionObserver((entries) => {
      const seen = entries.at(-1)?.isIntersecting;
      if (seen === hidden) {
        hidden = !seen;
        visibility(seen);
      }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [editing]);
  const selectedTarget = useRef<EncodedTarget | undefined>(undefined);
  const scroll = useCallback(() => {
    const el = viewport.current;
    if (
      !el ||
      !el.clientHeight ||
      !pages.length ||
      pending.current ||
      editing ||
      busy ||
      failure
    )
      return;
    const first = pages[0]!,
      last = pages.at(-1)!;
    const visible = Array.from(el.children).find(
      (n) =>
        n.getBoundingClientRect().bottom > el.getBoundingClientRect().top + 1,
    );
    if (visible) setPosition(Number(visible.getAttribute("data-part")));
    if (
      el.scrollTop < 180 &&
      first.index > 0 &&
      (pages.length < 3 || el.scrollTop < 10)
    )
      void load(first.index - 1, "before");
    else if (
      el.scrollHeight - el.scrollTop - el.clientHeight < 240 &&
      last.index + 1 < total
    )
      void load(last.index + 1, "after");
  }, [pages, busy, editing, failure, total, load]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || !pages.length) return;
    const old = anchor.current;
    if (old) {
      const item = el.querySelector('[data-part="' + old.index + '"]');
      if (item) el.scrollTop += item.getBoundingClientRect().top - old.top;
    } else {
      const point = resume.current;
      resume.current = undefined;
      el.scrollTop = point && !encoded && !location && pages[0]?.index === point.index
        ? point.offset : 0;
      const marker=el.querySelector<HTMLElement>("[data-search-hit]");
      if(marker)el.scrollTop=Math.max(0,marker.getBoundingClientRect().top-el.getBoundingClientRect().top-el.clientHeight/3);
    }
    anchor.current = null;
    if (encoded && encoded !== selectedTarget.current && !dirty && !editing && grant?.current() &&
        pages.some(p => p.highlight?.target === encoded && p.start <= encoded.start) &&
        pages.some(p => p.highlight?.target === encoded && p.end >= encoded.end)) {
      const marks = el.querySelectorAll<HTMLElement>("[data-search-hit]");
      const first = marks[0], last = marks[marks.length - 1];
      if (first && last && documents.isActive() && !el.closest('[hidden],[aria-hidden="true"]')) {
        const range = document.createRange();
        range.setStart(first, 0);
        range.setEnd(last, last.childNodes.length);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        selectedTarget.current = encoded;
      }
    }
  }, [pages, encoded, location, dirty, editing, grant, documents]);
  useEffect(() => {
    const frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [scroll]);
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailure("");
    try {
      await fn();
    } catch (e) {
      setFailure(describeUnknownError(e));
    } finally {
      setBusy(false);
    }
  };
  const liveEdit = useRef<Page | null>(null);
  useLayoutEffect(() => {
    const textarea = field.current;
    if (!editing || !textarea) return;
    liveEdit.current = editing;
    return () => {
      if (liveEdit.current !== editing) return;
      const text = editedText(editing.text, textarea.value);
      if (text !== editing.text)
        void send(path, {
          op: "edit",
          start: editing.start,
          end: editing.end,
          text,
        }).catch((e) => console.error("分段草稿保存失败", e));
      else if (!dirty) void send(path, { op: "discard" });
    };
  }, [editing, path, send, dirty]);
  const active = pages.find((p) => p.index === position) ?? pages[0];
  const apply = async () => {
    if (!editing || !field.current) return;
    const text = editedText(editing.text, field.current.value);
    if (text !== editing.text) {
      checkpoints.current.clear();
      setContext(null);
      await send(path, {
        op: "edit",
        start: editing.start,
        end: editing.end,
        text,
      });
      liveEdit.current = null;
      setDirty(true);
    } else if (!dirty) await send(path, { op: "discard" });
    liveEdit.current = null;
    setEditing(null);
    await load(editing.index);
  };
  const save = (copy: boolean) =>
    run(async () => {
      if (
        editing &&
        !dirty &&
        field.current &&
        editedText(editing.text, field.current.value) === editing.text
      ) {
        await apply();
        return;
      }
      await apply();
      if (copy) {
        if (!(await documents.saveWindowCopy?.(path))) return;
      } else await send(path, { op: "save" });
      setDirty(false);
      reload();
    });
  const allowFull = openFull && !remote && !editing && !dirty && encoding === "utf-8";
  if (info.binary)
    return (
      <div className="space-y-3 overflow-auto p-4 text-ui-sm">
        <strong>{language.toUpperCase()} · 二进制文件</strong>
        <p>{info.bytes.toLocaleString()} 字节</p>
        <p className="break-all select-text">{path}</p>
        {!remote &&
          button(
            busy,
            "在文件夹中显示",
            () => void run(() => documents.openInFileManager(path, "reveal")),
          )}
        {button(
          busy,
          "复制路径",
          () => void run(() => navigator.clipboard.writeText(path)),
        )}
        {failure && <p role="alert">{failure}</p>}
      </div>
    );
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (!event.defaultPrevented && saveCurrent(event.nativeEvent)) {
          event.preventDefault();
          event.stopPropagation();
          if (dirty || editing) void save(remote);
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-line p-2 text-ui-xs">
        <Listbox
          label="文件编码"
          disabled={!!editing || dirty || busy}
          options={encodings}
          value={encoding}
          onChange={(v) => {
            setPages([]);
            setEncoded(undefined);
            setEncoding(v as Encoding);
          }}
        />
        {button(
          busy,
          formatted ? "源码" : "排版",
          () => setFormatted(!formatted),
          !!editing,
        )}
        {!editing &&
          encoding === "utf-8" &&
          button(
            busy,
            "编辑本段",
            () =>
              void run(async () => {
                if (!active) return;
                generation.current++;
                pending.current = false;
                await send(path, { op: "begin", version: info.version });
                setEditing(active);
              }),
            !active,
          )}
        {allowFull && !confirmFull && button(busy, "完整编辑…", () => setConfirmFull(true))}
        {editing && button(busy, "应用到草稿", () => void run(apply))}
        {editing &&
          button(
            busy,
            "取消本段",
            () =>
              void run(async () => {
                if (!dirty) await send(path, { op: "discard" });
                liveEdit.current = null;
                setEditing(null);
              }),
          )}
        {dirty &&
          !editing &&
          button(
            busy,
            "撤销",
            () =>
              void run(async () => {
                checkpoints.current.clear();
                setContext(null);
                const r = await send(path, { op: "undo" });
                if (r) await load(Math.floor(r.offset / blockSize));
              }),
          )}
        {(dirty || editing) && (
          <>
            {!remote && button(busy, "保存", () => void save(false))}
            {button(busy, "另存为", () => void save(true))}
          </>
        )}
        {(dirty || failure) &&
          !editing &&
          button(
            busy,
            "放弃并重载",
            () =>
              void run(async () => {
                await send(path, { op: "discard" });
                reload();
              }),
          )}
      </div>
      {allowFull && openFull && confirmFull && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-2 text-ui-sm">
          <span>完整编辑会载入全部 {(info.bytes / 1024 / 1024).toFixed(1)} MiB 源码。编辑和撤销可能占用大量内存或导致卡顿。</span>
          {button(busy, "继续分段浏览", () => setConfirmFull(false))}
          {button(busy, "载入完整源码", openFull)}
        </div>
      )}
      {failure && (
        <p role="alert" className="p-2 text-ui-sm text-danger-ink">
          {failure}
        </p>
      )}
      {editing ? (
        <textarea
          aria-label="当前分段源码"
          ref={field}
          disabled={busy}
          maxLength={32768}
          defaultValue={editing.text}
          className={`${settingsTextareaClass} flex-1 resize-none font-mono`}
        />
      ) : (
        <div
          ref={viewport}
          onScroll={scroll}
          className="min-h-0 flex-1 overflow-auto p-3 text-ui-sm leading-6 select-text"
          aria-label="分段预览"
        >
          {pages.map((p, i) => {
            if (!formatted && !dirty && encoded && p.highlight?.target === encoded && grant?.current()) {
              const { start, end } = p.highlight;
              return (
                <div key={p.index} data-part={p.index}>
                  <pre className="m-0 whitespace-pre-wrap break-all">
                    {p.text.slice(0, start)}
                    <mark data-search-hit>{p.text.slice(start, end)}</mark>
                    {p.text.slice(end)}
                  </pre>
                </div>
              );
            }
            const ctx = pages
              .slice(0, i)
              .reduce(
                (state, page) => advance(state, page, language),
                context?.index === pages[0]?.index
                  ? (context?.state ?? initial)
                  : initial,
              );
            const prefix = /^(md|markdown)$/.test(language)
              ? markdownPrefix(ctx, p.text)
              : ctx.comment
                ? "/*\n"
                : "";
            if (
              !formatted &&
              location?.index === p.index &&
              p.start <= location.byte &&
              location.byte < p.end
            ) {
              const bytes = new TextEncoder().encode(p.text);
              const start = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
                bytes.subarray(0, location.byte - p.start),
              ).length;
              const end = Math.min(p.text.length, start + location.prefix.length);
              if (location.prefix.startsWith(p.text.slice(start, end)))
                return (
                  <div key={p.index} data-part={p.index}>
                    <pre className="m-0 whitespace-pre-wrap break-all">
                      {p.text.slice(0, start)}
                      <mark data-search-hit>{p.text.slice(start, end)}</mark>
                      {p.text.slice(end)}
                    </pre>
                  </div>
                );
            }
            return (
              <div key={p.index} data-part={p.index}>
                <Block
                  page={p}
                  language={language}
                  formatted={formatted}
                  prefix={prefix}
                />
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line p-2 text-ui-xs">
        <span>
          {busy
            ? "处理中…"
            : dirty || editing
              ? "未保存"
              : encoding !== "utf-8"
                ? "只读"
                : ""}{" "}
          {info.bytes.toLocaleString()} 字节
        </span>
        {total > 1 && (
          <>
            {button(
              busy,
              "上一段",
              () => void load(position - 1),
              !!editing || position === 0,
            )}
            <input
              aria-label="跳转分段"
              type="range"
              className={`${fieldSurfaceClass} flex-1`}
              disabled={busy || !!editing}
              min={0}
              max={total - 1}
              value={position}
              onChange={(e) => void load(Number(e.target.value))}
            />
            <span>
              {position + 1}/{total}
            </span>
            {button(
              busy,
              "下一段",
              () => void load(position + 1),
              !!editing || position >= total - 1,
            )}
          </>
        )}
      </div>
    </div>
  );
}
