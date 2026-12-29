import { EditorView } from "@codemirror/view";
import { isEditingShortcut, projectFind, useSearchShortcuts } from "./projectFind.ts";
import { useDocumentControls } from "../editor/workbenchBindings.ts";
import { codeOptions } from "../../../shared/codeOptions.ts";
import { navigationPreference } from "../../../shared/navigationPreference.ts";
import { useFeedback } from "../../../shared/ui/feedback.ts";
import { readQueries, saveQueries } from "../codeNavigation/historyStorage.ts";
import { useDraftContext } from "../codeNavigation/draftContext.ts";
import { useLayoutEffect } from "react";
import {
  accepts,
  distinct,
  recentRows,
  readRow,
  tabs,
  type Tab,
  type Row,
} from "./globalRows.ts";
import { revealLocation } from "./textLocation.ts";
import { SearchContext } from "./SearchContext.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ClockIcon,
  CodeIcon,
  FileIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { pathName, normalizePath } from "../../../shared/panelPaths.ts";
import { TextSearch } from "./TextSearch.tsx";
import { useGrant } from "../codeNavigation/useGrant.ts";
import { watchScope } from "../codeNavigation/watch.ts";
import { directorySearch } from "../ui/file-tree/directorySearch.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import {
  insidePath,
  isRemoteProjectPath,
  projectFolderPath,
  pathKey,
} from "../../../shared/panelPaths.ts";
import type { DocumentsService, DocumentNavigation } from "../service.ts";
import { useFileSearch } from "../ui/file-tree/useFileSearch.ts";
import { webviewStorage } from "../../host/service.ts";

// 只保存开关，不将搜索词、路径或源码写入偏好。
const previewPreference = "aaw-desktop/global-search-preview";
function readPreviewPreference() {
  try {
    return webviewStorage.getItem(previewPreference) === "1";
  } catch {
    return false;
  }
}
type Props = {
  recentFiles?: readonly string[];
  changedFiles?: readonly string[];
  root: string;
  documents: DocumentsService;
  navigation: DocumentNavigation;
  current: () => boolean;
};
type History = { files: Row[]; queries: string[] };
function startSearchTiming() {
  return { start: performance.now(), files: false, symbols: false };
}

function sourceSelection(target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || !target.closest("[data-code-scroll] .cm-content")) return;
  const view = EditorView.findFromDOM(target);
  if (!view?.hasFocus || view.composing) return;
  const { selection, doc } = view.state;
  if (selection.ranges.length !== 1 || selection.main.empty) return;
  return doc.sliceString(selection.main.from, selection.main.to);
}

