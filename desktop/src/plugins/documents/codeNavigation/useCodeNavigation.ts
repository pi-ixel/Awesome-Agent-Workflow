import { useCallback } from "react";
import { isMapperXml } from "../../../shared/codeOptions.ts";
import type { EditorView } from "@codemirror/view";
import { useDocumentControls } from "../editor/workbenchBindings.ts";
import type { useOutline } from "./useOutline.tsx";
import { inspectWindow } from "./useOutlineWindow.ts";
import { turnCandidate, validDefinitionPage } from "./candidateWindow.ts";
import { singleTarget } from "./singleTarget.ts";
import { navigationDigest } from "../../../shared/navigationDigest.ts";
import { useDraftContext } from "./draftContext.ts";
import {
  readSmallSnapshot,
  receiveLocation,
  revealLocation,
  type Grant,
} from "../search/textLocation.ts";
import { useGrant } from "./useGrant.ts";
import type { CandidatePage } from "../../host/types.ts";
import { useLayoutEffect, useRef, useState } from "react";
import type { DocumentsService } from "../service.ts";
import {
  bindJavaDefinition,
  revealJavaTarget,
  type DefinitionTarget,
} from "../ui/javaDefinition.ts";
import { pathKey, projectFolderPath } from "../../../shared/panelPaths.ts";
import {
  allowed,
  trailFor,
  versionOf,
  viewport,
  type Visit,
  type Place,
  type CodeOpener,
} from "./navigationHistory.ts";

// A new tab may have a different wrapping width. Keep the CodeMirror anchor
// only for this live history entry. Persisted history still uses plain offsets.
const snapshots = new WeakMap<object, {
  anchor: ReturnType<EditorView["scrollSnapshot"]>;
  layout?: string;
}>();

// CM 只测量视口附近的折行。同宽重挂也可能改变前文的估计高度。
// 只比较已有布局，不强制测量，不把行对象、文档或 DOM 留在历史中。
function layout(editor: EditorView, top: number) {
  const body = editor.scrollDOM;
  if (!body.clientWidth || !body.clientHeight) return;
  const padding = editor.documentPadding.top;
  const blocks = editor.viewportLineBlocks;
  const last = blocks.at(-1);
  const first = blocks.find((block) => block.bottom + padding > top) ??
    (last?.to === editor.state.doc.length ? last : undefined);
  if (!first || (first.from > 0 && first.top + padding > top)) return;
  const caret = editor.lineBlockAt(editor.state.selection.main.from);
  return [
    body.clientWidth, body.clientHeight, body.scrollWidth, body.scrollHeight,
    editor.contentDOM.clientWidth, editor.contentHeight, editor.lineWrapping,
    editor.defaultLineHeight, editor.defaultCharacterWidth, padding,
    first.from, first.top, first.height, caret.from, caret.top, caret.height,
  ].join("/");
}

function captureViewport(el: HTMLElement, editor?: EditorView | null) {
  const scroll = viewport(el);
  if (editor && el.contains(editor.dom) && editor.scrollDOM.clientHeight > 0)
    snapshots.set(scroll, { anchor: editor.scrollSnapshot(), layout: layout(editor, scroll.top) });
  return scroll;
}

function restoreViewport(el: HTMLElement, scroll: NonNullable<Visit["scroll"]>, editor?: EditorView | null) {
  const snapshot = snapshots.get(scroll);
  if (snapshot && editor && (!snapshot.layout || snapshot.layout !== layout(editor, scroll.top))) {
    // 顶行或选区的纵向位置改变时，原像素与原内容位置不再等价。
    editor.dispatch({ effects: snapshot.anchor });
    return;
  }
  const body = editor?.scrollDOM ?? el.querySelector<HTMLElement>("[data-code-scroll]");
  if (body) {
    body.scrollTop = scroll.top;
    body.scrollLeft = scroll.left;
  }
}

