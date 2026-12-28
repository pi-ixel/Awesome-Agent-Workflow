import { createContext, useCallback } from "react";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { GlobeIcon } from "../../../shared/ui/icons.tsx";
import { singleTarget } from "./singleTarget.ts";
import { codeOptions } from "../../../shared/codeOptions.ts";
import { useDocumentControls } from "../editor/workbenchBindings.ts";
import { useEffect, useRef, useState,useSyncExternalStore } from "react";
import { LocationButton, NavigationPopup } from "./NavigationPopup.tsx";
import { insidePath, pathKey, pathName } from "../../../shared/panelPaths.ts";
import type { CandidatePage } from "../../host/types.ts";
import type { DocumentsService } from "../service.ts";
import { readSmallText, type Grant } from "../search/textLocation.ts";
import { allowed } from "./navigationHistory.ts";
import { watchScope } from "./watch.ts";
import "./navigation.css";

type MenuAction = { id: string; label: string; onSelect(): void };
export const RouteCommand = createContext<((event: MouseEvent) => MenuAction | undefined) | null>(null);

type Row = CandidatePage["items"][number];
type Open = (
  row: Row,
  start: NonNullable<Row["range"]>,
  valid: () => boolean,
  adding?: boolean,
  partialJump?: boolean,
) => void;
type Markers = {
  path: string;
  grant: Grant;
  source: string;
  lines: Map<number, Row[]>;
  valid: () => boolean;
};
type Popup = {
  markers: Markers;
  rows: Row[];
  x: number;
  y: number;
  context?: boolean;
  page?: CandidatePage;
  message?: string;
};

function candidateReason(source: string, target: string) {
  const reasons: string[] = [];
  const [fromMethod, fromPath = ""] = source.split(" ");
  const [toMethod, toPath = ""] = target.split(" ");
  if (fromMethod === "ANY" || toMethod === "ANY")
    reasons.push("请求方法未限定，无法确认具体方法");
  const left = fromPath.split("/");
  const right = toPath.split("/");
  const variable = (s: string) => /[{:*$]/.test(s);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const a = left[i] ?? "", b = right[i] ?? "";
    if (!variable(a) && !variable(b)) continue;
    const [param, value] = variable(a) ? [a, b] : [b, a];
    reasons.push(value && !variable(value)
      ? `路径中的「${value}」可能匹配「${param}」，实际取值需确认`
      : `路径中的「${param}」是动态部分，无法确定实际取值`);
    break;
  }
  return reasons.join("。") || "从现有代码无法确认请求方法和路径完全匹配";
}

