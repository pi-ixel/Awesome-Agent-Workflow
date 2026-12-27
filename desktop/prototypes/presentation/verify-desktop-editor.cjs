/* global state */
const assert = require("node:assert/strict");
const { spawn, execFile, execFileSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

async function main() {
  const [fixture, executablePath, mode] = process.argv.slice(2);
  assert(fixture, "需要真实 PPTX 样本");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aaw-embedded-pptx-"));
  const resources = {};
  const failures = [];
  async function attempt(action) {
    try {
      await action();
    } catch (error) {
      failures.push(error);
    }
  }
  await attempt(() => runEditor(fixture, executablePath, mode, work, resources));
  // Startup can fail after any acquisition. Never skip a later release or
  // classify a measurement as retryable if cleanup itself failed.
  const { browser, child, host, vite } = resources;
  await attempt(() => browser?.close());
  await attempt(async () => {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  });
  if (host?.listening) {
    await attempt(() => new Promise((resolve, reject) => {
      host.close((error) => error ? reject(error) : resolve());
      host.closeAllConnections();
    }));
  }
  await attempt(() => vite?.close());
  if (["--history-perf", "--divider-perf", "--divider-stability"].includes(mode)) {
    await attempt(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 }));
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "演示文稿检查或清理失败");
}

async function runEditor(fixture, executablePath, mode, work, resources) {
  const readOnly = mode === "--read-only" || mode === "--find-read-only";
  const exe =
    process.env.AAW_SLIDES_EXE ||
    path.join(__dirname, "target/release/aaw-slides.exe");
  const sample = path.join(work, path.basename(fixture));
  fs.copyFileSync(fixture, sample);
  const digest = () =>
    createHash("sha256").update(fs.readFileSync(sample)).digest("hex");
  const initial = digest();
  const historyPerf = mode === "--history-perf" && require("./verify-history-perf.cjs");
  const history = historyPerf && historyPerf.prepareHistory(fixture, sample, work);
  let editorUrl;
  const openTurn = () => {
    const endpoint = new URL(editorUrl);
    const token = randomUUID();
    const file = path.join(work, "turn-" + token + ".json");
    fs.writeFileSync(file, JSON.stringify({ addr: endpoint.host, token }));
    return { file, token, release: () => fs.rmSync(file, { force: true }) };
  };
  // 性能宿主沿用 Desktop 的界面字体和文件入口，文稿服务与编辑器仍只在点击后加载。
  const fileEntry = historyPerf ? `<style>
      body, textarea, button { font: 14px "Segoe UI", "Microsoft YaHei", sans-serif; }
      header { display: flex; gap: 8px; align-items: center; }
      strong { font-weight: 600; }
    </style>
    <header><strong>AAW 项目文件</strong><span>汇报文稿.pptx</span><button id="open">打开演示文稿</button></header>` : "";
  const host = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<textarea id="composer"></textarea>
      ${fileEntry}
      <iframe width="1280" height="800" sandbox="allow-scripts allow-same-origin${readOnly ? "" : " allow-forms allow-modals"}" src="${editorUrl ?? "about:blank"}"></iframe>
      <script>
        const iframe = document.querySelector('iframe');
        window.dirtyStatuses = [];
        window.clipboardFixture = "粘贴回归";
        document.getElementById('open')?.addEventListener('click', () => {
          window.clickedAt = performance.timeOrigin + performance.now();
        }, {once: true});
        addEventListener('message', (event) => {
          const origin = new URL(iframe.src).origin;
          if (event.source !== iframe.contentWindow || event.origin !== origin) return;
          if (event.data?.kind === 'aaw:presentation:dirty') window.dirtyStatuses.push(event.data.dirty);
          if (event.data?.kind === 'aaw:presentation:clipboard') {
            iframe.contentWindow.postMessage({
              kind:'aaw:presentation:clipboard-result', id:event.data.id, ok:true, text:window.clipboardFixture,
            },origin);
            return;
          }
          if (event.data?.kind !== 'aaw:presentation:annotation') return;
          const {id, text} = event.data;
          const ok = !text.endsWith('拒绝测试');
          if (ok) document.querySelector('#composer').value = text;
          iframe.contentWindow.postMessage({kind:'aaw:presentation:annotation-result',id,ok,error:'当前会话不可用'},origin);
        });
      </script>`);
  });
  const stability = mode === "--divider-stability";
  const vite = stability ? await require("./verify-divider-stability.cjs").startHost(work) : null;
  resources.vite = vite;
  resources.host = host;
  if (!vite) {
    host.listen(0, "127.0.0.1");
    await once(host, "listening");
  }
  const origin = vite
    ? `http://localhost:${vite.httpServer.address().port}`
    : `http://127.0.0.1:${host.address().port}`;
  const session = path.join(work, "session.json");
  // 与 Desktop 一致，先加载宿主。点击前不启动文稿服务、不加载编辑器。
  const launchBrowser = () => chromium.launch({
    headless: true,
    ...(stability ? { args: ["--site-per-process", "--host-resolver-rules=MAP localhost 127.0.0.1"] } : {}),
    ...(executablePath ? { executablePath } : {}),
  });
  let browser = historyPerf ? await launchBrowser() : null;
  resources.browser = browser;
  const viewport = { width: 1350, height: 890 };
  const prepared = historyPerf ? await browser.newPage({ viewport }) : null;
  let startedAt;
  if (prepared) {
    await prepared.addInitScript(historyPerf.observeOpening);
    await prepared.goto(origin);
    await prepared.evaluate(() => document.fonts.ready);
    await prepared.locator("#open").click();
    startedAt = await prepared.evaluate(() => window.clickedAt);
  }
  const serviceStartedAt = performance.now();
  const child = spawn(
    exe,
    [
      "serve",
      sample,
      "--session",
      session,
      "--desktop-origin",
      origin,
      ...(mode === "--rulers" ? ["--reference-dir", work] : []),
      ...(readOnly ? ["--read-only"] : []),
    ],
    {
      windowsHide: true,
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, LOCALAPPDATA: work },
    },
  );
  resources.child = child;
  await verifySession();

  async function verifySession() {
    editorUrl = await Promise.race([
      once(child.stdout, "data").then(([buffer]) => buffer.toString().trim()),
      once(child, "exit").then(() => {
        throw Error("草稿服务未启动");
      }),
    ]);
    if (!readOnly) {
      const url = new URL(editorUrl);
      url.searchParams.set("editor", openTurn().token);
      editorUrl = url.href;
    }
    const serviceMs = Math.round(performance.now() - serviceStartedAt);
    browser ??= await launchBrowser();
    resources.browser = browser;
    const page = prepared ?? await browser.newPage({ viewport });
    if (stability) {
      await require("./verify-divider-stability.cjs").verifyStability(page, origin, editorUrl);
      assert.equal(digest(), initial);
      return;
    }
    const requestedMedia = new Set();
    const openingCommands = [];
    if (mode === "--open-perf") {
      page.on("request", (request) => {
        const pathname = new URL(request.url()).pathname;
        if (pathname.startsWith("/media/")) requestedMedia.add(pathname);
        if (pathname === "/cmd" && request.method() === "POST")
          openingCommands.push(request.postDataJSON().op);
      });
    }
    const navigationStartedAt = performance.now();
    if (historyPerf) {
      await page.evaluate((url) => { document.querySelector("iframe").src = url; }, editorUrl);
    } else {
      await page.goto(origin, { waitUntil: "domcontentloaded" });
    }
    const frame = page.frameLocator("iframe");
    if (mode === "--divider-perf") {
      await require("./verify-divider.cjs").verifyDivider(page, frame, editorUrl, path.basename(sample));
      assert.equal(digest(), initial);
      return;
    }
    if (historyPerf) {
      const {firstPaintAt, editorReadyAt} = await historyPerf.openingTimes(frame);
      const firstPaintMs = firstPaintAt - startedAt;
      const editorReadyMs = editorReadyAt - startedAt;
      await historyPerf.verifyHistory(
        frame, history, {serviceMs, firstPaintMs, editorReadyMs},
        () => assert.equal(digest(), initial),
      );
      return;
    }
    const execute = promisify(execFile);
    const runCli = async (turn, ...args) => {
      const { stdout } = await execute(exe, [...args, "--session", turn.file], {
        windowsHide: true, encoding: "utf8",
      });
      return JSON.parse(stdout);
    };
    const cli = async (...args) => {
      const turn = openTurn();
      try { return await runCli(turn, ...args); }
      finally { turn.release(); }
    };
    const post = (token, data, route = "/cmd") => page.request.post(new URL(route, editorUrl).href, {
      headers: { Authorization: "Bearer " + token },
      data,
    });
    const human = async (data) => {
      const response = await post(new URL(editorUrl).hash.slice(1), data);
      assert.ok(response.ok(), await response.text());
      return response.json();
    };
    if (mode === "--selection-tools") {
      await require("./verify-selection-tools.cjs")({frame,page,work,digest,initial,cli});
      console.log(JSON.stringify({work,sample}));
      return;
    }
    if (mode === "--find" || mode === "--find-read-only") {
      await require("./verify-find-editor.cjs")({frame, page, work, digest, initial, readOnly, human, openTurn, runCli});
      console.log(JSON.stringify({work, sample, readOnly}));
      return;
    }
    if (mode === "--object-effects") {
      const timing = await require("./verify-effects.cjs")({frame, page, work, initial, digest, cli});
      console.log(JSON.stringify({work,sample,timing}));
      return;
    }
    if (mode === "--table-inspector") {
      await require("./verify-table-inspector.cjs")({frame,page,work,digest,initial});
      console.log(JSON.stringify({work,sample}));
      return;
    }
    if (mode === "--table-gallery") {
      await require("./verify-table-gallery.cjs")({frame,page,work,digest,initial,fixture,sample});
      console.log(JSON.stringify({work,sample}));
      return;
    }
    if (mode === "--table-panels") {
      await require("./verify-table-panels.cjs")({frame,page,work,sample,digest,initial,cli});
      console.log(JSON.stringify({work,sample}));
      return;
    }
    if (mode === "--table-interaction") {
      page.setDefaultTimeout(7000);
      const cells = frame.locator("#canvas .table-cell");
      await cells.first().waitFor();
      const count = await cells.count();
      const first = cells.nth(count - 6);
      const next = cells.nth(count - 5);
      const last = cells.nth(count - 2);
      await first.click();
      await first.locator("[data-inline-text]").press("Escape");
      const outline = frame.locator("[data-table-frame]");
      assert.equal(await outline.locator("[data-grip]").count(), 8);
      {
        // 延长提交窗口，检查松手后每一帧都保持在拖动落点。
        const edge = await outline.locator('[data-hint="移动表格"]').first().boundingBox();
        const before = await first.boundingBox();
        const delayMove = async route => {
          const op = route.request().postDataJSON();
          if (op?.edit?.kind === "move") await new Promise(resolve => setTimeout(resolve, 180));
          await route.continue();
        };
        await page.route("**/cmd", delayMove);
        await page.mouse.move(edge.x+3,edge.y+20);
        await page.mouse.down();
        await page.mouse.move(edge.x+23,edge.y+32,{steps:5});
        const trace = await first.evaluateHandle(node => {
          const points = [];
          function sample() {
            const rect = node.getBoundingClientRect();
            if (node.isConnected) {
              points.push([rect.x,rect.y]);
              requestAnimationFrame(sample);
            }
          }
          sample();
          return points;
        });
        await page.mouse.up();
        await frame.locator("[data-table-frame][data-whole]").waitFor();
        await page.unroute("**/cmd", delayMove);
        const points = await trace.jsonValue();
        await trace.dispose();
        assert.ok(points.length >= 2);
        for (const [x,y] of points) {
          assert.ok(Math.abs(x-points[0][0])<1 && Math.abs(y-points[0][1])<1, "松手时表格闪回原位");
        }
        const after = await first.boundingBox();
        assert.ok(Math.abs(after.x-before.x-20)<1 && Math.abs(after.y-before.y-12)<1);
        assert.equal(digest(), initial);
      }
      await outline.locator('[data-hint="移动表格"]').first().click({position:{x:3,y:20}});
      await outline.locator("xpath=self::*[@data-whole]").waitFor();
      await page.keyboard.press("Delete");
      await cells.first().waitFor({state:"detached"});
      await page.keyboard.press("Control+z");
      await first.waitFor();
      assert.equal(await cells.count(), count);
      assert.equal(digest(), initial);
      await first.click();
      // 编辑框未输入时，撤销应作用于上一条表格命令。
      await first.locator("[data-inline-text]").press("Escape");
      await page.keyboard.press("Shift+ArrowRight");
      await frame.locator('[data-tools="tableLayoutTools"]').click();
      await frame.locator("#tableLayoutTools").getByText("合并单元格").click();
      await cells.nth(count - 1).waitFor({state:"detached"});
      assert.equal(await cells.count(), count - 1);
      // 拆分尚未返回就按撤销，必须等待拆分完成后再撤销它。
      const splitDelay = async route => {
        if (route.request().postDataJSON()?.edit?.kind === "split")
          await new Promise(resolve => setTimeout(resolve, 180));
        await route.continue();
      };
      await page.route("**/cmd", splitDelay);
      const undone = page.waitForResponse(r => r.url().endsWith("/cmd") &&
        r.request().postDataJSON()?.op === "undo");
      await frame.locator("#tableLayoutTools").getByText("拆分单元格", {exact:true}).click();
      await page.keyboard.press("Control+z");
      assert.ok((await undone).ok());
      await page.unroute("**/cmd", splitDelay);
      await cells.nth(count-1).waitFor({state:"detached"});
      assert.equal(await cells.count(), count - 1);
      await cells.nth(count-6).click();
      const inlineCell = cells.nth(count-6).locator("[data-inline-text]");
      const initialText = await inlineCell.innerText();
      await page.keyboard.type("X");
      await page.keyboard.press("Control+z");
      assert.equal(await inlineCell.innerText(), initialText);
      assert.equal(await cells.count(), count - 1);
      await inlineCell.press("Escape");
      await cells.nth(count-6).click();
      await inlineCell.press("Control+z");
      await cells.nth(count-1).waitFor();
      await page.keyboard.press("Control+y");
      await cells.nth(count-1).waitFor({state:"detached"});
      await page.keyboard.press("Control+z");
      await cells.nth(count-1).waitFor();
      await first.click();
      const highlight = frame.locator("#canvas [data-table-selection]");
      assert.equal(await highlight.isVisible(), false, "文字编辑时隐藏单元格选区");
      const tableFrame = frame.locator("#canvas [data-table-frame]");
      const outlines = await tableFrame.evaluate(node =>
        [...node.querySelectorAll(":scope > div, [data-grip]")].map(part =>
          getComputedStyle(part).borderTopColor));
      assert.deepEqual(outlines, Array(12).fill("rgb(55, 136, 246)"));
      const originalCell = await first.elementHandle();
      await first.locator("[data-inline-text]").press("Tab");
      await next.locator("[data-inline-text]").press("Escape");
      assert.ok(await originalCell.evaluate(n=>n.isConnected), "Tab 换格不得重建画布");
      const selectedCells = frame.locator("#canvas .table-cell.selected");
      const checkHighlight = async () => {
        assert.equal(await highlight.count(), 1);
        const box = await highlight.boundingBox();
        const rect = await selectedCells.evaluateAll(nodes=>{
          const boxes=nodes.map(node=>node.getBoundingClientRect());
          return [Math.min(...boxes.map(b=>b.left)), Math.min(...boxes.map(b=>b.top)),
            Math.max(...boxes.map(b=>b.right)), Math.max(...boxes.map(b=>b.bottom))];
        });
        const canvasBox=await frame.locator("#canvas").boundingBox();
        const local=await frame.locator("#canvas").evaluate(n=>n.getBoundingClientRect().toJSON());
        const x=box.x-canvasBox.x+local.x,y=box.y-canvasBox.y+local.y;
        assert.ok([x,y,x+box.width,y+box.height].every((v,i)=>Math.abs(v-rect[i])<1), "遮罩必须完整覆盖选区");
      };
      await checkHighlight();
      for (const [key, expected] of [
        ["Shift+ArrowRight", 2],
        ["Shift+ArrowDown", 4],
        ["Shift+ArrowUp", 2],
        ["Control+a", count],
      ]) {
        await page.keyboard.press(key);
        assert.equal(await selectedCells.count(), expected, key);
        await checkHighlight();
      }
      assert.ok(await originalCell.evaluate(n=>n.isConnected), "扩大选区不得重建画布");
      await originalCell.dispose();
      await frame.locator('[data-tools="tableDesignTools"]').click();
      await frame.locator("#tableDesignTools").getByRole("button", {name:"表格样式",exact:true}).click();
      const gallery = frame.locator(".table-style-gallery button[data-style-id]");
      assert.equal(await gallery.count(), 74);
      await gallery.nth(45).hover();
      await frame.locator("[data-table-preview]").first().waitFor();
      assert.equal(await frame.locator("[data-table-preview]").count(), count);
      await page.keyboard.press("Escape");
      await frame.locator("[data-table-preview]").first().waitFor({state:"detached"});
      assert.equal(await frame.locator("[data-table-preview]").count(), 0);
      assert.equal(digest(), initial);
      const a = await first.boundingBox(), b = await last.boundingBox();
      const merged = await cells.first().boundingBox();
      const dragRange = async (from, to, expected) => {
        await page.mouse.move(from.x,from.y);
        await page.mouse.down();
        await page.mouse.move(to.x,to.y,{steps:8});
        const preview = await highlight.boundingBox();
        await page.mouse.up();
        assert.equal(await selectedCells.count(), expected);
        assert.equal(await first.evaluate(n=>n.ownerDocument.getSelection().isCollapsed),true);
        assert.deepEqual(await highlight.boundingBox(),preview,"松手前后选区应一致");
        await checkHighlight();
      };
      await dragRange({x:a.x+2,y:a.y+14},{x:a.x+12,y:a.y+14},3);
      await dragRange({x:merged.x+15,y:merged.y+2},{x:merged.x+35,y:merged.y+12},5);
      await dragRange({x:b.x+14,y:b.y+14},{x:merged.x+14,y:merged.y+15},5);
      await frame.locator("#canvas .sheet").first().click({position:{x:10,y:10}});
      assert.equal(await highlight.count(),0);
      assert.equal(await selectedCells.count(),0);
      await page.mouse.move(a.x+12,a.y+14);
      await page.mouse.down();
      await page.mouse.move(b.x+12,b.y+14,{steps:6});
      await page.mouse.up();
      assert.equal(await frame.locator("#canvas .table-cell.selected").count(),4);
      await frame.locator('[data-tools="tableLayoutTools"]').click();
      await frame.locator("#tableLayoutTools").getByText("合并单元格").waitFor();
      const pair = a.width + (await next.boundingBox()).width;
      const resizingCell = await first.elementHandle();
      await page.mouse.move(a.x+a.width-2,a.y+12);
      await page.mouse.down();
      await page.mouse.move(a.x+a.width+18,a.y+12,{steps:4});
      await page.mouse.up();
      await resizingCell.waitForElementState("hidden");
      await resizingCell.dispose();
      await first.evaluate((node,width)=>new Promise((resolve,reject)=>{
        const until=performance.now()+4000;
        const check=()=>{
          const current=document.querySelector('[data-object-id="'+CSS.escape(node.dataset.objectId)+'"]');
          if (current?.getBoundingClientRect().width>width+12) resolve();
          else if(performance.now()>until) reject(Error("列宽未更新"));
          else requestAnimationFrame(check);
        };
        check();
      }),a.width);
      assert.ok(Math.abs((await first.boundingBox()).width+(await next.boundingBox()).width-pair)<1);
      await last.click();
      await last.locator("[data-inline-text]").evaluate(n=>{
        const data=new DataTransfer();
        data.setData("text/html",'<table><tr><td><b>金额</b></td><td>乙</td></tr><tr><td>追加</td><td>确认</td></tr></table>');
        n.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
      });
      await cells.filter({hasText:"确认"}).last().waitFor();
      assert.equal(await cells.count(),count+3);
      assert.equal(digest(),initial);
      await frame.locator("#save").click();
      const waitUntil = async (fn) => {
        for(let i=0;i<100;i++){
          if(await fn()) return;
          await page.waitForTimeout(50);
        }
        assert.fail("未观察到预期表格状态");
      };
      await waitUntil(()=>digest()!==initial);
      const tablePath="/slide[1]/table[1]";
      const before=await cli("get",tablePath);
      await cli("table-edit",tablePath,"--expect-version",String(before.structure_version),
        "--edit",JSON.stringify({kind:"batch",edits:[{kind:"move",dx:12700,dy:12700},
          {kind:"paste",row:4,col:3,values:[["CLI确认"]]}]}));
      await cells.filter({hasText:"CLI确认"}).waitFor();
      const after=await cli("get",tablePath);
      assert.equal(after.rows[3][2].text,"CLI确认");
      assert.ok(after.structure_version>before.structure_version);
      console.log(JSON.stringify({work,sample}));
      return;
    }
    if (mode === "--table-auto" || mode === "--table-unavailable") {
      page.setDefaultTimeout(5000);
      const canvas = frame.locator("#canvas");
      await canvas.locator(".sheet").waitFor();
      const placeholder = canvas.locator(".unavailable-object");
      if (mode === "--table-unavailable") {
        assert.match(await placeholder.innerText(), /表格无法显示/);
        assert.ok((await placeholder.boundingBox()).width > 0);
        await canvas.getByText("同页标题", { exact: true }).click();
        const input = canvas.locator("[data-inline-text]");
        await input.fill("同页更新");
        await input.press("Enter");
        await canvas.getByText("同页更新", { exact: true }).waitFor();
      } else {
        const cell = canvas.getByText("调研", { exact: true });
        await cell.click();
        await page.setViewportSize({ width: 1800, height: 920 });
        await page.locator("iframe").evaluate(i => (i.width = "1700"));
        await frame.locator('[data-tools="tableLayoutTools"]').click();
        const height = frame.getByLabel("行高（厘米）", { exact: true });
        assert.ok(Number(await height.inputValue()) > 0 && Number(await height.inputValue()) < 2.54);
        await height.fill("2.54");
        assert.equal(await height.inputValue(), "2.54");
        await height.press("Tab");
        await page.waitForFunction(() => window.dirtyStatuses.at(-1) === true);
        assert.equal(await height.inputValue(), "2.54");
      }
      assert.equal(digest(), initial);
      await frame.locator("#save").click();
      await page.waitForFunction(() => window.dirtyStatuses.at(-1) === false);
      assert.notEqual(digest(), initial);
      console.log(JSON.stringify({ sample }));
      return;
    }
    if (mode === "--inline-stability") {
      const canvas = frame.locator("#canvas");
      await canvas.locator(".sheet").waitFor();
      const field = canvas.locator("[data-inline-text]");
      const cdp = await page.context().newCDPSession(page);
      for (const word of ["回归文字", "自动换行", "字号"]) {
        const shape = canvas.locator(".shape").filter({ hasText: word });
        const point = await shape.evaluate(async (node, word) => {
          await document.fonts.ready;
          const measure = () => {
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            const range = document.createRange(), boxes = [];
            for (let t; (t = walker.nextNode());) {
              for (let i = 0; i < t.length; i++) {
                range.setStart(t, i);
                range.setEnd(t, i + 1);
                const { x, y, width, height } = range.getBoundingClientRect();
                boxes.push([x, y, width, height]);
              }
            }
            return boxes;
          };
          const frames = window.textFrames = [];
          function sample() {
            frames.push(measure());
            if (window.textFrames === frames) requestAnimationFrame(sample);
          }
          sample();
          const [x, y, w, h] = frames[0][node.textContent.indexOf(word)];
          const box = node.getBoundingClientRect();
          return { x: x + w * 0.75 - box.x, y: y + h / 2 - box.y };
        }, word);
        await shape.click({ position: point });
        await field.waitFor({ timeout: 3000 });
        const controls = canvas.locator(".shape.selected + .transform-controls");
        const bounds = await controls.boundingBox();
        assert.ok(bounds);
        for (let i = 0; i < 4; i++) {
          await field.evaluate(() => new Promise(requestAnimationFrame));
          assert.deepEqual(await controls.boundingBox(), bounds);
        }
        assert.equal(await field.evaluate(el => el.contains(getSelection().focusNode) &&
          getSelection().isCollapsed && getSelection().focusOffset === 1), true, word);
        await field.press("Escape");
        const frames = await shape.evaluate(async () => {
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
          const result = window.textFrames;
          delete window.textFrames;
          return result;
        });
        if (word === "自动换行") assert.ok(new Set(frames[0].map(b => b[1])).size > 1);
        if (word === "字号") assert.ok(new Set(frames[0].map(b => b[3])).size > 1);
        frames.forEach((boxes, index) => assert.deepEqual(boxes, frames[0], word + " 第 " + index + " 帧"));
        await shape.click({ position: point });
        const before = await field.textContent();
        await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
        await cdp.send("Input.insertText", { text: "中" });
        assert.equal(await field.textContent(), before.slice(0, 1) + "中" + before.slice(1));
        assert.deepEqual(await controls.boundingBox(), bounds);
        await field.press("Control+a");
        await field.evaluate(el => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", "测试\n粘贴");
          el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
        });
        assert.equal(await field.textContent(), "测试粘贴");
        await field.press("Escape");
        assert.ok((await shape.textContent()).includes(before));
        console.log(word, frames.length, "帧位置一致，中文输入和取消通过");
      }
      assert.equal(digest(), initial);
      return;
    }
    if (mode === "--interaction-regression") {
      const canvas = frame.locator("#canvas");
      await canvas.locator(".sheet").waitFor();
      const text = canvas.getByText("回归文字", { exact: true });
      await text.click();
      const inline = canvas.locator("[data-inline-text]");
      await inline.waitFor();
      assert.equal(await inline.evaluate((node) => node === document.activeElement), true);
      assert.equal(await inline.evaluate((node) => getComputedStyle(node).outlineStyle), "none");
      const selection = canvas.locator(".shape.selected + .transform-controls");
      const bounds = await selection.boundingBox();
      assert.ok(bounds, "输入时应保留蓝色选框");
      await inline.fill("回归文字已修改");
      assert.deepEqual(await selection.boundingBox(), bounds);
      await inline.press("Escape");
      const inspector = frame.locator("#inspector");
      await frame.locator(".home-ribbon").getByRole("button", { name: "动画", exact: true }).click();
      const animation = inspector.locator("#animationsDialog");
      await animation.waitFor();
      assert.equal(await animation.evaluate((node) => node.matches(":modal")), false);
      assert.equal(await inspector.locator("#inspectorSections").isVisible(), false);
      await inspector.locator("#closeInspector").click();
      await animation.waitFor({ state: "hidden" });
      assert.equal(digest(), initial);
      console.log(JSON.stringify({ verified: ["单击原位输入", "蓝框稳定", "动画右侧抽屉", "原件未改"] }));
      return;
    }
    if (mode === "--edit-ownership") {
      const first = openTurn(), second = openTurn();
      const info = frame.locator("#info");
      const save = frame.locator("#save");
      const undo = frame.locator("#undo");
      const editTitle = (turn, shape, text) => runCli(turn, "set", "--object", shape.id,
        "--expect-version", String(shape.version), "--prop", "text=" + text);
      try {
        await frame.locator("#pages .thumb").nth(1).click();
        const shape = (await runCli(first, "get")).deck.slides[1].shapes.find(({ text }) => text === "本周交付");
        await frame.locator("#canvas .shape").filter({ hasText: "本周交付" }).first().dblclick();
        const inline = frame.locator("[data-inline-text]");
        await inline.fill("未提交的人工输入");
        await assert.rejects(() => editTitle(first, shape, "不能覆盖"), /未保存/);
        assert.equal(await inline.count(), 0);
        assert.equal(await save.isEnabled(), true);
        assert.equal(digest(), initial);
        await frame.locator('[popovertarget="homeMoreMenu"]').click();
        page.once("dialog", dialog => dialog.accept());
        await frame.locator("#discardDraft").click();
        await frame.locator("#canvas").getByText("本周交付", { exact: true }).waitFor();
        assert.equal(digest(), initial);
        await editTitle(second, shape, "Agent 已写回");
        await info.getByText("Agent 编辑中").waitFor();
        await frame.locator("#canvas").getByText("Agent 已写回", { exact: true }).waitFor();
        assert.notEqual(digest(), initial);
        assert.equal(await save.isDisabled(), true);
        assert.equal(await undo.isDisabled(), true);
        assert.equal((await post(new URL(editorUrl).hash.slice(1), Buffer.from([]), "/picture/1/0")).status(), 409);
        assert.equal((await runCli(first, "get", "--object", shape.id)).text, "Agent 已写回");
        const competitor = openTurn();
        try {
          await assert.rejects(() => editTitle(competitor, shape, "冲突"), /Agent 编辑/);
        } finally { competitor.release(); }
        await frame.locator("#pages .thumb").first().click();
        await frame.locator("#pages .thumb").nth(1).click();
        const diskAfterFirst = digest();
        const updated = await runCli(second, "get", "--object", shape.id);
        await editTitle(second, updated, "Agent 第二条");
        assert.notEqual(digest(), diskAfterFirst);
        const persisted = digest();
        second.release();
        await info.getByText("已保存").waitFor({ state: "attached" });
        assert.equal((await post(second.token, { op: "get" })).status(), 403);
        const current = (await human({ op: "get", object: shape.id }));
        await human({ op: "set", changes: [{ object: shape.id, text: "人工草稿", version: current.version }] });
        await frame.locator("#canvas").getByText("人工草稿", { exact: true }).waitFor();
        assert.equal(digest(), persisted);
        assert.equal(await undo.isEnabled(), true);
        await undo.click();
        await frame.locator("#canvas").getByText("Agent 第二条", { exact: true }).waitFor();
        assert.equal(digest(), persisted);
        console.log(JSON.stringify({ work, dirtyHandoffBlocked: true, agentAutosave: true,
          competingAgentRejected: true, uploadsLocked: true, released: true, humanUndo: true }));
        return;
      } finally { first.release(); second.release(); }
    }
    if (mode === "--open-perf") {
      const canvas = frame.locator("#canvas .sheet");
      const cdp = await browser.newBrowserCDPSession();
      async function measureOpen(startedAt) {
        const elapsed = () => Math.round(performance.now() - startedAt);
        const [firstPaintMs, editorReadyMs, firstPageImages] = await Promise.all([
          canvas.evaluate(() => new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          )).then(elapsed),
          frame.locator("#addSlide:not([disabled])").waitFor().then(elapsed),
          (async () => {
            await canvas.waitFor();
            await canvas.locator("img[data-asset]:not([src])").first().waitFor({ state: "detached" });
            const count = await canvas.locator("img[data-asset]").evaluateAll(async (images) => {
              await Promise.all(images.map((image) => image.decode()));
              return images.length;
            });
            return { count, readyMs: elapsed() };
          })(),
        ]);
        const mediaRequestedAtReady = requestedMedia.size;
        const thumbnailsAtReady = await frame.locator("#pages .thumb > .sheet").count();
        const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
        const rendererPids = processInfo.filter(({ type }) => type === "renderer").map(({ id }) => id);
        const pids = [child.pid, ...rendererPids];
        const peaks = JSON.parse(execFileSync("powershell.exe", [
          "-NoProfile", "-NonInteractive", "-Command",
          `ConvertTo-Json -InputObject @(Get-Process -Id ${pids.join(",")} -ErrorAction SilentlyContinue | Select-Object Id,PeakWorkingSet64) -Compress`,
        ], { encoding: "utf8", windowsHide: true }));
        const service = peaks.find(({ Id }) => Id === child.pid);
        assert.ok(service?.PeakWorkingSet64 > 0, "需采集到 Rust 服务的进程内存峰值");
        const rendererPeakBytes = peaks.filter(({ Id }) => rendererPids.includes(Id))
          .map(({ PeakWorkingSet64 }) => PeakWorkingSet64);
        assert.ok(rendererPeakBytes.length, "需采集到浏览器渲染进程的内存峰值");
        return { firstPaintMs, editorReadyMs, firstPageImages, mediaRequestedAtReady, thumbnailsAtReady,
          servicePeakBytes: service.PeakWorkingSet64, rendererPeakBytes };
      }
      const cold = await measureOpen(navigationStartedAt);
      assert.equal(openingCommands[0], "get", "先请求文稿，不能等待字体枚举");
      assert.ok(openingCommands.includes("fontFamilies"), "首屏后仍须提供字体列表");
      requestedMedia.clear();
      const warmStartedAt = performance.now();
      await page.reload({ waitUntil: "domcontentloaded" });
      const warm = await measureOpen(warmStartedAt);
      assert.equal(digest(), initial);
      console.log(JSON.stringify({
        pages: await frame.locator("#pages .thumb").count(),
        bytes: fs.statSync(sample).size,
        serviceMs, cold, warm,
      }));
      return;
    }
    if (mode === "--history") {
      const canvas = frame.locator("#canvas");
      const undo = frame.locator("#undo");
      const redo = frame.locator("#redo");
      const title = text => canvas.getByText(text, { exact: true });
      await frame.locator("#pages .thumb").nth(1).click();
      const object = (await human({ op: "get" })).deck.slides[1].shapes.find(({ text }) => text === "本周交付").id;
      const edit = async text => {
        const shape = await human({ op: "get", object });
        return human({ op: "set", changes: [{ object, text, version: shape.version }] });
      };
      assert.equal(await redo.isDisabled(), true);
      await edit("第一笔");
      await title("第一笔").waitFor();
      await edit("第二笔");
      await title("第二笔").waitFor();
      await canvas.press("Control+z");
      await title("第一笔").waitFor();
      await undo.click();
      await title("本周交付").waitFor();
      await redo.click();
      await title("第一笔").waitFor();
      await canvas.press("Control+Shift+z");
      await title("第二笔").waitFor();
      await canvas.press("Control+z");
      await title("第一笔").waitFor();
      await canvas.press("Control+y");
      await title("第二笔").waitFor();
      await canvas.press("Control+z");
      await title("第一笔").waitFor();
      assert.equal(await redo.isEnabled(), true);
      await edit("插入新分支");
      await title("插入新分支").waitFor();
      assert.equal(await redo.isDisabled(), true);
      assert.equal(digest(), initial);
      console.log(JSON.stringify({work, verified:["undo and redo shortcuts", "redo stack order", "new human edit invalidates redo"]}));
      return;
    }
    if (mode === "--chart-form") {
      const chart = frame.locator("#canvas .chart-object").first();
      const legend = chart.locator("[data-chart-manual-legend]");
      const left = () => legend.evaluate((node) =>
        Number(node.getAttribute("x")) / node.ownerSVGElement.viewBox.baseVal.width);
      await chart.click();
      const panel = frame.locator("#chartStyleEditor");
      await panel.getByText("图表样式", { exact: true }).click();
      await panel.getByText("图例条目", { exact: true }).click();
      const initialLeft = await left();
      const updatedLeft = 0.23;
      const input = panel.getByRole("spinbutton", { name: "图例左边比例" });
      await input.fill(updatedLeft.toString());
      const [result] = await Promise.all([
        page.waitForResponse((response) => response.request().postDataJSON()?.op === "set"),
        input.press("Enter"),
      ]);
      assert.ok(result.ok(), await result.text());
      assert.notEqual(await left(), initialLeft);
      assert.ok(Math.abs(await left() - updatedLeft) < 1e-6);
      assert.equal(digest(), initial);
      const policy = (await page.request.get(editorUrl)).headers()["content-security-policy"];
      assert.match(policy, /form-action 'none'/);
      console.log(JSON.stringify({ work, verified: ["embedded form submission", "source hash", "form navigation blocked"] }));
      return;
    }
    if (mode === "--appearance") {
      const html = frame.locator("html");
      const canvas = frame.locator("#canvas .sheet");
      const paint = async (scheme, colors) => {
        await page.locator("iframe").evaluate((node, payload) => {
          node.contentWindow.postMessage({
            kind: "aaw:presentation:appearance",
            ...payload,
          }, new URL(node.src).origin);
        }, { scheme, colors });
        await frame.locator(`html[data-editor-scheme="${scheme}"]`).waitFor();
        assert.equal(await page.locator("iframe").getAttribute("src"), editorUrl);
      };
      const background = (element) => element.evaluate((node) => getComputedStyle(node).backgroundColor);
      await frame.locator("#pages .thumb").nth(1).click();
      await canvas.getByText("本周交付", { exact: true }).dblclick();
      const input = canvas.getByRole("textbox", { name: "在幻灯片上编辑文字" });
      await input.fill("当前草稿保持原样");
      await input.press("Enter");
      await canvas.getByText("当前草稿保持原样", { exact: true }).waitFor();
      const pageColor = await background(canvas);
      await paint("dark", { base: "#161616", panel: "#2b2b2b", ink: "#d4d4d4" });
      assert.equal(await html.getAttribute("data-editor-scheme", { timeout: 6000 }), "dark");
      assert.equal(await background(frame.locator("header")), "rgb(43, 43, 43)");
      assert.equal(await background(canvas), pageColor);
      await html.evaluate(() => window.dispatchEvent(new MessageEvent("message", {
        source: window,
        origin: location.origin,
        data: { kind: "aaw:presentation:appearance", scheme: "light", colors: { panel: "#ff0000" } },
      })));
      assert.equal(await background(frame.locator("header")), "rgb(43, 43, 43)");
      await paint("light", { base: "#ffffff", panel: "#ffffff", ink: "#27272a" });
      assert.equal(await html.getAttribute("data-editor-scheme"), "light");
      assert.equal(await background(frame.locator("header")), "rgb(255, 255, 255)");
      assert.equal(await background(canvas), pageColor);
      assert.equal(await frame.locator("#pageTitle").textContent(), "幻灯片 2 / 3");
      await canvas.getByText("当前草稿保持原样", { exact: true }).waitFor();
      assert.equal(digest(), initial);
      console.log(JSON.stringify({ work, verified: ["theme sync", "message source", "document color", "draft"] }));
      return;
    }
    if (mode === "--format-controls") {
      await frame.locator("#canvas .sheet").waitFor();
      const start = await human({ op: "get" });
      const added = await human({
        op: "insertShape", path: "/slide[1]", version: start.orderVersion, geometry: "rect",
        drag: [80, 90, 320, 250],
      });
      const object = added.insertedObject;
      const stops = [
        { position: 0, color: "#163459", opacity: 1 },
        { position: 0.45, color: "#246C41", opacity: 1 },
        { position: 1, color: "#FFFFFF", opacity: 1 },
      ];
      const inserted = await human({ op: "get", object });
      await human({ op: "set", changes: [
        { object, property: "fill", version: inserted.fill_version, text: JSON.stringify({ gradient: {
          angle: 0, scaled: true, rotateWithShape: true, stops,
        } }) },
        { object, property: "stroke", version: inserted.stroke_version, text: JSON.stringify({ color: "#334455", width: 2, dash: "dash" }) },
      ] });
      const track = frame.locator("#paintEditor .inspector-gradient-track");
      await frame.locator("#canvas canvas.shape-geometry").first().click();
      if (await frame.locator("#inspector").isHidden())
        await frame.locator("#footerInspector").click();
      await track.waitFor();
      const panel = frame.locator("#paintEditor");
      const fillSummary = panel.locator("summary").filter({ hasText: /^填充$/ });
      const showAction = frame.locator("#showActionEditor > summary");
      const markerSize = (summary) => summary.evaluate((node) => getComputedStyle(node, "::marker").fontSize);
      assert.equal(await markerSize(fillSummary), "9px");
      await frame.getByRole("button", { name: "效果", exact: true }).click();
      await showAction.waitFor();
      assert.equal(await markerSize(showAction), "9px");
      const details = showAction.locator("..");
      const wasOpen = await details.evaluate((node) => node.open);
      await showAction.click();
      assert.equal(await details.evaluate((node) => node.open), !wasOpen);
      await frame.getByRole("button", { name: "填充与边框", exact: true }).click();
      const opacityRange = panel.locator('input[type="range"]').first();
      const progress = (range) => range.evaluate((node) => getComputedStyle(node).getPropertyValue("--range-progress"));
      await opacityRange.evaluate((node) => {
        const original = node.value;
        node.value = "35";
        node.dispatchEvent(new Event("input", { bubbles: true }));
        if (node.style.getPropertyValue("--range-progress") !== "35%")
          throw new Error("透明度滑杆拖动时未同步轨道");
        node.value = original;
        node.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const zoomRange = frame.locator("#canvasZoom");
      assert.match(await progress(zoomRange), /^\d+(?:\.\d+)?%$/);
      const types = panel.locator(".inspector-gradient-types").first();
      assert.equal(await types.getByRole("button").count(), 4);
      assert.equal(await types.evaluate((node) => getComputedStyle(node).gap), "4px");
      const tops = await types.getByRole("button").evaluateAll((buttons) =>
        buttons.map((button) => button.getBoundingClientRect().top));
      assert.ok(tops.every((top) => top === tops[0]), "渐变类型需保持单排");
      assert.match(await types.locator(".swatch").first().evaluate((node) =>
        getComputedStyle(node).backgroundImage), /rgb\(157, 131, 215\)/);
      assert.equal(await types.locator('[aria-pressed="true"]').count(), 1);
      assert.equal(await frame.locator("#pictureAppearanceEditor").isHidden(), true);
      assert.equal(await panel.locator(".inspector-gradient-stops").evaluate((node) =>
        getComputedStyle(node).borderInlineStartWidth), "0px");
      assert.ok(await panel.locator('option[value="lgDash"] line').count());
      assert.ok(await panel.locator('option[value="ellipse"] svg').count());
      assert.ok(await panel.locator('option[value="45"] .swatch').count());
      const samples = await panel.locator(".inspector-gradient-types .swatch").evaluateAll(async (swatches) =>
        Promise.all(swatches.slice(1).map((swatch) => {
          const image = new Image();
          const background = getComputedStyle(swatch).backgroundImage;
          image.src = background.slice(5, -2);
          return image.decode().then(() => image.naturalWidth);
        })),
      );
      assert.deepEqual(samples, [32, 32, 32]);
      const picker = panel.getByLabel("边框线条类型");
      await picker.focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("Escape");
      const checkpoint = await human({ op: "get" });
      const art = frame.locator("#canvas canvas.shape-geometry").first();
      const beforePaint = await art.evaluate((node) => node.toDataURL());
      const first = track.getByRole("button", { name: /^色标 1/ });
      await first.scrollIntoViewIfNeeded();
      const left = await first.boundingBox();
      const rail = await track.boundingBox();
      await page.mouse.move(left.x + left.width / 2, left.y + left.height / 2);
      await page.mouse.down();
      await page.mouse.move(rail.x + rail.width * 0.73, left.y + left.height / 2, { steps: 5 });
      assert.match(await first.getAttribute("style"), /left: 7[0-9]/);
      const duringPaint = await art.evaluate((node) => node.toDataURL());
      assert.notEqual(duringPaint, beforePaint);
      const during = await human({ op: "get" });
      assert.equal(during.rev, checkpoint.rev);
      await page.mouse.up();
      const reordered = track.getByRole("button", { name: /^色标 2，7/ });
      await reordered.waitFor();
      const after = await human({ op: "get" });
      assert.equal(after.rev, checkpoint.rev + 1);
      const result = after.deck.slides[0].shapes.find((shape) => shape.id === object).geometry.fillGradient.stops;
      assert.deepEqual(result.map((stop) => stop.color), ["#246C41", "#163459", "#FFFFFF"]);
      await frame.locator("#undo").click();
      await track.getByRole("button", { name: "色标 1，0%" }).waitFor();
      const last = track.getByRole("button", { name: "色标 3，100%" });
      await last.press("ArrowLeft");
      await track.getByRole("button", { name: "色标 3，99%" }).waitFor();
      await frame.locator("#undo").click();
      await track.getByRole("button", { name: "色标 3，100%" }).waitFor();
      const angleDial = panel.getByRole("button", { name: "填充渐变角度 0°" });
      await angleDial.scrollIntoViewIfNeeded();
      const dialBox = await angleDial.boundingBox();
      const x = dialBox.x + dialBox.width / 2;
      const y = dialBox.y + dialBox.height / 2;
      const angleCheckpoint = await human({ op: "get" });
      const originalPaint = await art.evaluate((node) => node.toDataURL());
      await page.mouse.move(x + 9, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 9, { steps: 5 });
      assert.equal(await panel.getByLabel("填充角度 (°)").inputValue(), "90");
      assert.notEqual(await art.evaluate((node) => node.toDataURL()), originalPaint);
      assert.equal((await human({ op: "get" })).rev, angleCheckpoint.rev);
      await page.mouse.up();
      await panel.getByRole("button", { name: "填充渐变角度 90°" }).waitFor();
      assert.equal((await human({ op: "get" })).rev, angleCheckpoint.rev + 1);
      await frame.locator("#undo").click();
      await angleDial.waitFor();
      assert.equal(digest(), initial);
      await track.scrollIntoViewIfNeeded();
      await page.locator("iframe").screenshot({ path: path.join(work, "format-controls.png") });
      await panel.getByLabel("填充方向", { exact: true }).click();
      await panel.locator("select[data-preview-grid]:open").waitFor();
      await page.locator("iframe").screenshot({ path: path.join(work, "gradient-directions.png") });
      await page.keyboard.press("Escape");
      await picker.click();
      await panel.locator("select[aria-label='边框线条类型']:open").waitFor();
      await page.locator("iframe").screenshot({ path: path.join(work, "line-types.png") });
      console.log(JSON.stringify({ work, verified: ["graphic options", "picture visibility", "crossing endpoint drag", "one undo", "unchanged source"] }));
      return;
    }
    if (mode === "--inspector") {
      const panel = frame.locator("#inspector");
      await frame.locator('[data-tools="viewTools"]').click();
      const toggle = frame.getByRole("button", { name: "属性", exact: true });
      const canvas = frame.locator("#canvas .sheet");
      await frame.locator("#pages .thumb").nth(1).click();
      await canvas.waitFor();
      assert.equal(await panel.isHidden(), true);
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      const fullWidth = (await canvas.boundingBox()).width;
      await page.locator("iframe").screenshot({
        path: path.join(work, "属性栏收起.png"),
      });
      const title = canvas.getByText("本周交付", { exact: true }).first();
      await title.dblclick();
      const field = canvas.getByRole("textbox", { name: "在幻灯片上编辑文字" });
      await field.waitFor();
      await field.press("Escape");
      await panel.waitFor();
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      const editingWidth = (await canvas.boundingBox()).width;
      assert.ok(fullWidth - editingWidth > 100);
      await panel.locator("#note").fill("保留这条批注");
      await toggle.click();
      assert.equal(await panel.isHidden(), true);
      assert.equal((await canvas.boundingBox()).width, fullWidth);
      await page.locator("iframe").evaluate((node) => {
        node.width = "435";
        node.height = "700";
      });
      const fullHeight = (await frame.locator(".center").boundingBox()).height;
      await toggle.click();
      assert.equal(await panel.locator("#note").inputValue(), "保留这条批注");
      await panel.locator("#note").scrollIntoViewIfNeeded();
      const bounds = await panel.boundingBox();
      const slide = await canvas.boundingBox();
      assert.ok(slide.width > 200 && slide.y + slide.height <= bounds.y + 1);
      assert.ok(fullHeight - (await frame.locator(".center").boundingBox()).height > 200);
      const header = frame.locator("main > header");
      assert.ok(await header.evaluate((node) =>
        node.scrollWidth <= node.clientWidth &&
        node.getBoundingClientRect().width <= innerWidth &&
        document.documentElement.scrollWidth === innerWidth,
      ));
      assert.equal(await toggle.evaluate((node) => getComputedStyle(node).whiteSpace), "nowrap");
      assert.equal(digest(), initial);
      await page.locator("iframe").screenshot({
        path: path.join(work, "窄栏属性展开.png"),
      });
      console.log(JSON.stringify({
        work, fullWidth, editingWidth, fullHeight,
        verified: ["canvas fit", "inline edit", "narrow annotation draft"],
      }));
      return;
    }
    if (mode === "--object-pane") {
      const toggle = frame.getByRole("button", { name: "选择窗格", exact: true });
      const pane = frame.getByRole("region", { name: "选择窗格" });
      await frame.locator("#pages .thumb").nth(1).click();
      await frame.getByRole("button", { name: "对象", exact: true }).click();
      await toggle.click();
      const entries = pane.getByRole("button");
      assert.ok((await entries.count()) > 1);
      const first = entries.first();
      await first.press("Enter");
      assert.equal(await first.getAttribute("aria-pressed"), "true");
      const target = await first.getAttribute("data-target");
      const selected = frame.locator("#canvas .shape.selected");
      assert.equal(await selected.count(), 1);
      assert.equal(await selected.getAttribute("data-object-id"), target);
      const title = frame
        .locator("#canvas .shape")
        .filter({ hasText: "本周交付" })
        .first();
      await title.click();
      const titleId = await title.getAttribute("data-object-id");
      assert.ok(titleId);
      assert.equal(
        await pane
          .locator(`button[data-target="${titleId}"]`)
          .getAttribute("aria-pressed"),
        "true",
      );
      await pane.locator(`button[data-target="${target}"]`).click();
      await frame.locator("#arrangeObjects").selectOption("back");
      await pane.locator(`button[data-target="${target}"]:last-child`).waitFor();
      await frame.locator("#pages .thumb").first().click();
      assert.equal(await pane.getByRole("button", { pressed: true }).count(), 0);
      await toggle.click();
      assert.equal(await pane.isVisible(), false);
      assert.equal(digest(), initial);
      console.log(
        JSON.stringify({
          work,
          verified: [
            "selection pane",
            "canvas synchronization",
            "stacking order",
            "page change",
            "unchanged file",
          ],
        }),
      );
      return;
    }
    if (mode === "--shape-handles") {
      await require("./verify-shape-handles.cjs")(page, frame, digest, initial, sample);
      return;
    }
    if (mode === "--draw-connectors") {
      await require("./verify-draw-connectors.cjs")(page, frame, digest, initial, sample, work);
      const turn = openTurn();
      try {
        const add = (...props) => runCli(turn, "add", "/slide[1]", "--expect-version", "0", ...props);
        await add("--type", "shape", "--prop", "preset=rect", "--prop", "drag=400px,100px,500px,150px");
        await add("--type", "connector", "--prop", "preset=elbow", "--prop", "from=1",
          "--prop", "fromIdx=3", "--prop", "endpoints=10px,10px,700px,140px");
        const created = (await runCli(turn, "get")).deck.slides[0].shapes.at(-1);
        assert.ok(created.connections[0] && !created.connections[1]);
        assert.ok(Math.abs(created.endpoints[2] - 700) < 0.1);
        console.log("CLI connector", created.geometry.kind, created.geometry.route);
      } finally { turn.release(); }
      return;
    }
    if (mode === "--paragraph-icons" || mode === "--home-ribbon") {
      const tools = frame.locator("#homeParagraphControls");
      await frame.locator("#canvas .sheet").waitFor();
      const checkIcons = async () => {
        await tools.waitFor();
        const icons = await tools.locator(".paragraph-icon").evaluateAll(nodes => nodes.map(svg => {
          const [mark, lines] = svg.children;
          const button = svg.closest("button");
          const box = mark.getBBox();
          return {
            label: button.getAttribute("aria-label"), hint: button.dataset.hint,
            separate: box.x + box.width < lines.getBBox().x,
            correctColor: (getComputedStyle(mark).stroke === getComputedStyle(lines).stroke) === button.disabled,
            width: svg.getBoundingClientRect().width,
            direction: mark.getPointAtLength(6).x - mark.getPointAtLength(0).x,
            fits: button.scrollWidth <= button.clientWidth,
          };
        }));
        assert.deepEqual(icons.map(i => i.label), ["项目符号", "编号", "减少缩进", "增加缩进", "行距"]);
        assert.ok(icons.every(i => i.label === i.hint && i.separate && i.correctColor && i.width >= 18 && i.fits), JSON.stringify(icons));
        assert.ok(icons[2].direction < 0 && icons[3].direction > 0);
      };
      await checkIcons();
      if (mode === "--paragraph-icons") {
        await frame.locator("#canvas .shape").filter({ hasText: /\S/ }).first().click();
        await tools.locator(".paragraph-icon").first().waitFor();
        await tools.locator("button:enabled .paragraph-mark").first().waitFor({ timeout: 4000 });
        await checkIcons();
        await tools.screenshot({ path: path.join(work, "paragraph.png") });
        console.log(work);
      }
      await page.locator("iframe").evaluate(node => { node.width = 530; });
      await frame.getByRole("button", { name: "段落", exact: true }).click();
      await frame.locator("#homeParagraphMenu #homeParagraphControls").waitFor();
      await checkIcons();
      await page.keyboard.press("Escape");
      await page.locator("iframe").evaluate(node => { node.width = 1280; });
      await frame.locator('[data-home-section="paragraph"] #homeParagraphControls').waitFor();
      await checkIcons();
      if (mode === "--paragraph-icons") {
        assert.equal(digest(), initial);
        console.log("paragraph icons OK");
        return;
      }
    }
    if (mode === "--home-ribbon") {
      const toolbar = frame.getByRole("navigation", { name: "幻灯片工具" });
      const canvas = frame.locator("#canvas");
      const size = async (width) => page.locator("iframe").evaluate((node, width) => { node.width = width; }, width);
      const choose = (name) => frame.getByRole("button", { name, exact: true });
      const selectFirst = () => canvas.locator(".shape").first().click();
      const more = () => toolbar.getByRole("button", { name: "更多", exact: true }).click();
      const geometry = () => toolbar.evaluate((nav) => ({
        height: nav.getBoundingClientRect().height,
        fontInline: nav.contains(document.getElementById("homeFontFields")),
        visible: [...nav.querySelectorAll("[data-home-section]")].filter((node) => !node.hidden).map((node) => node.dataset.homeSection),
        overflow: [...document.querySelectorAll("#homeOverflowItems button")].map((node) => node.textContent),
        saveOnScreen: nav.querySelector("#save").getBoundingClientRect().right <= nav.getBoundingClientRect().right,
      }));
      await canvas.locator(".sheet").waitFor();
      await size("1060");
      await toolbar.locator("#homeFontFields").waitFor();
      const wide = await geometry();
      assert.equal(wide.fontInline, true);
      assert.ok(wide.visible.includes("page") && wide.visible.includes("print"));
      await page.locator("iframe").screenshot({ path: path.join(work, "开始工具栏-宽.png") });
      await size("530");
      await frame.locator("#homeOverflowItems button").first().waitFor({ state: "attached" });
      const narrow = await geometry();
      assert.equal(narrow.fontInline, false);
      assert.ok(narrow.overflow.includes("打印") && narrow.overflow.includes("页面设置"));
      assert.ok(narrow.visible.includes("animation"));
      assert.equal(narrow.height, wide.height);
      assert.ok(narrow.saveOnScreen);
      await page.locator("iframe").screenshot({ path: path.join(work, "开始工具栏-窄.png") });
      await size("360");
      await frame.locator("#homeOverflowItems").getByText("绘图", { exact: true }).waitFor({ state: "attached" });
      assert.ok((await geometry()).overflow.includes("动画"));
      await size("530");
      await frame.locator("#homeOverflowItems").getByText("绘图", { exact: true }).waitFor({ state: "detached" });
      await more();
      await frame.locator("#homeOverflowItems").getByRole("button", { name: "打印", exact: true }).click();
      const print = frame.getByRole("dialog", { name: "打印幻灯片" });
      await print.locator("#homePrintScope").selectOption("current");
      await frame.locator("body").evaluate((body) => {
        window.print = () => {
          body.dataset.printCount = String(body.querySelectorAll(".home-print-pages > .sheet").length);
          window.dispatchEvent(new Event("afterprint"));
        };
      });
      await print.getByRole("button", { name: "打印", exact: true }).click();
      await frame.locator('body[data-print-count="1"]').waitFor();
      await more();
      await frame.locator("#homeOverflowItems").getByRole("button", { name: "打印", exact: true }).click();
      assert.equal(await print.locator("#homePrintScope").inputValue(), "all");
      await print.getByRole("button", { name: "打印", exact: true }).click();
      await frame.locator('body[data-print-count="3"]').waitFor();
      await frame.locator("#homeFind").click();
      const find = frame.getByRole("dialog", { name: "查找演示文稿" });
      await find.getByRole("searchbox").fill("本周交付");
      await canvas.getByText("本周交付", { exact: true }).first().waitFor();
      await find.getByRole("searchbox").press("Escape");
      await size("1060");
      await toolbar.locator("#homeFontFields").waitFor();
      await selectFirst();
      const bold = toolbar.getByRole("button", { name: "粗体", exact: true });
      const oldBold = await bold.getAttribute("aria-pressed");
      await bold.click();
      await toolbar.locator(`[data-home-toggle="bold"][aria-pressed="${oldBold === "true" ? "false" : "true"}"]`).waitFor();
      await choose("段落").click();
      await frame.locator("#homeParagraphMenu").getByRole("button", { name: "居中", exact: true }).click();
      await canvas.locator('.shape.selected [style*="text-align: center"]').first().waitFor();
      const sheet = canvas.locator(".sheet");
      const ratio = () => sheet.evaluate((node) => node.style.aspectRatio);
      const oldRatio = await ratio();
      await choose("页面设置").click();
      const pageSetup = frame.getByRole("dialog", { name: "页面设置" });
      await pageSetup.locator("#homePagePreset").selectOption("standard");
      await pageSetup.getByRole("button", { name: "应用", exact: true }).click();
      await pageSetup.waitFor({ state: "hidden" });
      assert.notEqual(await ratio(), oldRatio);
      await toolbar.getByRole("button", { name: "撤销", exact: true }).click();
      await frame.locator(`#canvas .sheet[style*="aspect-ratio: ${oldRatio}"]`).waitFor();
      assert.equal(await ratio(), oldRatio);
      assert.equal(digest(), initial);
      console.log(JSON.stringify({ work, wide, narrow, print: true, search: true, typography: true, pageSetupUndo: true }));
      return;
    }
    if (mode === "--toolbar") {
      const toolbar = frame.getByRole("navigation", { name: "幻灯片工具" });
      const choose = (name) => toolbar.locator(".toolbar-tabs").getByRole("button", { name, exact: true });
      const pages = frame.locator("#pages .thumb");
      await pages.first().waitFor();
      await page.locator("iframe").evaluate((node) => { node.height = "720"; });
      const save = toolbar.getByRole("button", { name: "保存", exact: true });
      assert.equal(await frame.locator("main > header").isHidden(), true);
      assert.deepEqual(await toolbar.locator("[data-tools]").allTextContents(), ["开始", "插入", "视图"]);
      await choose("开始").press("ArrowRight");
      assert.equal(await choose("插入").getAttribute("aria-pressed"), "true");
      assert.equal(await toolbar.locator("#insertTable").isVisible(), true);
      await choose("插入").press("End");
      assert.equal(await choose("视图").getAttribute("aria-pressed"), "true");
      assert.equal(await toolbar.locator("#toggleRulers").isVisible(), true);
      await choose("视图").press("ArrowRight");
      const more = () => toolbar.getByRole("button", { name: "更多", exact: true }).click();
      for (const [name, control] of [["页面管理", "copySlide"], ["设计", "editTheme"], ["对象", "region"]]) {
        await more();
        const trigger = frame.locator("#homeMoreMenu").getByRole("button", { name, exact: true });
        await trigger.click();
        assert.equal(await frame.locator("#" + control).isVisible(), true);
        await frame.locator("#" + control).press("Escape");
        await frame.locator("#" + control).waitFor({ state: "hidden" });
        await frame.locator("#homeMoreMenu").evaluate((menu) => menu.hidePopover());
      }
      const geometry = () => toolbar.evaluate((nav) => {
        const box = (node) => node.getBoundingClientRect();
        const labels = box(nav.querySelector(".toolbar-tabs"));
        const categories = box(nav.querySelector(".toolbar-categories"));
        const commands = box(nav.querySelector(".toolbar-row:has(> [data-current-tool-group])"));
        const save = box(nav.querySelector("#save"));
        return { width: nav.clientWidth, height: box(nav).height,
          rail: box(document.querySelector(".slide-list")).width,
          canvas: box(document.getElementById("canvas")).width,
          tabX: labels.left - box(nav).left,
          commandX: box(nav.querySelector(".toolbar-row > [data-current-tool-group]")).left - box(nav).left,
          centered: Math.abs(labels.x + labels.width / 2 - nav.clientWidth / 2) <= 1,
          saveVisible: commands.top >= categories.bottom && save.x >= commands.right && save.right <= box(nav).right };
      });
      const wide = await geometry();
      assert.ok(wide.centered && wide.saveVisible && wide.height <= 110, JSON.stringify(wide));
      await page.locator("iframe").screenshot({ path: path.join(work, "演示文稿宽栏.png") });
      await page.locator("iframe").evaluate((node) => { node.width = "900"; });
      const beforeBreakpoint = await geometry();
      await page.locator("iframe").evaluate((node) => { node.width = "901"; });
      const afterBreakpoint = await geometry();
      assert.ok(Math.abs(afterBreakpoint.rail - beforeBreakpoint.rail) <= 1);
      assert.ok(afterBreakpoint.canvas >= beforeBreakpoint.canvas - 1);
      assert.ok(Math.abs(afterBreakpoint.tabX - beforeBreakpoint.tabX) <= 2,
        JSON.stringify({ beforeBreakpoint, afterBreakpoint }));
      assert.ok(Math.abs(afterBreakpoint.commandX - beforeBreakpoint.commandX) <= 2,
        JSON.stringify({ beforeBreakpoint, afterBreakpoint }));
      await page.locator("iframe").evaluate((node) => { node.width = "435"; });
      const narrow = await geometry();
      assert.ok(narrow.saveVisible && narrow.height === wide.height, JSON.stringify(narrow));
      await page.locator("iframe").screenshot({ path: path.join(work, "演示文稿窄栏.png") });
      const stableSave = (await save.boundingBox()).x;
      await choose("插入").click();
      assert.equal((await save.boundingBox()).x, stableSave);
      await toolbar.locator("#nextTools").click();
      assert.ok(await toolbar.locator(".toolbar-row:has(> #insertTools)").evaluate((row) => row.scrollLeft > 0));
      await choose("视图").click();
      assert.equal((await save.boundingBox()).x, stableSave);
      await toolbar.locator("#toggleSpeakerNotes").click();
      const notes = frame.locator("#speakerNotes");
      await notes.fill("尚未提交的备注");
      await page.waitForFunction(() => window.dirtyStatuses.at(-1) === true);
      assert.equal(await save.isEnabled(), true);
      assert.equal(digest(), initial);
      await save.click();
      await page.waitForFunction(() => window.dirtyStatuses.at(-1) === false);
      assert.equal(await save.isDisabled(), true);
      await choose("开始").click();
      const canvas = frame.locator("#canvas");
      const count = await canvas.locator(".shape").count();
      await canvas.focus();
      const paste = async () => {
        await toolbar.locator('[popovertarget="homeInsertMenu"]').click();
        await frame.locator("#pasteText").click();
      };
      await paste();
      await canvas.getByText("粘贴回归", { exact: true }).waitFor();
      assert.equal(await canvas.locator(".shape").count(), count + 1);
      await page.waitForFunction(() => window.dirtyStatuses.at(-1) === true);
      await more();
      await frame.locator("#homeMoreMenu").getByRole("button", { name: "对象", exact: true }).click();
      await frame.locator("#selectCanvasText").click();
      const label = canvas.locator("[data-canvas-text-range]");
      await label.evaluate((node) => {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await page.evaluate(() => { window.clipboardFixture = "替换后的文字"; });
      await paste();
      await canvas.getByText("替换后的文字", { exact: true }).waitFor();
      assert.equal(await canvas.locator(".shape").count(), count + 1);
      await toolbar.locator("#undo").click();
      await canvas.getByText("粘贴回归", { exact: true }).waitFor();
      await toolbar.locator("#undo").click();
      await page.waitForFunction(() => window.dirtyStatuses.at(-1) === false);
      assert.equal(await canvas.locator(".shape").count(), count);
      await canvas.focus();
      await canvas.evaluate((surface) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "键盘粘贴");
        clipboardData.setData("text/html", "<strong>忽略富文本</strong>");
        surface.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      });
      await canvas.getByText("键盘粘贴", { exact: true }).waitFor();
      await toolbar.locator("#undo").click();
      await page.waitForFunction(() => window.dirtyStatuses.at(-1) === false);
      console.log(JSON.stringify({ work, wide, narrow, verified: ["two rows", "fixed save", "menus", "notes", "paste", "undo"] }));
      return;
    }
    if (mode === "--rulers") {
      const canvas = frame.locator("#canvas .sheet");
      const zoom = frame.getByRole("slider", { name: "缩放百分比" });
      const fit = frame.getByRole("button", { name: "适合窗口", exact: true });
      const picker = frame.locator("#zoomPicker");
      const zoomMenu = frame.getByRole("button", { name: /^缩放选项/ });
      const percent = frame.getByRole("spinbutton", { name: "缩放百分比" });
      const showPicker = async () => {
        await zoomMenu.click();
        await picker.waitFor();
      };
      const fitSlide = async () => {
        await showPicker();
        await fit.click();
        await picker.waitFor({state:"hidden"});
        assert.equal(await zoomMenu.getAttribute("data-fit"), "");
      };
      await frame.locator('[data-tools="viewTools"]').click();
      const ruler = frame.getByRole("button", { name: "标尺", exact: true });
      await canvas.waitFor();
      const fitWidth = (await canvas.boundingBox()).width;
      assert.equal(await zoomMenu.getAttribute("data-fit"), "");
      const fitPcnt = Number((await zoomMenu.textContent()).replace("%", ""));
      await frame.getByRole("button", { name: "放大", exact: true }).click();
      assert.equal(await zoom.inputValue(), String(fitPcnt + 10));
      await frame.getByRole("button", { name: "缩小", exact: true }).click();
      assert.equal(await zoom.inputValue(), String(fitPcnt));
      await showPicker();
      assert.equal(await percent.inputValue(), String(fitPcnt));
      await percent.fill("401");
      await percent.press("Enter");
      assert.equal(await picker.isVisible(), true);
      assert.equal(await zoom.inputValue(), String(fitPcnt));
      await percent.fill("137");
      await percent.press("Enter");
      assert.equal(await zoom.inputValue(), "137");
      assert.equal(await picker.isHidden(), true);
      assert.equal(await zoomMenu.evaluate(node => document.activeElement === node), true);
      await showPicker();
      await percent.press("Escape");
      await picker.waitFor({state:"hidden"});
      await fitSlide();
      const resize = (width, height) =>
        page.locator("iframe").evaluate((node, { width, height }) => {
          node.width = String(width);
          node.height = String(height);
        }, { width, height });
      const insideWorkspace = (element) =>
        element.evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          const workspace = document.querySelector("#canvases");
          const view = workspace.getBoundingClientRect();
          return Math.min(
            bounds.left - view.left,
            bounds.top - view.top,
            view.left + workspace.clientWidth - bounds.right,
            view.top + workspace.clientHeight - bounds.bottom,
          );
        });
      const check = () =>
        canvas.evaluate(async (slide) => {
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const bounds = slide.getBoundingClientRect();
          const scroll = document.querySelector("#canvases");
          const errors = [true, false].map((horizontal) => {
            const ruler = document.querySelector(
              horizontal ? "#horizontalRuler" : "#verticalRuler",
            );
            const rulerBounds = ruler.getBoundingClientRect();
            const origin = horizontal
              ? bounds.left + bounds.width / 2 - rulerBounds.left
              : bounds.top + bounds.height / 2 - rulerBounds.top;
            // 项目复盘样本为 864 × 486 点。
            const centimetre =
              ((horizontal ? bounds.width / 864 : bounds.height / 486) * 72) /
              2.54;
            return [...ruler.querySelectorAll("[data-ruler-value]")].map(
              (tick) =>
                Math.abs(
                  Number(tick.getAttribute(horizontal ? "x1" : "y1")) -
                    (origin + Number(tick.dataset.rulerValue) * centimetre),
                ),
            );
          });
          return { errors, scroll: [scroll.scrollLeft, scroll.scrollTop] };
        });
      const assertAlignment = (measurement) => {
        for (const errors of measurement.errors) {
          assert.ok(errors.length >= 2);
          assert.ok(
            errors.every((error) => error < 0.1),
            JSON.stringify(errors),
          );
        }
      };
      const assertRulerStep = async (step) => {
        const horizontal = frame.locator("#horizontalRuler");
        const result = await horizontal.evaluate(async (ruler) => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const values = [...ruler.querySelectorAll("[data-ruler-value]")].map((tick) => Number(tick.dataset.rulerValue));
          const boxes = [...ruler.querySelectorAll("text")].map(label => label.getBBox());
          const width = ruler.getBoundingClientRect().width;
          return { values, clipped: boxes.some(box => box.x < 0 || box.x + box.width > width + 0.01) };
        });
        assert.ok(result.values.length >= 2);
        assert.ok(result.values.slice(1).every((value, index) => Math.abs(value - result.values[index] - step) < 1e-7),
          JSON.stringify(result));
        assert.equal(result.clipped, false);
      };
      assertAlignment(await check());
      await assertRulerStep(1);
      for (const id of ["horizontalRuler", "verticalRuler"]) {
        const marks = frame.locator(`#${id} [data-ruler-value]`);
        assert.ok(Number(await marks.first().getAttribute("data-ruler-value")) < 0);
        assert.equal(await frame.locator(`#${id} [data-ruler-value="0"]`).count(), 1);
        assert.ok(Number(await marks.last().getAttribute("data-ruler-value")) > 0);
      }
      await resize(1280, 500);
      assert.ok((await insideWorkspace(canvas)) >= 0, "低高度下应显示完整幻灯片");
      assertAlignment(await check());
      await canvas.screenshot({ path: path.join(work, "reference-1.png") });
      const compare = frame.getByRole("button", { name: "并排对照", exact: true });
      const reference = frame.locator("#ref");
      await compare.click();
      await reference.waitFor();
      await reference.evaluate((image) => image.decode());
      assert.ok((await insideWorkspace(reference)) >= 0);
      assert.ok((await insideWorkspace(canvas)) >= 0);
      await resize(435, 500);
      assert.ok((await insideWorkspace(reference)) >= 0);
      assert.ok((await insideWorkspace(canvas)) >= 0);
      await compare.click();
      await resize(1280, 800);
      await zoom.press("End");
      assert.equal(await zoom.inputValue(), "400");
      await assertRulerStep(0.2);
      assert.equal(await zoomMenu.getAttribute("data-fit"), null);
      assert.ok((await canvas.boundingBox()).width > fitWidth);
      await frame
        .locator("#canvases")
        .evaluate((element) => element.scrollTo(180, 135));
      const panned = await check();
      assert.deepEqual(panned.scroll, [180, 135]);
      assertAlignment(panned);
      const viewportAnchor = (anchor = [0.5, 0.5]) => canvas.evaluate((sheet, [x, y]) => {
        const workspace = document.querySelector("#canvases");
        const view = workspace.getBoundingClientRect();
        const page = sheet.getBoundingClientRect();
        return [
          (view.left + workspace.clientWidth * x - page.left) / page.width,
          (view.top + workspace.clientHeight * y - page.top) / page.height,
        ];
      }, anchor);
      const beforeZoom = await viewportAnchor();
      await zoom.press("ArrowLeft");
      assert.equal(await zoom.inputValue(), "399");
      const afterZoom = await viewportAnchor();
      assert.ok(afterZoom.every((value, axis) => Math.abs(value - beforeZoom[axis]) < 0.001));
      const pointer = [0.25, 0.35];
      const atPointer = await viewportAnchor(pointer);
      const wheel = (options) => frame.locator("#canvases").evaluate((workspace, { pointer, options }) => {
        const view = workspace.getBoundingClientRect();
        return !workspace.dispatchEvent(new WheelEvent("wheel", {
          clientX: view.left + workspace.clientWidth * pointer[0],
          clientY: view.top + workspace.clientHeight * pointer[1],
          cancelable: true,
          bubbles: true,
          ...options,
        }));
      }, { pointer, options });
      assert.equal(await wheel({ deltaY: 120 }), false, "普通滚轮不应被拦截");
      assert.equal(await zoom.inputValue(), "399");
      assert.equal(await wheel({ ctrlKey: true, deltaY: 120 }), true);
      assert.equal(await zoom.inputValue(), "389");
      assert.ok((await viewportAnchor(pointer)).every((value, axis) => Math.abs(value - atPointer[axis]) < 0.001));
      assert.equal(await wheel({ metaKey: true, deltaY: -3, deltaMode: 1 }), true);
      assert.equal(await zoom.inputValue(), "399");
      assert.equal(await wheel({ ctrlKey: true, deltaY: -120 }), true);
      assert.equal(await zoom.inputValue(), "400");
      assert.equal(await wheel({ ctrlKey: true, deltaY: -120 }), true);
      assert.equal(await zoom.inputValue(), "400");
      assertAlignment(await check());
      await resize(435, 700);
      const narrowed = await check();
      assertAlignment(narrowed);
      await ruler.click();
      assert.ok(await frame.locator("#horizontalRuler").isHidden());
      await showPicker();
      assert.equal(await picker.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
      }), true);
      await picker.getByRole("button", { name: "100% 实际大小", exact: true }).click();
      assert.equal(await zoomMenu.textContent(), "100%");
      const slidePx = await canvas.evaluate(slide => slide.getBoundingClientRect().width);
      assert.ok(Math.abs(slidePx - 1152) < 1);
      await fitSlide();
      assert.equal(await frame.locator("#canvases").evaluate(node => node.scrollLeft + node.scrollTop), 0);
      assert.ok((await canvas.boundingBox()).width < fitWidth);
      assert.equal(digest(), initial);
      console.log(
        JSON.stringify({
          work,
          narrowResizeMaxRulerErrorPx: Math.max(...narrowed.errors.flat()),
          verified: ["ruler alignment", "zoom input and presets", "pointer-anchored modifier wheel", "400% scroll", "wide and narrow full-slide fit", "reference comparison fit"],
        }),
      );
      return;
    }
    if (mode === "--thumbnails") {
      const canvas = frame.locator("#canvas .sheet");
      await canvas.waitFor();
      await canvas.evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          }),
      );
      const firstPaintMs = Math.round(performance.now() - navigationStartedAt);
      const thumbnails = frame.locator("#pages .thumb");
      const pages = await thumbnails.count();
      const renderedAtOpen = await thumbnails.locator(".sheet").count();
      console.log(
        JSON.stringify({ pages, serviceMs, firstPaintMs, renderedAtOpen }),
      );
      assert(pages >= 30, "需要至少 30 页的 PPTX 样本");
      assert(renderedAtOpen < pages, "打开时只应生成可见缩略图");
      const last = thumbnails.last();
      assert.equal(await last.locator(".sheet").count(), 0);
      await last.scrollIntoViewIfNeeded();
      await last.locator(":scope > canvas").waitFor();
      await last.click();
      await frame
        .locator("#pageTitle")
        .getByText(`幻灯片 ${pages} / ${pages}`)
        .waitFor({ state: "attached" });
      assert.equal(await last.getAttribute("aria-current"), "true");
      await thumbnails.first().locator(".sheet").waitFor({state:"detached"});
      const first = thumbnails.first().locator(".sheet");
      const neighbor = thumbnails.nth(pages-2).locator(":scope > canvas");
      await neighbor.evaluate((node) => { globalThis.previousNeighbor = node; });
      const offset = await last.evaluate((node) => node.closest(".slide-list").scrollTop);
      assert.ok(offset > 0, "回归样本应把缩略图栏滚动到首屏之外");
      const target = (await cli("get")).deck.slides.at(-1).shapes.find((shape) => shape.editable && shape.text);
      assert.ok(target, "最后一页需要一个可编辑文本框");
      const text = "末页缩略图更新";
      await cli("set", "--object", target.id, "--expect-version", String(target.version), "--prop", `text=${text}`);
      await last.getByText(text, { exact: true }).waitFor();
      assert.equal(await first.count(), 0, "离屏页不应重新排版");
      assert.ok(await neighbor.evaluate((node) => node === globalThis.previousNeighbor),
        "其他页面应保留已绘制的缩略图");
      assert.equal(await last.evaluate((node) => node.closest(".slide-list").scrollTop), offset);
      await last.press("Home");
      await first.evaluate((node) => { globalThis.previousFirstThumbnail = node; });
      assert.equal(await thumbnails.first().getAttribute("aria-current"), "true");
      const updated = await cli("get", "--object", target.id);
      const offscreenText = "后台更新末页缩略图";
      await cli("set", "--object", target.id, "--expect-version", String(updated.version), "--prop", `text=${offscreenText}`);
      await first.evaluate(async (node, text) => {
        const until = performance.now()+5000;
        while (!state.deck.slides.at(-1).shapes.some(shape=>shape.text===text)) {
          if (performance.now()>until) throw Error("未收到离屏页更新");
          await new Promise(requestAnimationFrame);
        }
      },offscreenText);
      assert.equal(await last.locator(".sheet, canvas").count(),0);
      await neighbor.waitFor({ state: "detached" });
      assert.ok(await first.evaluate((node) => node === globalThis.previousFirstThumbnail));
      await last.scrollIntoViewIfNeeded();
      await last.locator(":scope > canvas").waitFor();
      assert.ok(await neighbor.evaluate((node) => node === globalThis.previousNeighbor),
        "重新进入视口的未修改页应直接复用离屏位图");
      await last.click();
      await last.getByText(offscreenText, { exact: true }).waitFor();
      assert.notEqual(digest(), initial);
      return;
    }
    await frame.locator("#pages .thumb").nth(1).click();
    const title = frame
      .locator("#canvas .shape")
      .filter({ hasText: "本周交付" })
      .first();
    if (readOnly) {
      await title.waitFor();
      await frame.locator("#info").getByText("只读预览").waitFor();
      for (const id of [
        "save",
        "undo",
        "append",
        "addSlide",
        "editPageBackground",
        "editPrintFields",
        "showObjects",
      ])
        assert.ok(await frame.locator(`#${id}`).isHidden(), id);
      const zoomMenu = frame.getByRole("button", { name: /^缩放选项/ });
      await zoomMenu.click();
      const percent = frame.getByRole("spinbutton", { name: "缩放百分比" });
      await percent.fill("125");
      await percent.press("Enter");
      assert.equal(await zoomMenu.textContent(), "125%");
      assert.equal(await frame.locator("#zoomPicker").isHidden(), true);
      await zoomMenu.click();
      await frame.getByRole("button", { name: "适合窗口", exact: true }).click();
      await title.dblclick();
      assert.equal(await frame.locator("#canvas input, #canvas [data-inline-text]").count(), 0);
      assert.equal(fs.existsSync(session), false);
      assert.equal(
        fs.existsSync(path.join(work, "AAW-Presentation-Lab")),
        false,
      );
      const headers = {
        Authorization: "Bearer " + new URL(editorUrl).hash.slice(1),
      };
      for (const op of ["save", "set", "undo", "redo", "agent"]) {
        const rejected = await page.request.post(
          new URL("/cmd", editorUrl).href,
          { headers, data: { op } },
        );
        assert.equal(rejected.ok(), false, op);
        assert.match((await rejected.json()).error, /只读/);
      }
      for (const route of [
        "/picture/1/0",
        "/media/insert/1/0",
        "/template/picture",
      ]) {
        const rejected = await page.request.post(
          new URL(route, editorUrl).href,
          { headers },
        );
        assert.equal(rejected.status(), 403, route);
      }
      await frame.locator("#startSlideshow").click();
      assert.ok(await frame.locator("#slideshow").isVisible());
      assert.equal(digest(), initial);
      console.log(
        JSON.stringify({
          work,
          verified: [
            "read-only navigation",
            "slideshow",
            "write rejection",
            "source hash",
          ],
        }),
      );
      return;
    }
    await title.click();
    assert.ok(await frame.locator("#standaloneComposer").isHidden());
    const note = frame.locator("#note");
    const append = frame.locator("#append");
    await note.fill("拒绝测试");
    await append.click();
    await frame.locator("#notice").getByText("当前会话不可用").waitFor();
    assert.equal(await note.inputValue(), "拒绝测试");
    await note.fill("请改成已确认交付");
    await append.click();
    await frame.locator("#notice").getByText("已加入会话输入框").waitFor();
    assert.equal(await note.inputValue(), "");
    assert.match(
      await page.locator("#composer").inputValue(),
      /第 2 页.*本周交付.*请改成已确认交付/,
    );

    const object = (await cli("get")).deck.slides[1].shapes.find(
      (shape) => shape.text === "本周交付",
    );
    await cli(
      "set",
      "--object",
      object.id,
      "--expect-version",
      String(object.version),
      "--prop",
      "text=已确认交付",
    );
    await frame
      .locator("#canvas")
      .getByText("已确认交付", { exact: true })
      .waitFor();
    await frame.locator("#info").getByText("已保存", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await frame.locator("#undo").isDisabled(), true);
    assert.notEqual(digest(), initial);

    await page.locator("iframe").evaluate((iframe) => {
      iframe.width = "435";
      iframe.height = "700";
    });
    await frame.locator("#note").scrollIntoViewIfNeeded();
    const narrow = await frame.locator("main").evaluate((main) => {
      const slide = main
        .querySelector("#canvas .sheet")
        .getBoundingClientRect();
      const inspector = main.querySelector(".inspector");
      const details = inspector.getBoundingClientRect();
      const note = main.querySelector("#note").getBoundingClientRect();
      return {
        inspectorScrolled: inspector.scrollTop > 0,
        thumbnailReadable:
          main.querySelector(".thumb").getBoundingClientRect().width >= 48,
        canvasVisible:
          slide.width > 200 && slide.top >= 0 && slide.bottom <= details.top,
        noteVisible: note.top >= details.top && note.bottom <= innerHeight,
      };
    });
    assert.deepEqual(narrow, {
      inspectorScrolled: true,
      thumbnailReadable: true,
      canvasVisible: true,
      noteVisible: true,
    });
    await page
      .locator("iframe")
      .screenshot({ path: path.join(work, "窄右栏.png") });

    const cmd = await page.request.post(new URL("/cmd", editorUrl).href, {
      headers: { Authorization: "Bearer " + new URL(editorUrl).hash.slice(1) },
      data: { op: "agent", prompt: "不得启动独立执行" },
    });
    assert.equal(cmd.status(), 409);
    assert.match((await cmd.json()).error, /Desktop 会话/);
    const response = await page.request.get(editorUrl);
    assert.match(
      response.headers()["content-security-policy"],
      new RegExp(`frame-ancestors ${origin};`),
    );
    await page.goto(origin.replace("127.0.0.1", "localhost"));
    assert.equal(
      await page.frameLocator("iframe").locator("#canvas").count(),
      0,
    );
    const closed = once(child, "exit");
    child.stdin.end();
    const [exitCode] = await closed;
    assert.equal(exitCode, 0);
    console.log(
      JSON.stringify({
        work,
        verified: [
          "origin",
          "annotation",
          "cli",
          "agent autosave",
          "narrow pane",
        ],
      }),
    );
  }
}

// Each invocation of main owns a fresh work directory. Wait for cleanup
// to finish before considering a second, independent measurement.
const verification = process.argv[4] === "--history-perf"
  ? require("./verify-history-perf.cjs").verifyDesktopSample(main)
  : main();
verification.catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