type Request = {
  grant: Grant;
  sourcePath: string;
  valid: () => boolean;
  line: number;
};
export type Peek = {
  line: number;
  target: DefinitionTarget;
  close: () => void;
  open: () => void;
};
export async function confirmPair(grant: Grant, path: string, target: string, epoch?: number) {
  if (path === target) return grant.confirm(path, epoch);
  return (await Promise.all([
    grant.confirm(target, epoch),
    grant.confirm(path, epoch),
  ])).every(Boolean);
}
export function useCodeNavigation(
  documents: DocumentsService,
  root: string,
  path: string,
  source: string | undefined,
  open: (path: string, line?: number) => void,
  unavailable: () => void,
  openCode?: CodeOpener,
  editor?: EditorView | null,
) {
  const { shortcuts } = useDocumentControls();
  const grant = useGrant(documents);
  const [hint, setHint] = useState<{grant: Grant; path: string; message: string; returnable: boolean}>();
  useLayoutEffect(() => {
    if (!hint) return;

    const timer = setTimeout(() => setHint(undefined), 3200);
    return () => clearTimeout(timer);
  }, [hint, path, grant]);
  const [el, view] = useState<HTMLElement | null>(null);

  const draft = useDraftContext(root);
  const trail = grant && trailFor(grant);
  const [list, set] = useState<
    (Request & { op: string; page: CandidatePage; loading?: boolean; previewOnly?: boolean }) | null
  >(null);
  const [peek, inspect] = useState<
    (Request & { target: Visit; candidateEpoch?: number }) | null
  >(null);
  const [, refresh] = useState(0);
  // 箭头按声明位置查询和翻页，后退仍恢复点击前的光标或选区。
  const origin = useRef<(Place & { returnRange?: Place["range"] }) | undefined>(undefined);
  const revision = useRef(0);
  const inspecting = useRef<(() => void) | undefined>(undefined);
  const relations = useRef<ReturnType<typeof useOutline>["relations"]>(undefined);
  const actions = useRef({ open, unavailable, openCode });
  useLayoutEffect(() => {
    actions.current = { open, unavailable, openCode };
  });
  const close = () => {
    if (list?.previewOnly) el?.dispatchEvent(new Event("dismiss-code-peek"));
    inspecting.current?.();
    inspecting.current = undefined;
    revision.current++;
    set(null);
  };
  const dismiss = () => {
    revision.current++;
    inspect(null);
  };
  const current = () =>
    !!grant && grant.current() && documents.isActive() && !!el?.isConnected;
  useLayoutEffect(() => {
    if (!grant || !el || editor === null || (editor && !el.contains(editor.dom)) ||
        source === undefined || !allowed(grant, path)) return;
    return receiveLocation(grant, (target) => {
      if (
        !current() ||
        pathKey(target.path) !== pathKey(path) ||
        target.text !== source ||
        el.closest('[hidden],[aria-hidden="true"]')
      )
        return false;
      // CodeMirror focuses its content after selecting the target.
      if (!editor) el.focus({ preventScroll: true });
      const restored = revealJavaTarget(el, target, !target.scroll, editor);
      if (restored) {
        setHint(target.partialJump ? {grant, path, message:"可能还有其他匹配", returnable:true} : undefined);
        if (target.scroll) restoreViewport(el, target.scroll, editor);
      }
      return restored;
    });
  }, [documents, grant, el, path, source, editor]);

  // 标签切换可能等待未保存确认。直到工作台真正接收目标才移动历史指针。
  function present(target: Visit, valid: () => boolean, commit: () => void) {
    if (!grant || !trail || !valid() || !allowed(grant, target.path)) return;
    const accepted = () => {
      if (!valid()) return;
      commit();
      set(null);
      inspect(null);
      refresh((n) => n + 1);
      revealLocation(grant, target);
    };
    if (pathKey(path) === pathKey(target.path)) {
      if (target.text === source) accepted();
      else actions.current.unavailable();
      return;
    }
    const line = target.range.start.line + 1;
    if (actions.current.openCode) {
      void actions.current
        .openCode(target.path, line, trail.temporary, valid, accepted)
        .then((ok) => {
          if (!ok && valid()) actions.current.unavailable();
        })
        .catch(() => {
          if (valid()) actions.current.unavailable();
        });
    } else {
      actions.current.open(target.path, line);
      accepted();
    }
  }
  async function visit(
    target: Visit,
    check: () => boolean,
    confirmedVersion?: string,
    candidateEpoch?: number,
  ) {
    const from = origin.current;
    if (
      !grant ||
      !trail ||
      !el ||
      !from ||
      !check() ||
      !allowed(grant, target.path)
    )
      return;
    const ticket = ++revision.current;
    const valid = () => ticket === revision.current && check() && current();
    try {
      // 目标在 Provider 返回与工作台打开之间仍可能被外部改写。
      const [before, snapshot, fromProof, toProof] = await Promise.all([
        versionOf(documents, path),
        confirmedVersion
          ? { text: target.text, version: confirmedVersion }
          : readSmallSnapshot(documents, target.path, valid, true),
        grant.historyKey && source !== undefined
          ? navigationDigest(source)
          : undefined,
        grant.historyKey ? navigationDigest(target.text) : undefined,
      ]);
      if (!valid()) return;
      const after = snapshot?.version;
      const authorized = candidateEpoch === undefined ||
        await confirmPair(grant, path, target.path, candidateEpoch);
      if (!valid()) return;
      if (!authorized || !before || !after || snapshot?.text !== target.text) {
        if (candidateEpoch !== undefined) set(null);
        dismiss();
        actions.current.unavailable();
        return;
      }
      present(target, valid, () =>
        trail.visit(
          { path: from.path, range: from.returnRange ?? from.range, scroll: from.scroll,
            version: before, proof: fromProof },
          {
            path: target.path,
            range: target.range,
            version: after,
            proof: toProof,
          },
        ),
      );
    } catch {
      if (valid()) {
        if (candidateEpoch !== undefined) set(null);
        actions.current.unavailable();
      }
    }
  }
  useLayoutEffect(() => {
    if (
      !el ||
      !grant ||
      editor === null || (editor && !el.contains(editor.dom)) ||
      ![grant.root, ...(grant.related ?? [])].some(
        (r) => pathKey(r) === pathKey(projectFolderPath(root)),
      ) ||
      (!/\.(java|rs|ts|tsx|js|jsx|vue)$/i.test(path) && !isMapperXml(grant.root, path)) ||
      source === undefined ||
      !allowed(grant, path)
    )
      return;
    const stop = bindJavaDefinition(el, documents, grant.root, path, source, {
      ...grant,
      editor,
      shortcuts,
      canRefresh: true,
      current,
      begin(range, returnRange) {
        revision.current++;
        setHint(undefined);
        set(null);
        inspect(null);
        origin.current = { path, range, returnRange, scroll: captureViewport(el, editor) };
      },
      show: (op, page, valid, line, previewOnly) => {
        if (!valid()) return;
        if (op === "definition" || op === "typeDefinition") {
          if (!validDefinitionPage(grant, page, 0)) return actions.current.unavailable();
          const only = op === "typeDefinition" && singleTarget(op, page);
          if (only) {
            choose(only, false, {valid, line, sourcePath: path, grant});
            return;
          }
          set({ valid, line, sourcePath: path, grant, op, page, previewOnly });
          return;
        }
        // The legacy implementation IPC omits confidence. Require an independent
        // exact visible relation for the same declaration, epoch and destination.
        const doc = relations.current;
        const point = origin.current?.range.start;
        const row = page.items[0];
        if (op === "implementation" && row?.range && row.exact === undefined &&
            point && doc?.grant === grant && doc.path === path && doc.source === source &&
            doc.valid() && doc.edges && doc.edges.epoch === page.epoch) {
          const edges = doc.edges.items.filter(e => e.down && e.origin &&
            e.origin.start.line === point.line && e.origin.end.line === point.line &&
            e.origin.start.character <= point.character && point.character < e.origin.end.character);
          const edge = edges[0];
          if (edges.length === 1 && edge?.exact && (edge.targetCount ?? 1) === 1 && edge.range &&
              pathKey(edge.path) === pathKey(row.path) &&
              edge.range.start.line === row.range.start.line &&
              edge.range.start.character === row.range.start.character) {
            const live = valid;
            valid = () => live() && doc.valid();
            page = {...page, complete:page.complete && doc.edges.complete,
              items:page.items.map(item => item === row ? {...item,exact:true} : item)};
          }
        }
        const request = {valid, line, sourcePath:path, grant};
        const one = singleTarget(op, page);
        if (one) choose(one, false, request, !page.complete);
        else set({ ...request, op, page });
      },
      inspect: (target, valid, line) => {
        if (valid() && allowed(grant, target.path))
          inspect({ target, valid, line, sourcePath: path, grant });
      },
      dismiss,
      invalidate: () => {
        close();
        dismiss();
        grant.invalidate();
      },
      unavailable: () => actions.current.unavailable(),
      open: (target, valid) => void visit(target, valid),
    });
    return () => {
      revision.current++;
      inspecting.current?.();
      inspecting.current = undefined;
      origin.current = undefined;
      set(null);
      inspect(null);
      stop();
    };
  }, [el, grant, documents, root, path, source, editor, shortcuts]);
  const candidates =
    list && list.grant === grant && list.sourcePath === path && list.valid()
      ? list
      : null;
  function loadRelation(request: Request, page: CandidatePage, offset: number) {
    const row = page.items[0];
    if (!grant || !row?.origin || row.down === undefined || source === undefined ||
        !request.valid() || !current()) return;
    const count = page.total ?? row.targetCount;
    if (!count) return;
    const ticket = ++revision.current;
    const valid = () => revision.current === ticket && request.valid() && current();
    const id = crypto.randomUUID();
    const cancel = () => grant.cancelView(id);
    inspecting.current = cancel;
    set({...request, op:"relations", page, loading:true});
    void inspectWindow(grant,id,path,source,page,offset,{origin:row.origin,down:row.down,count})
      .then(next => {
        if (valid()) set({...request, op:"relations",page:{...next,total:count},loading:false});
      })
      .catch(() => {
        if (!valid()) return;
        close();
        actions.current.unavailable();
      })
      .finally(() => {
        if (inspecting.current === cancel) inspecting.current = undefined;
      });
  }
  function turn(offset: number) {
    const point = origin.current?.range.start;
    if (!candidates || !grant || !point || source === undefined || candidates.loading ||
        !candidates.valid() || !current()) return;
    const { op, page } = candidates;
    if (offset !== page.nextOffset && offset !== page.previousOffset) return;
    if (op === "relations") return loadRelation(candidates,page,offset);
    if (op !== "definition" && op !== "typeDefinition" && op !== "implementation" && op !== "references") return;
    const ticket = ++revision.current;
    const valid = () => revision.current === ticket && candidates.valid() && current();
    set({ ...candidates, loading: true });
    void turnCandidate(grant, op, path, source, point, page, offset)
      .then(next => {
        if (valid()) set({ ...candidates, page: next, loading: false });
      })
      .catch(() => {
        if (!valid()) return;
        close();
        actions.current.unavailable();
      });
  }
  const preview: Peek | undefined =
    peek && peek.grant === grant && peek.sourcePath === path && peek.valid()
      ? {
          target: peek.target,
          line: peek.line,
          close: () => {
            el?.dispatchEvent(new Event("dismiss-code-peek"));
            el?.focus({ preventScroll: true });
          },
          open: () => {
            if (peek.valid() && current())
              void visit(peek.target, peek.valid, undefined, peek.candidateEpoch);
          },
        }
      : undefined;
  function move(delta: 1 | -1) {
    if (!grant || !el || !trail?.can(path, delta) || !current()) return;
    const ticket = ++revision.current;
    const valid = () => ticket === revision.current && current();
    const scroll = captureViewport(el, editor);
    void trail.seek(delta, documents, grant, valid).then((next) => {
      if (!valid()) return;
      if (!next) {
        actions.current.unavailable();
        return;
      }
      present(next.target, valid, () => next.commit(scroll));
    });
  }
  const back = trail?.can(path, -1) ? () => move(-1) : undefined;
  const forward = trail?.can(path, 1) ? () => move(1) : undefined;
  useLayoutEffect(() => {
    if (!el || !grant || (!back && !forward)) return;
    const navigate = (event: KeyboardEvent | MouseEvent, requested?: () => void) => {
      if (
        !current() ||
        event.defaultPrevented ||
        (event instanceof MouseEvent && event.ctrlKey) ||
        event.metaKey ||
        (!requested && event.shiftKey) ||
        !(event.target instanceof Element) ||
        event.target.closest(
          "input,textarea,select,[contenteditable=true]:not(.cm-content),[role=dialog],.xterm,[data-browser-viewport]",
        ) ||
        el.closest('[hidden],[inert],[aria-hidden="true"]')
      )
        return;
      const action = requested ?? (
        event instanceof KeyboardEvent
          ? !event.altKey || event.isComposing || event.repeat
            ? null
            : event.key === "ArrowLeft"
              ? back
              : event.key === "ArrowRight"
                ? forward
                : null
          : event.button === 3
            ? back
            : event.button === 4
              ? forward
              : null);
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        action();
      }
    };
    const bind = (id: string, action?: () => void) => action && shortcuts?.bind(id, (e) => {
      if (!(e.target instanceof Element) || !el.contains(e.target)) return false;
      navigate(e, action);
      return e.defaultPrevented;
    });
    const unbindBack = bind("editor.back", back);
    const unbindForward = bind("editor.forward", forward);
    if (!shortcuts) el.addEventListener("keydown", navigate, true);
    el.addEventListener("mouseup", navigate);
    return () => {
      unbindBack?.();
      unbindForward?.();
      el.removeEventListener("keydown", navigate, true);
      el.removeEventListener("mouseup", navigate);
    };
  });
  function choose(
    row: CandidatePage["items"][number],
    adding = false,
    request: Request | null = candidates,
    partialJump = false,
  ) {
    const append = adding ? draft?.() : undefined;
    if (adding && (!append || row.epoch === undefined)) return;
    if (
      row.dirty ||
      (request === candidates && candidates && (candidates.loading ||
        (candidates.page.epoch !== undefined && row.epoch !== candidates.page.epoch))) ||
      !grant ||
      !allowed(grant, row.path) ||
      !request?.valid() ||
      !row.range
    )
      return;
    const draftDoc = row.draft ? documents.editor.snapshot(row.path) : undefined;
    if (row.draft && (!draftDoc || draftDoc.conflict)) {
      close();
      actions.current.unavailable();
      return;
    }
    const ticket = ++revision.current;
    const valid = () => ticket === revision.current && current() && request.valid();
    const draftValid = () => {
      if (!draftDoc) return true;
      const latest = documents.editor.snapshot(row.path);
      return latest?.docId === draftDoc.docId && latest.bufferVersion === draftDoc.bufferVersion &&
        !latest.conflict && latest.text === draftDoc.text;
    };
    const range = row.range;
    const definition = request === candidates &&
      (candidates?.op === "definition" || candidates?.op === "typeDefinition") ? candidates : undefined;
    if (row.origin && el)
      origin.current = { path, range: row.origin, scroll: captureViewport(el, editor) };
    void (async () => {
      const confirmed = async () =>
        valid() && await confirmPair(grant, path, row.path, row.epoch) && valid();
      if (!(await confirmed())) throw Error("过期");
      const snapshot = await readSmallSnapshot(
        documents,
        row.path,
        valid,
        true,
      );
      // 跳转的第二次双端复核由 visit 在版本、摘要齐备后执行。预览和引用在此交付。
      const confirmHere = append || definition?.previewOnly || row.epoch === undefined;
      if (!snapshot || !valid() || (confirmHere && !(await confirmed())) ||
          !draftValid() || (draftDoc && snapshot.text !== draftDoc.text)) throw Error("过期");
      if (append) {
        append(row.path, { path: row.path, text: snapshot.text, range });
        return;
      }
      const target = {
        path: row.path, text: snapshot.text, range,
        partialJump: definition ? !definition.page.complete : partialJump,
      };
      const stillValid = () => request.valid() && draftValid();
      if (definition?.previewOnly) {
        set(null);
        inspect({ grant, sourcePath: path, target, line: request.line,
          valid: stillValid, candidateEpoch: row.epoch });
        el?.focus({ preventScroll: true });
        return;
      }
      await visit(target, stillValid, snapshot.version, row.epoch);
    })().catch(() => {
      if (valid()) {
        close();
        actions.current.unavailable();
      }
    });
  };
  return {
    bindRelations: useCallback((value: typeof relations.current) => { relations.current = value; }, []),
    hint: hint && hint.grant === grant && hint.path === path && grant?.current() ? hint : undefined,
    element: el,
    view,
    back,
    forward,
    preview,
    candidates,
    turn,
    close,
    previous: trail?.destination(path, -1),
    next: trail?.destination(path, 1),
    openRoute: (
      item: CandidatePage["items"][number],
      start: DefinitionTarget["range"],
      valid: () => boolean,
      adding = false,
      partialJump = false,
    ) => {
      if (!grant || !el || !current() || !valid()) return;
      origin.current = { path, range: start, scroll: captureViewport(el, editor) };
      choose(item, adding, {
        grant,
        sourcePath: path,
        line: start.start.line + 1,
        valid,
      }, partialJump);
    },
    canAdd: !!draft,
    choose,
    relation: (
      page: CandidatePage,
      range: DefinitionTarget["range"],
      valid: () => boolean,
    ) => {
      if (!grant || !el || !current() || !valid() || !page.items.length) return;
      close();
      dismiss();
      origin.current = { path, range, scroll: captureViewport(el, editor) };
      const request = {
        grant,
        sourcePath: path,
        valid,
        line: range.start.line + 1,
      };
      if ((page.items[0]?.targetCount ?? 1) > 1) return loadRelation(request,page,0);
      const first = singleTarget("relations", page);
      if (first) choose(first, false, request, !page.complete);
      else set({ ...request, op: "relations", page });
    },
  };
}
