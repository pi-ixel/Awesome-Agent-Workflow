let observe;
for(const event of ["keydown","pointerdown"]) window.addEventListener(event,e=>observe?.(e),true);
export async function checkFix({ all, click, file, lines, press, shot, stage, wait }) {
  await file("FixCaller.java");
  const source = () => lines().map(el => el.textContent).join("\n");
  const original = "class FixCaller {\nFixApi api;\nvoid go(Long id){\napi.save(id);\n}\n}";
  const clean = () => !all('[data-hint="修改尚未写入磁盘"]').length;
  const problem = () => all('.cm-content [class*="aaw-problem-"]').find(el => lines()[3]?.contains(el) && el.textContent === "save");
  await wait(() => source() === original && clean(), "FixCaller source");
  await click(() => lines()[0], "activate FixCaller", 18);
  try {
    await wait(problem, "Java diagnostic");
  } catch (error) {
    const marks = all('.cm-content [class*="aaw-problem-"]').map(el => el.textContent);
    await stage("Java diagnostic marks=" + JSON.stringify(marks).slice(0, 80));
    throw error;
  }

  const values = {diagnostic:[],switchFile:[]};
  const visible = el => {
    if(!el || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
    const r=el.getBoundingClientRect();
    return r.width>0 && r.height>0 && r.bottom>0 && r.right>0 && r.left<innerWidth && r.top<innerHeight;
  };
  async function timed(kind,key,action,find) {
    if(visible(find())) throw Error("stale popup "+kind);
    const event=key?"keydown":"pointerdown";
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
  await press("F2", "F2", 113);
  await wait(() => all('.aaw-assistance[role="tooltip"]').some(el => el.textContent.includes("Expected String, received Long")), "F2 message");
  await press("Enter", "Enter", 13, 1);
  const choices = () => all('[aria-label="快速修复"][role="listbox"] [role="option"]');
  await wait(() => choices().length === 1 && choices()[0].textContent.includes("String.valueOf"), "Java fix choice");
  if(!trial) await shot(20);
  await press("Enter", "Enter", 13);
  const fixed = original.replace("save(id)", "save(java.lang.String.valueOf(id))");
  await wait(() => source() === fixed && !clean() && !problem(), "only argument changed");
  if(!trial) await shot(21);
  await timed("diagnostic","KeyZ",()=>press("z","KeyZ",90,2),()=>source()===original && clean() && problem());
  await wait(() => source() === original && clean() && problem(), "one undo restores diagnostic");

  }
  const apiSource="interface FixApi { void save(String value); }";
  await file("FixApi.java");
  await wait(()=>source()===apiSource,"warm peer");
  await file("FixCaller.java");
  await wait(()=>source()===original && problem(),"warm caller");
  for(let trial=0;trial<=20;trial++){
    await timed("switchFile",null,()=>file("FixApi.java"),()=>source()===apiSource && lines()[0]);
    await file("FixCaller.java");
    await wait(()=>source()===original && problem(),"back to correct caller");
  }
  await click(()=>lines()[0],"restore focus",18);
  for (const [kind,data] of Object.entries(values)) {
    if (data.length!==21) throw Error("incomplete series");
    const p95=data.slice(1).sort((a,b)=>a-b)[18];
    await stage("ux-summary "+kind+" first="+data[0]+" hotP95="+p95+" n=20");
  }
  await press("l", "KeyL", 76, 3);
  await wait(() => all('.aaw-assistance[role="tooltip"]').some(el => el.textContent.includes("格式化结果不完整，未修改源码")), "partial format feedback");
  if (source() !== original || !clean()) throw Error("partial format wrote draft");
  await shot(22);
  await stage("Java quick fix undo partial format retained");
}