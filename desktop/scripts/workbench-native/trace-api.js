/* Synthetic hosted VM only. Observe existing promises, never issue a navigation command. */
import { invoke as forward } from "../../node_modules/@tauri-apps/api/core.js";
export * from "../../node_modules/@tauri-apps/api/core.js";
const history = [], events = [], ids = new Map();
let active = false, done = false, seq = 0, capture, observer, sample, previous = "";
const put = (v) => {
  if (done) return;
  const rows = active ? events : history;
  if (!active && rows.length === 96) rows.shift();
  if (rows.length < 240) rows.push(performance.now().toFixed(1) + " " + v);
};
const id = (x) => {
  if (x == null) return "-";
  if (!ids.has(x)) ids.set(x, ids.size + 1);
  return ids.get(x);
};
const n = v => Number.isSafeInteger(v) ? v : "-";
const pos = p => p ? n(p.line) + ":" + n(p.character) : "-";
const tags = names => ["a","b","c"].map(s => names.some(x => x?.includes(s+".ArrayList")) ? s : "-").join("");
const target = p => /(?:^|[\\/])TypeUse\.java$/.test(p) ? "T" : /(?:^|[\\/])Member\.java$/.test(p) ? "M" : "-";
const error = e => {
  const s = String(e);
  return [/会话或文件已变化/,/stale/i,/cancel/i,/取消/,/epoch/i,/超时/,/timeout/i,/授权/,/invalid/i,/busy/i,/未完成/,/拒绝/,/pending/i].map((re,i)=>re.test(s) ? ["changed","stale","cancel","cancel","epoch","timeout","timeout","auth","invalid","busy","incomplete","denied","pending"][i] : "").filter(Boolean).join(",") || "other";
};
const label = (a) => {
  const req = a.request, action = req?.action;
  return "s" + id(a.session) + " f=" + target(a.path || req?.path) + " r=" + id(req?.requestId ?? a.id) +
    (a.epoch == null ? "" : " e="+n(a.epoch)) +
    (req ? " d="+id(req.docId)+" v="+n(req.bufferVersion)+" "+action?.op+" @"+pos(action?.position)+" Arr="+Number(req.text?.includes("class TypeUse { Arr names; }")===true)+" page="+Number(!!req.cursor) : "");
};
const result = (p) => {
  if (p === null || p === undefined) return "void";
  if (typeof p === "boolean") return String(p);
  let v = "e="+n(p.epoch);
  if (p.phase) v+=" phase="+p.phase+" "+n(p.indexed)+"/"+n(p.planned)+" analyzed="+n(p.analyzed);
  if (Array.isArray(p.operations)) v+=" supports="+p.operations.includes("completion");
  if (p.requestId != null) v+=" r="+id(p.requestId)+" d="+id(p.docId)+" v="+n(p.bufferVersion);
  if (Array.isArray(p.items)) {
    const items = p.items.filter(i=>i?.op==="completion");
    v+=" items="+p.items.length+" complete="+p.complete+" next="+Number(p.nextCursor!=null)+" reason="+(p.reason?error(p.reason):"-");
    if (items.length) v+=" choices="+items.length+" "+tags(items.map(i=>i.qualifiedName))+" edits="+items.slice(0,3).map(i=>[n(i.imports?.length),pos(i.replace?.range?.start),pos(i.replace?.range?.end)].join("/")).join(",");
  }
  return v;
};
export function invoke(...args) {
  const input = args[1]?.input;
  if (done || window.I1?.mode !== "editor-on" || args[0] !== "code_navigation" || !input) return forward(...args);
  const op = input.op;
  const key = (++seq) + " " + op;
  const important = /^(index|bind|release|settings|draft|invalidate)/.test(op) || input.request?.action?.op==="completion";
  const track = active || important;
  if (track) put("> "+key+" "+label(input));
  const promise = forward(...args);
  promise.then(
    value => { if (!done && (track || active)) put("< "+key+" "+result(value)); },
    e => { if (!done && (track || active)) put("! "+key+" "+error(e)); }
  );
  return promise;
}
const watched = ["keydown","keyup","beforeinput","input","pointerdown","pointerup","focusin","focusout","selectionchange","scroll"];
export function beginProbe(EditorView) {
  active = true;
  const popup = '.aaw-assistance [aria-label="代码补全"]';
  sample = (reason, force=false) => {
    const selection = document.getSelection();
    const node = selection?.focusNode;
    const reallyHere = (node?.parentElement?.closest(".cm-line")?.textContent?.trim() === "class TypeUse { Arr names; }");
    const el = [...document.querySelectorAll(".cm-content")].find(el=>el.textContent.includes("class TypeUse { Arr names; }"));
    const view = el && EditorView.findFromDOM(el);
    const menu = document.querySelector(popup);
    const options = [...(menu?.querySelectorAll('[role="option"]') ?? [])];
    const ui = " menu="+Number(!!menu)+" options="+options.length+" "+tags(options.map(el=>el.querySelector("small")?.textContent));
    let data = "dom="+Number(reallyHere)+"/"+n(selection?.focusOffset)+"/"+Number(!!selection?.isCollapsed)+" view="+Number(!!view);
    if (view) {
      const {selection:sel,doc} = view.state;
      const {anchor,head}=sel.main, ln=doc.lineAt(head);
      data+=" cm="+anchor+".."+head+"/"+sel.ranges.length+" @"+(ln.number-1)+":"+(head-ln.from)+" focused="+Number(view.hasFocus)+" ime="+Number(view.composing);
    }
    data+=ui;
    if (force || previous!==data) put(reason+" "+data);
    previous=data;
  };
  capture = e => {
    const isKey = e.type==="keydown" || e.type==="keyup";
    const detail = isKey ? " slash="+Number(e.code==="Slash")+" alt="+Number(e.altKey) : "";
    sample(e.type+" trusted="+Number(e.isTrusted)+" cm="+Number(!!e.target?.closest?.(".cm-content"))+detail, e.type!=="scroll");
    if (isKey) queueMicrotask(()=>sample(e.type+" after prevented="+Number(e.defaultPrevented),true));
  };
  watched.forEach(type=>window.addEventListener(type,capture,true));
  observer = new MutationObserver(list=>{
    for (const change of list) for(const field of ["addedNodes","removedNodes"]) for(const node of change[field]){
      if (node.nodeType !== 1 || !node.matches(".aaw-assistance")) continue;
      const opts=[...node.querySelectorAll('[aria-label="代码补全"] [role="option"]')];
      put(field+" popup choices="+opts.length+" "+tags(opts.map(el=>el.querySelector("small")?.textContent)));
    }
    sample("DOM");
  });
  observer.observe(document.body,{childList:true,subtree:true});
  sample("before file",true);
}
export const mark = name => sample(name,true);
export async function finishProbe(stage) {
  sample("end wait",true);
  done = true;
  watched.forEach(type=>window.removeEventListener(type,capture,true));
  observer.disconnect();
  for(const line of [...history,...events]) await stage("D1000 "+line.slice(0,380));
}
