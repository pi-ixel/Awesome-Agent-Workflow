import ignore from "ignore";
import type { EditorView } from "@codemirror/view";
import type {
  EditorContextSource,
  EditorFocus,
} from "../../../contracts/composer/editorContext.ts";
import {
  insidePath,
  isAbsolutePath,
  isRemoteProjectPath,
  normalizePath,
  pathKey,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import type { DocumentFileHost } from "../../host/types.ts";
import type { DocumentEditor } from "../types.ts";

type Rules = NonNullable<DocumentFileHost["editorExclusions"]>;
type Controls = {
  enabled(): boolean;
  active(project: string, tab: string): boolean;
  subscribe(refresh: () => void, closed: (project: string, tab: string) => void): () => void;
};
type Mount = { project: string; tab: string; path: string; view: EditorView };
type Bindings = {
  controls(value: Controls): () => void;
  attach(mount: Mount): () => void;
  quote(view: EditorView): boolean;
  startDrag(view: EditorView): string | undefined;
  endDrag(): void;
};
const ports = new WeakMap<EditorContextSource, Bindings>();
// Keep only the view for user selections. A navigation or document update clears it.
const selectedSources = new WeakMap<HTMLElement, EditorView>();
export function sourceSelection(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return;
  const view = selectedSources.get(target);
  if (!view?.hasFocus || view.composing || !view.scrollDOM.hasAttribute("data-code-scroll")) return;
  const { selection, doc } = view.state;
  if (selection.ranges.length !== 1 || selection.main.empty) return;
  return doc.sliceString(selection.main.from, selection.main.to);
}

const updates = new WeakMap<EditorView, (renew: boolean) => void>();
export function editorFocusChanged(view: EditorView, renew: boolean) {
  if (renew && view.hasFocus && !view.composing && !view.state.selection.main.empty)
    selectedSources.set(view.contentDOM, view);
  else selectedSources.delete(view.contentDOM);
  updates.get(view)?.(renew);
}
export function contextBindings(source?: EditorContextSource) {
  return source && ports.get(source);
}

function relative(project: string, path: string) {
  if (path.split(/[\\/]/).some((part) => part === ".." || part === ".")) return;
  const root = normalizePath(projectFolderPath(project)).replace(/\/$/, "");
  if (
    !isAbsolutePath(projectFolderPath(project)) ||
    isRemoteProjectPath(project) ||
    isRemoteProjectPath(path) ||
    !insidePath(project, path) ||
    !isAbsolutePath(path)
  )
    return;
  // A sensitive directory may itself be the workspace or an ancestor.
  const full = normalizePath(path);
  if (!safe(full.replace(/^(?:[a-z]:\/|\/\/?)/i, ""))) return;
  const name = full.slice(root.length + 1);
  if (!safe(name)) return;
  return name;
}

function safe(name: string) {
  return (
    !!name &&
    !/(?:^|\/)\.config\/gcloud(?:\/|$)/i.test(name) &&
    !/[:\\\p{Cc}]/u.test(name) &&
    name
      .split("/")
      .every(
        (part) =>
          !!part &&
          !/[. ]$/.test(part) &&
          !/^(?:\.git|\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.azure|(?:\.netrc|\.npmrc|\.pypirc|\.git-credentials)(?:[.~-].*)?|\.aiignore|\.gitignore|\.envrc|\.env(?:[.-].*)?|\.vault|\.htpasswd|\.pgpass|\.yarnrc(?:\.yml)?|authorized_keys|known_hosts|\.authinfo|\.terraform|terraform\.tfstate(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:[.~-].*)?)$/i.test(
            part,
          ) &&
          !/(?:^|[_.-])(?:secrets?|credentials?|passwords?|passwd|private[_-]?keys?|api[_-]?keys?|access[_-]?keys?|access[_-]?tokens?|tokens?|oauth|client[_-]?secrets?|keystore|service[_-]?account)(?:$|[_.-])/i.test(
            part,
          ) &&
          !/\.(?:pem|key|p12|pfx|crt|cer|der|jks|keystore|kdbx|asc|gpg|env)(?:$|\.)/i.test(
            part,
          ),
      )
  );
}

// 只限自动关联。检查整份当前缓冲区，避免单选密钥正文时漏掉首尾标记。
function privateKey(text: string) {
  return /-----(?:BEGIN|END) (?:[A-Z0-9-]+ )*PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-\d+:/i.test(
    text,
  );
}

async function authorized(rules: Rules, project: string, name: string) {
  if (!safe(name) || isRemoteProjectPath(project)) return false;
  const path =
    normalizePath(projectFolderPath(project)).replace(/\/$/, "") + "/" + name;
  if (relative(project, path) !== name) return false;
  const entries = await rules(project, path);
  // 不能从路径推断卷的大小写规则。两种匹配都允许时才自动关联。
  for (const ignoreCase of [false, true]) {
    // 两类规则各自处理反选。子目录不能重新包含已被父级排除的整个目录。
    const ignored = new Set<string>();
    for (const { file, directory, content } of entries) {
      if (
        (file !== ".gitignore" && file !== ".aiignore") ||
        typeof content !== "string" ||
        typeof directory !== "string" ||
        (directory && (!safe(directory) || !name.startsWith(directory + "/")))
      )
        return false;
      const target = directory ? name.slice(directory.length + 1) : name;
      const matcher = ignore({ ignoreCase }).add(
        content.replace(/^\uFEFF/, ""),
      );
      const parts = target.split("/");
      for (let i = 1; i < parts.length; i++)
        if (matcher.ignores(parts.slice(0, i).join("/") + "/")) return false;
      const result = matcher.test(target);
      if (result.ignored) ignored.add(file);
      if (result.unignored) ignored.delete(file);
    }
    if (ignored.size) return false;
  }
  return true;
}

export function createChatContext(editor: DocumentEditor, rules: Rules) {
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  let controls: Controls | undefined, detach: (() => void) | undefined;
  let active: Mount | undefined;
  let mountedId: string | undefined;
  // 干净文件切出后会释放快照。令牌随项目和标签生存，树内按文件区分，
  // 不持有正文、选区或编辑器实例。只有实际读取引用时才分配。
  const tokens = new Map<string, Map<string, Map<string, object>>>();
  function closeTab(project: string, tab: string) {
    const key = pathKey(project);
    const tabs = tokens.get(key);
    tabs?.delete(tab);
    if (tabs?.size === 0) tokens.delete(key);
  }
  let checkedVersion: number | undefined;
  let sensitive = false;
  let allowed = false,
    visible = false,
    disposed = false,
    generation = 0;
  let focus: EditorFocus | undefined;
  // A restored CM selection, navigation, or a passive mount is not a user quote.
  // The gesture survives moving focus to the composer, not a new mount or edit.
  let intent: { from: number; to: number; version: number } | undefined;
  const enabled = () => !disposed && !!controls?.enabled();
  function current(m: Mount) {
    return (
      active === m &&
      enabled() &&
      controls?.active(m.project, m.tab) &&
      m.view.dom.isConnected &&
      !m.view.dom.closest('[hidden],[aria-hidden="true"],[inert]')
    );
  }
  function update() {
    const old = focus;
    focus = undefined;
    const m = active;
    if (m && allowed && current(m) && !m.view.composing) {
      const path = relative(m.project, m.path);
      const doc = editor.snapshot(m.path);
      const { selection, doc: text } = m.view.state;
      if (
        path &&
        doc &&
        doc.docId === mountedId &&
        !doc.conflict &&
        !doc.recovered &&
        doc.text.length === text.length &&
        selection.ranges.length === 1
      ) {
        if (checkedVersion !== doc.bufferVersion) {
          checkedVersion = doc.bufferVersion;
          sensitive = privateKey(doc.text);
        }
        const { head, from, to } = selection.main;
        const point = (pos: number) => {
          const line = text.lineAt(pos);
          return { line: line.number - 1, column: pos - line.from };
        };
        const selected = intent?.version === doc.bufferVersion &&
          intent.from === from && intent.to === to ? doc.text.slice(from, to) : "";
        if (
          !sensitive &&
          (!selected || selected === text.sliceString(from, to))
        ) {
          focus = {
            path,
            docId: doc.docId,
            version: doc.bufferVersion,
            cursor: point(head),
            ...(selected
              ? {
                  selection: {
                    from: point(from),
                    to: point(to),
                    text: selected,
                  },
                }
              : {}),
          };
        }
      }
    }
    if (old !== focus) notify();
  }
  function refresh(force = false) {
    const mount = active;
    const show = !!mount && !!current(mount);
    if (!force && visible === show) return;
    visible = show;
    intent = undefined;
    const ticket = ++generation;
    allowed = false;
    update();
    if (!mount || !show) return;
    const path = relative(mount.project, mount.path);
    if (path)
      void authorized(rules, mount.project, path).then(
        (ok) => {
          if (ticket === generation && current(mount)) {
            allowed = ok;
            if (!ok || !mount.view.hasFocus) intent = undefined;
            update();
          }
        },
        () => {},
      );
  }
  const receivers = new Set<() => boolean>();
  let drag: { id: string; focus: EditorFocus; accept: () => boolean } | undefined;
  function receiver(view: EditorView) {
    if (!active || active.view !== view || !current(active) || receivers.size !== 1) return;
    // A search or a restored selection has no implicit intent. The user can
    // still explicitly quote that unchanged range from the active editor.
    if (focus && !focus.selection && !view.composing) {
      const { main, ranges } = view.state.selection;
      const doc = editor.snapshot(active.path);
      if (main.empty || ranges.length !== 1 || doc?.docId !== focus.docId ||
        doc.bufferVersion !== focus.version) return;
      intent = { from: main.from, to: main.to, version: doc.bufferVersion };
      update();
    }
    if (!focus?.selection) return;
    return [...receivers][0];
  }
  const source: EditorContextSource = {
    onQuote(accept) {
      receivers.add(accept);
      return () => {
        receivers.delete(accept);
        if (drag?.accept === accept) drag = undefined;
      };
    },
    dropQuote(id, accept) {
      const start = drag;
      drag = undefined;
      return !!start && start.id === id && start.focus === focus &&
        start.accept === accept && receivers.has(accept) && accept();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read(project, agentKey) {
      if (
        !focus ||
        !active ||
        !agentKey ||
        project !== active.project ||
        !current(active) ||
        active.view.composing
      )
        return;
      const doc = editor.snapshot(active.path);
      if (
        doc?.docId === focus.docId &&
        doc.bufferVersion === focus.version &&
        !doc.conflict &&
        !doc.recovered
      )
        return focus;
    },
    selectionToken(project, agentKey) {
      if (!active || !source.read(project, agentKey)) return;
      const key = pathKey(project);
      const tabs = tokens.get(key) ?? new Map<string, Map<string, object>>();
      const files = tabs.get(active.tab) ?? new Map<string, object>();
      const file = pathKey(active.path);
      const token = files.get(file) ?? {};
      files.set(file, token);
      tabs.set(active.tab, files);
      tokens.set(key, tabs);
      return token;
    },
    // 排队、重发时标签可能已关闭。仅以发送目标和冻结的相对路径重新访问授权端口。
    async verify(project, agentKey, frozen) {
      if (!agentKey || !enabled() || privateKey(frozen.selection?.text ?? ""))
        return false;
      try {
        return (await authorized(rules, project, frozen.path)) && enabled();
      } catch {
        return false;
      }
    },
  };
  ports.set(source, {
    quote(view) {
      return receiver(view)?.() ?? false;
    },
    startDrag(view) {
      const accept = receiver(view);
      if (!focus || !accept) return;
      drag = { id: crypto.randomUUID(), accept, focus };
      return drag.id;
    },
    endDrag() { drag = undefined; },
    controls(value) {
      detach?.();
      controls = value;
      detach = value.subscribe(() => refresh(), closeTab);
      refresh(true);
      return () => {
        if (controls === value) {
          detach?.();
          detach = undefined;
          controls = undefined;
          refresh(true);
        }
      };
    },
    attach(m) {
      active = m;
      checkedVersion = undefined;
      mountedId = editor.snapshot(m.path)?.docId;
      const owner = pathKey(m.project);
      const file = pathKey(m.path);
      const change = (renew = false) => {
        if (active !== m) return;
        const { main, ranges } = m.view.state.selection;
        const doc = editor.snapshot(m.path);
        if (renew && !main.empty && ranges.length === 1 && doc &&
          m.view.hasFocus && current(m) && !m.view.composing) {
          intent = { from: main.from, to: main.to, version: doc.bufferVersion };
          tokens.get(owner)?.get(m.tab)?.delete(file);
        } else if (!intent || ranges.length !== 1 || intent.from !== main.from ||
          intent.to !== main.to || intent.version !== doc?.bufferVersion) {
          intent = undefined;
        }
        update();
      };
      updates.set(m.view, change);
      const end = () => queueMicrotask(change);
      m.view.contentDOM.addEventListener("compositionstart", end);
      m.view.contentDOM.addEventListener("compositionend", end);
      refresh(true);
      return () => {
        m.view.contentDOM.removeEventListener("compositionstart", end);
        m.view.contentDOM.removeEventListener("compositionend", end);
        if (updates.get(m.view) === change) updates.delete(m.view);
        if (active === m) {
          active = undefined;
          refresh(true);
        }
      };
    },
  });
  return {
    source,
    release(project: string) {
      tokens.delete(pathKey(project));
      if (active && pathKey(project) === pathKey(active.project)) {
        active = undefined;
        refresh(true);
      }
    },
    dispose() {
      disposed = true;
      detach?.();
      active = undefined;
      refresh(true);
      tokens.clear();
      receivers.clear();
      drag = undefined;
      listeners.clear();
      ports.delete(source);
    },
  };
}
