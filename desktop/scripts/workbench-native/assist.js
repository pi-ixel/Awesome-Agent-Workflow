let observe;
for(const event of ["keydown","mousemove"]) window.addEventListener(event,e=>observe?.(e),true);
/* global document */
export async function checkAssistance({ all, click, file, input, lines, press, shot, stage, wait }) {
  const line = (text) => lines().find(el => el.textContent.trim() === text);
  const options = () => all('.aaw-assistance [aria-label="代码补全"] [role="option"]');
  const complete = () => press("/", "Slash", 191, 1);
  const undo = () => press("z", "KeyZ", 90, 2);
  const endBefore = async (text, suffix) => {
    await click(() => line(text), "edit " + text, 18);
    await press("End", "End", 35);
    for (let i = 0; i < suffix.length; i++) await press("ArrowLeft", "ArrowLeft", 37);
  };
  await file("Member.java");

  const values = {completion:[],signature:[],hover:[]};
  const visible = el => {
    if(!el || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
    const r=el.getBoundingClientRect();
    return r.width>0 && r.height>0 && r.bottom>0 && r.right>0 && r.left<innerWidth && r.top<innerHeight;
  };
  async function timed(kind,key,action,find) {
    if(visible(find())) throw Error("stale popup "+kind);
    const event=key?"keydown":"mousemove";
    let start=null;
    const capture=e=>{
      if(start===null && e.isTrusted && (!key||e.code===key)) start=e.timeStamp;
    };
    observe=e=>{ if(e.type===event)capture(e); };
    try {
      const begin=performance.now();
      const posted=action();
      const frame=()=>new Promise(r=>requestAnimationFrame(r));
      while(performance.now()-begin<5000) {
        await frame();
        if(start===null||!visible(find())) continue;
        await frame();
        if(!visible(find())) continue;
        const raw=performance.now()-start;
        if(kind==="hover"&&raw<500)throw Error("hover did not dwell");
        const duration=+(raw-(kind==="hover"?500:0)).toFixed(2);
        values[kind].push(duration);
        await posted;
        await stage("ux-"+kind+" n="+values[kind].length+" raw="+raw.toFixed(2)+" elapsed="+duration);
        return;
      }
      throw Error("timed "+kind+" trusted="+(start!==null));
    } finally {observe=null;}
  }
  for(let trial=0;trial<=20;trial++){
  await endBefore("api.ru(id);", "(id);");
  await timed("completion","Slash",complete,()=>options().find(el=>el.textContent.includes("run(Boolean)")));
  await wait(() => options().some(el => el.textContent.includes("run(Boolean)")), "run completion");
  if(!trial) await shot(29);
  await timed("signature","Enter",()=>press("Enter", "Enter",13),()=>line("api.run(id);") && all('.aaw-assistance[role="tooltip"] strong').find(el=>el.textContent.includes("Boolean")));
  const call = () => line("api.run(id);");
  await wait(call, "member applied");
  const tip = '.aaw-assistance[role="tooltip"]';
  await wait(() => all(tip + " strong").some(el => el.textContent.includes("Boolean")), "active parameter");
  if(!trial) await shot(30);
  await press("Escape", "Escape", 27);
  const walker = document.createTreeWalker(call(), 4);
  let offset = call().textContent.indexOf("run") + 1;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (offset < node.length) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const rect = range.getBoundingClientRect();
      await timed("hover",null,()=>input("dispatchMouseEvent",{type:"mouseMoved",x:rect.left+rect.width/2,y:rect.top+rect.height/2}),()=>all(tip).find(el=>el.textContent.includes("run(Boolean)") && el.textContent.includes("Api") && !el.querySelector("strong")));
      break;
    }
    offset -= node.length;
  }
  await wait(() => all(tip).some(el => el.textContent.includes("run(Boolean)") && el.textContent.includes("Api") && !el.querySelector("strong")), "method hover");
  if(!trial) await shot(31);
  await undo();
  await wait(() => line("api.ru(id);"), "member undo");

  }
  for (const [kind,data] of Object.entries(values)) {
    if (data.length!==21) throw Error("incomplete series");
    const p95=data.slice(1).sort((a,b)=>a-b)[18];
    await stage("ux-summary "+kind+" first="+data[0]+" hotP95="+p95+" n=20");
  }
  await file("TypeUse.java");
  const before = "class TypeUse { Arr names; }";
  // End follows the visual wrap. Click the rendered edge of Arr instead.
  const typeLine = await wait(() => line(before), "type declaration");
  const textNodes = document.createTreeWalker(typeLine, 4);
  let column = before.indexOf(" names") - 1;
  while (textNodes.nextNode()) {
    const node = textNodes.currentNode;
    if (column < node.length) {
      const glyph = document.createRange();
      glyph.setStart(node, column);
      glyph.setEnd(node, column + 1);
      const rect = glyph.getBoundingClientRect();
      const x = rect.left + rect.width * 0.8;
      const y = rect.top + rect.height / 2;
      if (!typeLine.contains(document.elementFromPoint(x, y))) throw Error("Arr not visible");
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await input("dispatchMouseEvent", {
          type, x, y, button: type === "mouseMoved" ? "none" : "left",
          buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1,
        });
      }
      break;
    }
    column -= node.length;
  }
  await wait(() => {
    const sel = document.getSelection();
    if (!typeLine.contains(sel.focusNode)) return false;
    const range = document.createRange();
    range.selectNodeContents(typeLine);
    range.setEnd(sel.focusNode, sel.focusOffset);
    return range.toString() === "class TypeUse { Arr";
  }, "caret after Arr");
  await complete();
  const item = pkg => options().find(el => el.querySelector("small")?.textContent.includes(pkg + ".ArrayList"));
  await wait(() => item("a") && item("b"), "both imports");
  if (item("c")) throw Error("package-private import");
  await click(() => item("b"), "choose b.ArrayList");
  await wait(() => line("class TypeUse { ArrayList names; }") && line("import b.ArrayList;") && line("import java.util.Map; // keep"), "import transaction");
  if (line("import a.ArrayList;")) throw Error("wrong import");
  await shot(32);
  await undo();
  await wait(() => line(before) && !line("import b.ArrayList;") && line("import java.util.Map; // keep"), "atomic import undo");
  await stage("Java member signature hover import undo passed");
}