export function useRouteMarkers(
  documents: DocumentsService,
  grant: Grant | undefined,
  path: string,
  source: string | undefined,
  el: HTMLElement | null,
  open: Open,
  canAdd: boolean,
) {
  const [data, setData] = useState<Markers>();
  const { addToChat } = useDocumentControls();
  const [popup, setPopup] = useState<Popup>();
  const settingsRevision=useSyncExternalStore(codeOptions.subscribe,codeOptions.read).revision;
  const [revision, refresh] = useState(0);
  const seq = useRef(0);
  // Only this editor's initial discovery gets priority over its background
  // relationship scan. Never block a user-initiated navigation.
  const pauseInspection = useRef<(() => () => void) | undefined>(undefined);
  const [owner,setOwner] = useState({grant,path,source,el,revision,settingsRevision});
  if (grant!==owner.grant || path!==owner.path || source!==owner.source || el!==owner.el || revision!==owner.revision || settingsRevision!==owner.settingsRevision) {
    setOwner({grant,path,source,el,revision,settingsRevision});
    setData(undefined);
    setPopup(undefined);
  }
  const discovery = useRef<Promise<void> | undefined>(undefined);

  const close = () => {
    seq.current++;
    setPopup(undefined);
  };
  useEffect(() => {
    seq.current++;
    if (!grant?.routeSearch || !source || !el || !insidePath(grant.root, path))
      return;
    // This inexpensive screen never supplies locations. Only validated H1 facts do.
    if (
      /\.java$/i.test(path)
        ? !/@\w*Mapping\b/.test(source)
        : !/\.(?:[jt]sx?|vue)$/i.test(path) ||
          !/(?:url\s*:|fetch\s*\(|request\s*\(|\.(?:get|post|put|patch|delete|head|options)\s*\(|axios\s*\()/i.test(
            source,
          )
    )
      return;
    let live = true;
    const valid = () =>
      live && grant.current() && el.isConnected && documents.isActive();
    const ready = watchScope(documents, grant.root, (failed) => {
      if (!live) return;
      live = false;
      setData(undefined);
      close();
      if (!failed) refresh((n) => n + 1);
    });
    void ready.catch(() => {
      live = false;
    });
    const visible = () => valid() && !el.closest("[hidden],[inert],[aria-hidden=true]");
    let timer: number | undefined;
    let watching = false;
    let loading = false;
    let done = false;
    let retries = 0;
    let finish: (() => void) | undefined;
    discovery.current = new Promise<void>((resolve) => { finish = resolve; });
    function release() {
      finish?.();
      finish = undefined;
      discovery.current = undefined;
    }
    const schedule = (delay = 32) => {
      window.clearTimeout(timer);
      if (watching && !done && !loading && visible())
        timer = window.setTimeout(() => void load(), delay);
    };
    async function load() {
      if (!visible()) {
        release();
        return;
      }
      if (loading || done) return;
      if (grant!.canDiscoverRoutes?.() === false) {
        release();
        schedule(65);
        return;
      }
      if (!finish)
        discovery.current = new Promise<void>((resolve) => { finish = resolve; });
      loading = true;
      try {
        await discover();
        done = visible();
      } catch {
        // A new foreground query may have invalidated this whole page chain.
        // Restart at page one only while the same document is still current.
        done = ++retries > 1;
      } finally {
        loading = false;
        if (live) {
          if (!done && visible()) schedule(90);
          else release();
        }
      }
    }
    async function discover() {
      const lines = new Map<number, Row[]>();
      let page = await grant!.routeSearch("/", path);
      const { epoch, ticket, total } = page;
      if (epoch === undefined || (page.offset ?? 0) !== 0) return;
      while (visible()) {
        if (page.epoch !== epoch || page.ticket !== ticket || page.total !== total)
          throw Error();
        for (const row of page.items) {
          if (
            !row.route ||
            row.dirty ||
            row.epoch !== epoch ||
            !row.range ||
            row.range.start.line + 1 !== row.line ||
            pathKey(row.path) !== pathKey(path)
          )
            continue;
          const group = lines.get(row.line) ?? [];
          group.push(row);
          lines.set(row.line, group);
        }
        const next = (page.offset ?? 0) + page.items.length;
        if (total === undefined || next === total) break;
        if (next > total || !page.items.length || !grant!.routePage) throw Error();
        if (!visible()) return;
        page = await grant!.routePage("/", page, next);
        if (page.offset !== next) throw Error();
      }
      if (
        !lines.size ||
        !visible() ||
        (await readSmallText(documents, path, valid, true)) !== source ||
        !valid() ||
        !(await grant!.confirm(path, epoch)) ||
        !valid()
      )
        return;
      setData({ path, grant: grant!, source: source, valid, lines });
    }
    // Settings and inactive tabs can hide an already mounted editor.
    const visibility = new MutationObserver(() => schedule());
    for (let node: HTMLElement | null = el; node; node = node.parentElement)
      visibility.observe(node, { attributeFilter: ["hidden", "inert", "aria-hidden"] });
    void ready.then(() => {
      if (!live) return;
      watching = true;
      if (!visible()) release();
      schedule();
    }, () => { if (finish) release(); });

    return () => {
      live = false;
      release();
      visibility.disconnect();
      window.clearTimeout(timer);
      void ready.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [documents, grant, path, source, el, revision,settingsRevision]);
  const markers =
    data &&
    data.grant === grant &&
    data.path === path &&
    data.source === source &&
    data.valid()
      ? data
      : null;
  const menu = markers && popup?.markers === markers ? popup : null;
  async function query(at: Popup, offset?: number) {
    const { markers: m, rows } = at;
    const token = ++seq.current;
    const valid = () => m.valid() && seq.current === token;
    const first = rows[0]!;
    if (!valid()) return;
    setPopup({ ...at, context: false, message: "正在查找关联接口…" });
    const resume = pauseInspection.current?.();
    try {
      if (!(await m.grant.confirm(path, first.epoch)) || !valid())
        throw Error();
      const page = offset === undefined
        ? await m.grant.candidates("routes", path, m.source, first.range!.start)
        : await m.grant.routePage("", at.page!, offset);
      if (
        (page.offset ?? 0) !== (offset ?? 0) ||
        (offset !== undefined &&
          (page.ticket !== at.page?.ticket || page.total !== at.page?.total)) ||
        (page.total !== undefined &&
          page.items.length !== Math.min(150, page.total - (page.offset ?? 0))) ||
        !valid() ||
        page.epoch !== first.epoch ||
        !(await m.grant.confirm(path, page.epoch)) ||
        !valid()
      )
        throw Error();
      const items = page.items.filter(
        (r) =>
          r.range &&
          !r.dirty &&
          r.epoch === page.epoch &&
          allowed(m.grant, r.path),
      );
      if (page.items.length && !items.length) throw Error();
      const one = singleTarget("routes", page);
      if (one && items.length === 1 && rows.length === 1 && first.route?.uncertain === false) {
        setPopup(undefined);
        open(one, first.range!, valid, false, !page.complete);
        return;
      }
      setPopup({
          ...at,
          context: false,
          page: {
            ...page,
            items,
            complete: page.complete && items.length === page.items.length,
          },
        });
    } catch {
      if (valid())
        setPopup({
          ...at,
          context: false,
          message: "接口位置已变化，请重新查找",
        });
    } finally {
      resume?.();
    }
  }
  useEffect(() => {
    if (!menu?.message || menu.message.endsWith("…")) return;
    const t = setTimeout(close, 2400);
    return () => clearTimeout(t);
  }, [menu]);
  function go(item: Row, adding = false) {
    if (!menu || !menu.markers.valid()) return;
    open(item, menu.rows[0]!.range!, menu.markers.valid, adding);
    close();
  }
  function popupAt(e: MouseEvent) {
    if (!(e.target instanceof Element)) return;
    const line = Number(e.target.closest<HTMLElement>("[data-file-line]")?.dataset.fileLine);
    const rows = markers?.lines.get(line);
    if (markers && rows && markers.valid()) return { markers, rows, x: e.clientX, y: e.clientY };
  }
  const start = menu?.page?.offset ?? 0;
  const total = menu?.page?.total ?? 0;
  return {
    discovery,
    registerPause: useCallback((value: typeof pauseInspection.current) => { pauseInspection.current = value; }, []),
    hasMarkers: !!markers,
    active: !!menu,
    command(this: void, e: MouseEvent) {
      const at = popupAt(e);
      if (!at) return;
      const first = at.rows[0]!;
      const action = first.route!.direction === "definition" ? "查找前端调用" : "转到后端接口";
      return {
        id: "route",
        label: action + " " + first.name,
        onSelect: () => {
          if (at.markers.valid()) void query(at);
        },
      };
    },
    context(e: React.MouseEvent) {
      const at = popupAt(e.nativeEvent);
      if (!at) return;
      e.preventDefault();
      e.stopPropagation();
      seq.current++;
      setPopup({ ...at, context: true });
    },
    gutter(index: number) {
      const rows = markers?.lines.get(index + 1);
      if (!rows || !markers) return null;
      const label =
        rows[0]!.route!.direction === "definition"
          ? "查找前端调用"
          : "转到后端接口";
      return (
        <IconButton iconSize="compact"
          type="button"
          className="code-route"
          aria-label={label + " " + rows[0]!.name}
          aria-haspopup="dialog"
          aria-expanded={menu?.rows === rows}
          onMouseDown={e => e.preventDefault()}
          data-hint={label + " · " + rows.map((r) => r.name).join(", ")}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            void query({ markers, rows, x: r.right, y: r.bottom });
          }}
        >
          <GlobeIcon className="ui-icon-16" />
        </IconButton>
      );
    },
    layer:
      menu &&
      <NavigationPopup view={el} anchor={menu} close={close} label="HTTP 接口" status={!!menu.message}
        page={menu.page} heading={menu.rows[0]!.route?.direction === "definition" ? "前端调用" : "后端接口"}
        summary={menu.rows.map((r) => r.name).join(" / ")}>
          {menu.context ? (
            <ActionButton tone="ghost" onClick={() => void query(menu)}>
              {menu.rows[0]!.route!.direction === "definition"
                ? "查找前端调用"
                : "转到后端接口"}
               {menu.rows[0]!.name}
            </ActionButton>
          ) : menu.message ? (
            <div>{menu.message}</div>
          ) : (
            <>
              {total > 150 && (
                <div className="flex items-center justify-between">
                  <ActionButton tone="ghost" disabled={start === 0}
                    onClick={() => void query(menu, start - 150)}>上一页</ActionButton>
                  <span>{start + 1}–{Math.min(start + 150, total)} / {total}</span>
                  <ActionButton tone="ghost" disabled={start + 150 >= total}
                    onClick={() => void query(menu, start + 150)}>下一页</ActionButton>
                </div>
              )}
              {menu.page?.items.map((r, i) => (
                <div key={i} className="route-hit">
                  <LocationButton
                    data-hint={r.path}
                    onClick={() => go(r)}
                    onKeyDown={(e) => {
                      if (
                        addToChat(e.nativeEvent) &&
                        canAdd &&
                        insidePath(menu.markers.grant.root, r.path)
                      ) {
                        e.preventDefault();
                        go(r, true);
                      }
                    }}
                  >
                    <span className="route-file">{pathName(r.path)} · {r.line}</span>
                    <code>{r.name.split(" · ")[0]}</code>
                    {!r.name.endsWith(" · 静态") && (
                      <small data-hint={candidateReason(menu.rows[0]!.name, r.name)}>候选</small>
                    )}
                  </LocationButton>
                  {canAdd && insidePath(menu.markers.grant.root, r.path) && (
                    <IconButton iconSize="compact"
                      aria-label={"加入当前会话 " + r.name.replace(/ · 静态$/, "")}
                      onClick={() => go(r, true)}
                    >
                      ＋
                    </IconButton>
                  )}
                </div>
              ))}
            </>
          )}
      </NavigationPopup>,
  };
}
