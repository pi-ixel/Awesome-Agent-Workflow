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
import { describeUnknownError } from "../../../shared/errors.ts";
import { isRemoteProjectPath } from "../../../shared/panelPaths.ts";
import type { DocumentsService } from "../service.ts";
import {
  advance,
  initial,
  markdownPrefix,
  type Context,
  blockSize,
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
  reload,
}: {
  documents: DocumentsService;
  path: string;
  info: WindowInfo;
  pinTab?:()=>void;
  reload: () => void;
}) {
  const remote = isRemoteProjectPath(path);
  const [encoding, setEncoding] = useState(info.encoding);
  const [formatted, setFormatted] = useState(true);
  const [pages, setPages] = useState<Page[]>([]);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(info.dirty);
  const [failure, setFailure] = useState("");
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

  const generation = useRef(0);
  const anchor = useRef<{ index: number; top: number } | null>(null);
  const [position, setPosition] = useState(0);
  const total = Math.ceil(info.bytes / blockSize);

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
        const page = decodePage(chunk, index, encoding, gb?.end);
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
    [info, encoding, path, send, total, scan],
  );
  useEffect(() => {
    const invalidate = () => {
      generation.current++;
    };
    checkpoints.current.clear();
    jump.current = null;
    const frame = requestAnimationFrame(() => {
      setContext(null);
      void load(0);
    });
    return () => {
      cancelAnimationFrame(frame);
      invalidate();
      pending.current = false;
    };
  }, [load]);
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
    } else el.scrollTop = 0;
    anchor.current = null;
  }, [pages]);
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
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "s"
        ) {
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