export function GlobalSearch({ shortcutScope, ...props }: Props & { shortcutScope: () => object | undefined }) {
  const { shortcuts } = useDocumentControls();
  const notify = useFeedback();
  const [open, set] = useState<boolean | { id: string; query?: string }>(false);
  const composing = useRef(false);
  const grant = useGrant(props.documents);
  const local =
    grant && pathKey(grant.root) === pathKey(projectFolderPath(props.root))
      ? grant
      : undefined;
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.target instanceof Element &&
        e.target.closest(
          '.xterm, [data-testid="terminal-panel"], [data-testid="browser-panel"], [data-browser-viewport]',
        )
      )
        return;
      if (
        !composing.current && (shortcuts || projectFind(e)) && shortcutScope() &&
        !document.querySelector('[aria-modal="true"]')
      ) {
        const authorized = local?.current() ? local : undefined;
        if (!authorized && !notify) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (authorized) set({ id: authorized.id, query: sourceSelection(e.target) });
        else notify?.({
          variant: "info",
          message: isRemoteProjectPath(props.root)
            ? "远程项目仅支持文件名搜索。"
            : navigationPreference.read() === "on"
              ? "当前工作区尚未授权，暂时无法搜索项目内容。"
              : "请在设置 → 代码智能中开启功能，再搜索项目内容。",
        });
      }
    }
    // 搜狗拼音在可编辑文本上可能只送达 Ctrl+Shift+F 的 keyup。
    // 正常按下已交给快捷键服务，松开不重复打开或提示。
    let sawDown = false;
    const remember = (e: KeyboardEvent) => {
      if (e.code === "KeyF") sawDown = true;
    };
    const release = (e: KeyboardEvent) => {
      if (e.code !== "KeyF") return;
      const paired = sawDown;
      sawDown = false;
      if (paired || !projectFind(e) || !(e.target instanceof Element)) return;
      const field = e.target.closest(".cm-content,[data-file-find]");
      if (!field || field.closest('[hidden],[inert],[role="menu"],[data-shortcut-capture],[data-voice-shortcut]')) return;
      const dialog = field.closest('[role="dialog"]');
      if (dialog && !dialog.hasAttribute("data-file-find")) return;
      if (shortcuts && !shortcuts.keys("global.projectSearch").includes("Ctrl+Shift+F")) return;
      key(e);
    };
    const unbind = shortcuts?.bind("global.projectSearch", (e) => {
      remember(e);
      if (isEditingShortcut(e)) return false;
      key(e);
      return e.defaultPrevented;
    });
    window.addEventListener("keydown", remember, true);
    window.addEventListener("keyup", release, true);
    if (!shortcuts) window.addEventListener("keydown", key, true);
    return () => {
      unbind?.();
      window.removeEventListener("keydown", remember, true);
      window.removeEventListener("keyup", release, true);
      if (!shortcuts) window.removeEventListener("keydown", key, true);
    };
  }, [local, shortcuts, shortcutScope, notify, props.root]);

  const [memory, storeHistory] = useState<{
    grant: typeof local;
    data: History;
  }>();
  const history =
    memory && memory.grant === local
      ? {...memory.data, queries: open && local?.historyKey ? readQueries(local) : memory.data.queries}
      : { files: [], queries: open ? readQueries(local) : [] };
  const save = (data: History) => {
    if (!props.current() || (local && !local.current())) return;
    storeHistory({ grant: local, data });
    saveQueries(local, data.queries);
  };
  useEffect(() => {
    let last = -Infinity, down = false, owner: object | undefined;
    function key(e: KeyboardEvent) {
      if (
        !codeOptions.read().shift || e.key !== "Shift" || composing.current || e.keyCode === 229 ||
        (e.target instanceof Element && e.target.closest(
          '.xterm, [data-testid="terminal-panel"], [data-testid="browser-panel"], [data-browser-viewport]',
        )) ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.isComposing ||
        e.defaultPrevented
      ) {
        down = false;
        last = -Infinity;
        return;
      }
      const surface = shortcutScope();
      if (surface !== owner) {
        reset();
        owner = surface;
      }
      if (!surface) return;
      if (e.type === "keydown") {
        if (!e.repeat) down = true;
        return;
      }
      if (!down) return;
      down = false;
      if (
        e.timeStamp - last < 360 &&
        !document.querySelector('[aria-modal="true"]')
      ) {
        set(true);
        last = -Infinity;
      } else last = e.timeStamp;
    }
    const reset = () => {
      last = -Infinity;
      down = false;
    };
    const start = () => { composing.current = true; reset(); };
    const end = () => { composing.current = false; reset(); };
    window.addEventListener("compositionstart", start, true);
    window.addEventListener("compositionend", end, true);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", end);
    window.addEventListener("focusin", end, true);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("compositionstart", start, true);
      window.removeEventListener("compositionend", end, true);
      window.removeEventListener("blur", end);
      window.removeEventListener("focusin", end, true);
    };
  }, [shortcutScope]);
  const fallback = useCallback(
    (path: string) => Promise.resolve(directorySearch(props.documents, path)),
    [props.documents],
  );
  const start = isRemoteProjectPath(props.root)
    ? fallback
    : props.documents.openFileSearch;
  if (typeof open === "object")
    return local && open.id === local.id ? (
      <TextSearch
        {...props}
        key={local.id}
        initialQuery={open.query}
        grant={local}
        close={() => set(false)}
      />
    ) : null;
  return open && start ? (
    <Search
      {...props}
      start={start}
      textSearch={() => {
        if (local?.current()) set({ id: local.id });
      }}
      history={history}
      save={save}
      close={() => set(false)}
    />
  ) : null;
}
function Search({
  recentFiles = [],
  changedFiles = [],
  textSearch,
  root,
  documents,
  navigation,
  current,
  start,
  close,
  history,
  save,
}: Props & {
  textSearch: () => void;
  start: NonNullable<DocumentsService["openFileSearch"]>;
  history: History;
  save: (h: History) => void;
  close: () => void;
}) {
  const [tab, select] = useState<Tab>("全部"),
    [input, change] = useState(""),
    [selectedKey, focus] = useState<string>(),
    [isHistory, historyMode] = useState(false),
    [isPreview, togglePreview] = useState(readPreviewPreference),
    [problem, report] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const mode: Tab = input.startsWith(">")
    ? "操作"
    : input.startsWith("@")
      ? "符号"
      : tab;
  const query = input.replace(/^[@>]/, "").trim();
  const confirmation = useRef(0);
  useLayoutEffect(() => {
    field.current?.focus();
  }, []);
  const grant = useGrant(documents);
  const semantic =
    grant &&
    pathKey(grant.root) === pathKey(projectFolderPath(root)) &&
    !isRemoteProjectPath(root)
      ? grant
      : undefined;
  const [typesOnly, showTypes] = useState(false);
  const http = mode === "接口" && !typesOnly && codeOptions.http() && !!semantic?.routeSearch;
  const symbols =
    !!semantic && ["全部", "类", "符号", "接口"].includes(mode) && !!query;
  const files = useFileSearch({
    open: start,
    root,
    query: mode === "文件" || mode === "全部" ? query.toLowerCase() : "",
    refreshVersion: 0,
  });
  const [turning, turn] = useState(false);
  const revision = useRef(0);
  const [result, set] = useState<{
    offset?: number;
    total?: number;
    ticket?: number;
    epoch?: number;
    routeReason?: string | null;
    http: boolean;
    owner?: typeof semantic;
    query: string;
    items: Row[];
    complete: boolean;
  } | null>(null);
  const first = useRef({
    start: 0,
    files: false,
    symbols: false,
  });
  useEffect(() => {
    if (files.entries.some((f) => !f.directory) && !first.current.files) {
      first.current.files = true;
      performance.measure("search.files.first", { start: first.current.start });
    }
  }, [files.entries]);
  useEffect(() => {
    if (!symbols || !semantic) return;
    let active = true;
    let generation = 0;
    let timer: number | undefined;
    const refresh = (failed = false, initial = false) => {
      if (!active) return;
      revision.current++;
      confirmation.current++;
      turn(false);
      const version = ++generation;
      window.clearTimeout(timer);
      if (!initial) {
        semantic.invalidate();
        set({ http, query, items: [], complete: false });
        if (failed) {
          active = false;
          return;
        }
      }
      const current = () =>
        active && version === generation && semantic.current();
      let delivered = false;
      const deliver = (page: { items: Row[]; complete: boolean }) => {
        if (!current()) return false;
        if (
          page.items.some(
            (row) =>
              accepts(mode, row) &&
              insidePath(projectFolderPath(root), row.path),
          ) &&
          !http &&
          !first.current.symbols
        ) {
          first.current.symbols = true;
          performance.clearMeasures("search.symbols.first");
          performance.measure("search.symbols.first", {
            start: first.current.start,
          });
        }
        if (page.items.length || page.complete || !delivered)
          set({ ...page, query, http, owner: semantic });
        delivered ||= !!page.items.length;
        return true;
      };
      timer = window.setTimeout(
        () => {
          void ready
            .then(() =>
              current()
                ? http
                  ? semantic.routeSearch(query)
                  : semantic.symbols(query, (progress) =>
                      // An empty progress batch still has a continuation.
                      // Only the final page can report a partial miss.
                      progress.items.length ? deliver(progress) : current(),
                    )
                : undefined,
            )
            .then(
              (page) => {
                if (page) deliver(page);
              },
              () => {
                if (current() && !delivered)
                  set({ http, query, items: [], complete: false });
              },
            );
        },
        initial ? 24 : 90,
      );
    };
    const ready = watchScope(documents, semantic.root, (failed) =>
      refresh(failed),
    );
    void ready.catch(() => refresh(true));
    refresh(false, true);
    return () => {
      active = false;
      void ready.then(
        (release) => release(),
        () => {},
      );
      window.clearTimeout(timer);
      revision.current++;
      semantic.cancel();
    };
  }, [input, query, symbols, semantic, documents, root, mode, http]);
  const page =
    symbols &&
    result?.query === query &&
    result.http === http &&
    (!result.owner || result.owner === semantic)
      ? result
      : null;
  const offset = page?.offset ?? 0;
  const total = page?.total ?? 0;
  const move = async (to: number) => {
    if (!semantic || !page || turning) return;
    const id = ++revision.current;
    confirmation.current++;
    turn(true);
    try {
      const next = await (http ? semantic.routePage : semantic.symbolsPage)(
        query,
        page,
        to,
      );
      if (id !== revision.current || !semantic.current()) return;
      set({ ...next, query, http, owner: semantic });
      focus(undefined);
      list.current?.scrollTo?.(0, 0);
    } catch {
      if (id === revision.current)
        set({ http, query, items: [], complete: false });
    } finally {
      if (id === revision.current) turn(false);
    }
  };
  const list = useRef<HTMLDivElement>(null);
  const base = projectFolderPath(root);
  const commands: Row[] = [{ path: "", name: "打开文件树", action: "tree" }];
  if (semantic)
    commands.push({ path: "", name: "在文件中查找", action: "text" });
  const rows = distinct(
    mode === "操作"
      ? commands.filter((row) => row.name.includes(query))
      : !query && (mode === "全部" || mode === "文件")
        ? recentRows(
            root,
            [...recentFiles, ...history.files.map((r) => r.path)],
            changedFiles,
          )
        : [
            ...files.entries
              .filter((f) => !f.directory && insidePath(base, f.path))
              .map((f) => ({ path: f.path, name: f.relativePath })),
            ...(page?.items ?? []).filter(
              (r) => insidePath(base, r.path) && accepts(mode, r),
            ),
          ],
  );
  const index = Math.max(
    0,
    rows.findIndex((item) => item.key === selectedKey),
  );
  const selected = rows[index];
  const row = selected?.row;
  const activeKey = selected?.key;
  if (activeKey !== selectedKey && activeKey !== undefined) focus(activeKey);
  useLayoutEffect(() => {
    if (activeKey)
      list.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView?.({ block: "nearest" });
  }, [activeKey, index, selectedKey]);
  const [preview, display] = useState<{
    key: string;
    owner: typeof semantic;
    target: Awaited<ReturnType<typeof readRow>>;
  }>();
  const [refreshPreview, refresh] = useState(0);
  const canPreview = !!semantic && isPreview && mode !== "操作" && !isHistory;
  const previewKey = JSON.stringify([
    activeKey,
    row?.epoch,
    row?.dirty,
    query,
    mode,
    refreshPreview,
  ]);
  useEffect(() => {
    if (
      !semantic ||
      !canPreview ||
      !row ||
      row.action ||
      row.dirty ||
      !activeKey
    ) {
      return;
    }
    let live = true;
    const active = () => live && semantic.current() && current();
    const timer = window.setTimeout(() => {
      void readRow(documents, semantic, row, active)
        .catch(() => null)
        .then((target) => {
          if (active()) display({ key: previewKey, owner: semantic, target });
        });
    }, 80);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [previewKey, semantic, canPreview, documents]);
  // 文件分类不查询符号，预览开启时复用项目监听。
  useEffect(() => {
    if (!semantic || !canPreview) return;
    let live = true;
    const release = watchScope(documents, semantic.root, () => {
      if (!live) return;
      confirmation.current++;
      display(undefined);
      refresh((x) => x + 1);
    });
    void release.catch(() => {
      if (live) {
        display(undefined);
        togglePreview(false);
        report("无法监听文件变更，预览已关闭");
      }
    });
    return () => {
      live = false;
      void release.then(
        (end) => end(),
        () => {},
      );
    };
  }, [semantic, canPreview, documents]);
  const visible =
    preview?.key === previewKey && preview.owner === semantic
      ? preview
      : undefined;
  const reset = (text: string, next = tab) => {
    confirmation.current++;
    report("");
    historyMode(false);
    turn(false);
    focus(undefined);
    select(next);
    change(text);
    if (text !== input || next !== tab) {
      revision.current++;
      set(null);
      display(undefined);
      first.current = startSearchTiming();
    }
  };
  useEffect(
    () => () => {
      confirmation.current++;
    },
    [],
  );
  const { find } = useSearchShortcuts();
  const draft = useDraftContext(root);
  const canAdd =
    !!draft &&
    !!semantic &&
    !isHistory &&
    !!row &&
    !row.action &&
    !row.dirty &&
    !turning;
  const choose = async (item: Row, adding = false) => {
    const append = adding ? draft?.() : undefined;
    if (adding && (!append || !canAdd || item !== row)) return;
    const ticket = ++confirmation.current;
    const valid = () =>
      ticket === confirmation.current &&
      current() &&
      (!semantic || semantic.current());
    if (!valid() || item.dirty) return;
    if (item.action === "tree") {
      close();
      navigation.openFileTree(root);
      return;
    }
    if (item.action === "text") {
      textSearch();
      return;
    }
    if (!insidePath(base, item.path)) return;
    try {
      if ((item.group || (adding && !item.kind)) && semantic) {
        const path = await semantic.location(item.path);
        if (!valid()) return;
        if (!path || pathKey(path) !== pathKey(item.path)) {
          report("文件已移动或不在当前工作区");
          return;
        }
      }
      const target =
        item.kind && item.range && semantic
          ? visible?.target && item === row
            ? visible.target
            : await readRow(documents, semantic, item, valid)
          : null;
      if (!valid()) return;
      if (item.route && !target) {
        report("无法核实接口位置，请重新搜索");
        return;
      }
      if (
        item.kind &&
        (!semantic || !(await semantic.confirm(item.path, item.epoch)))
      ) {
        if (valid()) report("结果已失效，请重新搜索");
        return;
      }
      if (!valid()) return;
      if (append) {
        if (item.kind && !target) {
          report("无法核实代码位置");
          return;
        }
        append(item.path, target ?? undefined);
        return;
      }
      const opened = await navigation.openPath(
        root,
        item.path,
        item.line,
        valid,
        target && semantic
          ? () => {
              if (valid()) revealLocation(semantic, target);
            }
          : undefined,
      );
      if (!valid()) return;
      if (opened === false) {
        report("未能打开该文件");
        return;
      }
      save({
        files: [
          { path: item.path, name: pathName(item.path) },
          ...history.files.filter(
            (r) => pathKey(r.path) !== pathKey(item.path),
          ),
        ].slice(0, 50),
        queries: query
          ? [input, ...history.queries.filter((q) => q !== input)].slice(0, 50)
          : history.queries,
      });
      close();
    } catch {
      if (valid()) report("结果已失效，请重新搜索");
    }
  };
  const enabled = (t: Tab) => !!semantic || !["类", "符号", "接口"].includes(t);
  const pending = files.loading || (symbols && !page);
  const notice =
    problem ||
    files.error ||
    files.notice ||
    (page && !page.complete
      ? http
        ? page.routeReason === "dynamic route or method"
            ? "接口覆盖不完整，包含动态路径或不确定方法"
            : "接口覆盖不完整，可能缺少调用或草稿，请缩小路径范围"
        : "符号覆盖不完整，可能缺少未保存内容"
      : null) ||
    (page && !rows.length && total > 150
      ? "当前页没有此类结果，可切换符号页继续查找"
      : null);
  const [past, pick] = useState(0);
  useLayoutEffect(() => {
    if (isHistory)
      document
        .getElementById("query-" + past)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [isHistory, past]);
  const showHistory = () => {
    confirmation.current++;
    historyMode(true);
    pick(0);
    field.current?.focus();
  };
  const switchTab = (t: Tab) => {
    reset(input.replace(/^[@>]/, ""), t);
    field.current?.focus();
  };
  return (
    <ModalShell
      label="全局搜索"
      size={canPreview ? "globalPreview" : "globalSearch"}
      onDismiss={() => (isHistory ? historyMode(false) : close())}
      onPanelKeyDown={(e) => {
        if (find(e.nativeEvent) && semantic?.current() && current()) {
          e.preventDefault();
          e.stopPropagation();
          textSearch();
          return;
        }
        if (
          e.nativeEvent.isComposing ||
          e.nativeEvent.keyCode === 229 ||
          e.metaKey ||
          e.altKey
        )
          return;
        if (e.ctrlKey && e.key === "Tab") {
          e.preventDefault();
          const all = tabs.filter(enabled);
          const next =
            all[
              (all.indexOf(mode) + (e.shiftKey ? -1 : 1) + all.length) %
                all.length
            ];
          if (next) switchTab(next);
          return;
        }
        if (e.ctrlKey || e.shiftKey) return;
        if (
          e.key === "Enter" &&
          !(e.target instanceof Element && e.target.closest("button"))
        ) {
          e.preventDefault();
          const old = history.queries[past];
          if (isHistory && old) reset(old, "全部");
          else if (row && !isHistory) void choose(row);
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const step = e.key === "ArrowDown" ? 1 : -1;
          if (isHistory) {
            pick(
              Math.max(0, Math.min(history.queries.length - 1, past + step)),
            );
            return;
          }
          if (
            e.key === "ArrowUp" &&
            !input &&
            index === 0 &&
            history.queries.length
          ) {
            showHistory();
            return;
          }
          const next =
            rows[Math.max(0, Math.min(rows.length - 1, index + step))];
          if (next) {
            confirmation.current++;
            report("");
            focus(next.key);
            field.current?.focus();
          }
        }
      }}
    >
      <div role="toolbar" aria-label="搜索分类" className="flex shrink-0 items-center gap-1 px-2 pt-2">
        <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {tabs.map((t) => (
            <ActionButton
              key={t}
              tone="menu"
              disabled={!enabled(t)}
              title={!enabled(t) ? "请先在本地项目启用代码导航" : undefined}
              aria-pressed={mode === t}
              className="shrink-0 aria-pressed:bg-(--color-selected)"
              onClick={() => switchTab(t)}
            >
              {t}
            </ActionButton>
          ))}
        </div>
        {semantic && mode !== "操作" && (
          <IconButton
            aria-label="预览搜索结果"
            aria-pressed={isPreview}
            title="预览搜索结果"
            onClick={() => {
              try {
                webviewStorage.setItem(
                  previewPreference,
                  isPreview ? "0" : "1",
                );
              } catch {
                report("本次预览偏好未能保存");
              }
              codeOptions.set("preview",!isPreview);togglePreview(!isPreview);
              field.current?.focus();
            }}
          >
            {isPreview ? (
              <PanelRightCloseIcon className="ui-icon-16" />
            ) : (
              <PanelRightOpenIcon className="ui-icon-16" />
            )}
          </IconButton>
        )}
        <IconButton aria-label="关闭" onClick={close}>
          <XIcon className="ui-icon-14" />
        </IconButton>
      </div>
      <div className="flex items-center gap-1 border-b border-line p-2">
        <PageFilterSearch
          className="min-w-0 flex-1"
          label="全局搜索"
          inputProps={{
            ref: field,
            "aria-controls": "global-results",
            "aria-activedescendant": isHistory
              ? "query-" + past
              : selected
                ? "global-hit-" + index
                : undefined,
          }}
          placeholder={
            mode === "操作"
              ? "搜索操作"
              : mode === "接口"
                ? http
                  ? "输入方法或路径片段，如 GET /system/user"
                  : "搜索接口类型"
                : semantic
                  ? "搜索文件、类、@符号或 >操作"
                  : "搜索文件或 >操作"
          }
          value={input}
          onChange={(value) => reset(value)}
        />
        <span
          data-hint={base}
          className="min-w-0 max-w-[32%] truncate text-ui-sm text-center text-ink-subtle"
        >
          {pathName(base)} / 当前工作区
        </span>
        {history.queries.length > 0 && (
          <IconButton
            aria-label="最近查询"
            title="最近查询"
            aria-expanded={isHistory}
            onClick={() => (isHistory ? historyMode(false) : showHistory())}
          >
            <ClockIcon className="ui-icon-16" />
          </IconButton>
        )}
      </div>
      {mode === "接口" && (
        <div className="border-b border-line px-3 py-1 text-ui-sm text-ink-subtle">
          {codeOptions.http() && semantic?.routeSearch
            ? [false, true].map((types) => (
                <ActionButton
                  key={String(types)}
                  tone="menu"
                  aria-pressed={types === typesOnly}
                  className="aria-pressed:bg-(--color-selected)"
                  onClick={() => {
                    field.current?.focus();
                    if (types === typesOnly) return;
                    confirmation.current++;
                    report("");
                    historyMode(false);
                    turn(false);
                    focus(undefined);
                    revision.current++;
                    set(null);
                    display(undefined);
                    showTypes(types);
                  }}
                >
                  {types ? "接口类型" : "HTTP 路由"}
                </ActionButton>
              ))
            : "接口类型 · 当前工作区不支持 HTTP 路由"}
        </div>
      )}
      <div
        className={
          canPreview
            ? "grid min-h-0 flex-1 grid-rows-2 sm:grid-cols-2 sm:grid-rows-1"
            : "flex min-h-0 flex-auto"
        }
      >
        <div
          id="global-results"
          role="listbox"
          aria-label="搜索结果"
          ref={list}
          className="selection-popup min-w-0 flex-1 overflow-auto p-2"
        >
          {isHistory
            ? history.queries.map((q, i) => (
                <ActionButton
                  key={q}
                  id={"query-" + i}
                  tone="menu"
                  role="option"
                  aria-selected={past === i}
                  align="start"
                  className="w-full aria-selected:bg-(--color-selected)"
                  onClick={() => {
                    reset(q, "全部");
                    field.current?.focus();
                  }}
                >
                  {q}
                </ActionButton>
              ))
            : rows.map(({ row: r, key }, i) => {
                const { name, detail } = resultLabel(r, base);
                return (
                  <div key={key}>
                    {r.group && r.group !== rows[i - 1]?.row.group && (
                      <h3 className="px-2 py-1 text-ui-sm text-ink-subtle">
                        {r.group}
                      </h3>
                    )}
                    <ActionButton
                      tone="menu"
                      role="option"
                      aria-selected={index === i}
                      align="start"
                      disabled={r.dirty}
                      id={"global-hit-" + i}
                      data-hint={[name, detail].filter(Boolean).join("  ")}
                      leadingIcon={r.kind || r.action
                        ? <CodeIcon className="ui-icon-16 shrink-0 text-ink-subtle" />
                        : <FileIcon className="ui-icon-16 shrink-0 text-ink-subtle" />}
                      trailingIcon={detail && (
                        <span dir="rtl" className="min-w-0 truncate text-ui-sm text-ink-subtle">
                          <bdi>{detail}</bdi>
                        </span>
                      )}
                      className="w-full aria-selected:bg-(--color-selected)"
                      onClick={() => {
                        confirmation.current++;
                        report("");
                        focus(key);
                        field.current?.focus();
                      }}
                      onDoubleClick={() => {
                        void choose(r);
                      }}
                    >
                      {name}
                    </ActionButton>
                  </div>
                );
              })}
          {!isHistory && files.loadMore && (
            <ActionButton tone="menu" onClick={files.loadMore}>
              更多文件
            </ActionButton>
          )}
        </div>
        {canPreview && (
          <div className="flex min-h-0 min-w-0 flex-col border-t border-line sm:border-t-0 sm:border-l">
            {row && (
              <div className="truncate border-b border-line px-3 py-2 text-ui-sm text-ink-subtle">
                {pathName(row.path)}
                {row.line ? " · " + row.line : ""}
              </div>
            )}
            {visible?.target ? (
              <SearchContext target={visible.target} />
            ) : (
              <span className="m-auto text-ui-sm text-ink-subtle">
                {!row
                  ? "选择结果查看预览"
                  : row.dirty || visible
                    ? "此位置无法安全预览"
                    : "正在读取上下文…"}
              </span>
            )}
          </div>
        )}
      </div>
      {!isHistory && page && total > 150 && (
        <div className="flex items-center gap-2 text-ui-sm text-ink-subtle">
          <ActionButton
            tone="menu"
            disabled={turning || offset === 0}
            onClick={() => void move(offset - 150)}
          >
            上一页
          </ActionButton>
          <span>
            {turning
              ? "加载中…"
              : !page.items.length
                ? "本页无符号"
                : `${http ? "接口" : "符号"} ${offset + 1}–${offset + page.items.length} / ${total}`}
          </span>
          <ActionButton
            tone="menu"
            disabled={turning || offset + page.items.length >= total}
            onClick={() => void move(offset + 150)}
          >
            下一页
          </ActionButton>
        </div>
      )}
      <small
        role="status"
        className="empty:hidden border-t border-line px-3 py-2 text-ui-sm text-ink-subtle"
      >
        {canAdd && row && (
          <ActionButton
            tone="menu"
            className="float-right"
            onClick={() => void choose(row, true)}
          >
            ＋ 加入当前会话
          </ActionButton>
        )}
        {isHistory
          ? "最近查询"
          : notice ||
            (pending
              ? "搜索中…"
              : !enabled(mode)
                ? "当前工作区未启用代码导航"
                : rows.length
                  ? null
                  : query
                    ? "未找到匹配项"
                    : mode === "全部" || mode === "文件"
                      ? "暂无最近文件或会话修改"
                      : "输入关键词开始搜索")}
      </small>
    </ModalShell>
  );
}

function resultLabel(row: Row, base: string) {
  const relative = normalizePath(row.path).slice(normalizePath(base).replace(/\/$/, "").length + 1);
  const kind = row.route
    ? (row.route.direction === "definition" ? "Java 定义" : "Web 调用") +
      (row.route.uncertain ? " · 不确定候选" : "")
    : row.kind;
  const name = kind
    ? (row.dirty ? "未保存 · " : "") + row.name + " · " + kind
    : row.action ? row.name : pathName(row.name);
  const detail = kind
    ? relative + (row.line ? ":" + row.line + (row.range ? ":" + (row.range.start.character + 1) : "") : "")
    : relative.slice(0, Math.max(0, relative.lastIndexOf("/")));
  return { name, detail };
}
