/* global change, clearSelection, showPage, select, $, closeAnimationPanel, cmd, motionPresets, sheet, prepareShowObjectSequence */
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { chromium, expect } = require("@playwright/test");
const { unzipSync, zipSync, strFromU8, strToU8 } = require("fflate");
const { sampleRenderedChartPattern } = require("./verify-chart-pattern-pixels.cjs");
const { compareStackedText, stackedOutlineInk } = require("./verify-stacked-text.cjs");
const { verifyTemplateNavigation } = require("./verify-template-navigation.cjs");
const { verifyPlaceholderFill } = require("./verify-placeholder-fill.cjs");

// These formatting fixtures use the human command channel to verify draft undo and explicit save.
function humanFixtureSession(handle) {
  const endpoint = new URL(handle.url);
  const file = handle.sessionFile + ".human";
  fs.writeFileSync(file, JSON.stringify({ addr: endpoint.host, token: endpoint.hash.slice(1) }));
  return file;
}

async function openPerformance(main, browser, iframe, filename, desktopPid, history) {
  const frame = iframe.contentFrame();
  const historyPerf = history && require("./verify-history-perf.cjs");
  if (historyPerf) await main.context().addInitScript(historyPerf.observeOpening);
  const menu = main.getByRole("menuitem", { name: "在演示文稿编辑器打开" });
  const treeitem = main.getByRole("treeitem", { name: filename, exact: true });
  const tabs = main.getByRole("tablist", { name: "内容标签" });
  const cdp = await browser.newBrowserCDPSession();
  const requestedMedia = new Set();
  let editorOrigin = null;
  const recordMedia = (request) => {
    const url = new URL(request.url());
    if (url.hostname === "127.0.0.1" && url.pathname.startsWith("/media/")) {
      requestedMedia.add(url.origin + url.pathname);
    }
  };
  main.on("request", recordMedia);
  async function open() {
    await treeitem.click();
    await expect(menu).toBeVisible();
    requestedMedia.clear();
    await menu.evaluate((item, filename) => {
      item.addEventListener("click", () => {
        const trace = globalThis.presentationOpenTrace = {
          clickedAt: performance.timeOrigin + performance.now(),
          mountedAt: null,
        };
        const recordMount = () => {
          const selector = `iframe[aria-label="${CSS.escape(filename)}"][src]`;
          if (document.querySelector(selector)) {
            trace.mountedAt = performance.timeOrigin + performance.now();
            observer.disconnect();
          }
        };
        const observer = new MutationObserver(recordMount);
        observer.observe(document.body, { childList: true, subtree: true, attributes: true,
          attributeFilter: ["src", "aria-label"] });
        recordMount();
      }, { capture: true, once: true });
    }, filename);
    const canvas = frame.locator("#canvas .sheet");
    const opening = historyPerf && historyPerf.openingTimes(frame);
    const painted = opening ? opening.then(t => t.firstPaintAt) : canvas.evaluate(() => new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.timeOrigin + performance.now()))),
    ));
    const editable = opening ? opening.then(t => t.editorReadyAt) : frame.locator("#addSlide:not([disabled])").evaluate(() => performance.timeOrigin + performance.now());
    const decoded = (async () => {
      await canvas.waitFor();
      await canvas.locator("img[data-asset]:not([src])").first().waitFor({ state: "detached" });
      return canvas.locator("img[data-asset]").evaluateAll(async (images) => {
        await Promise.all(images.map((image) => image.decode()));
        return { count: images.length, readyAt: performance.timeOrigin + performance.now() };
      });
    })();
    const [src, firstPaintAt, editorReadyAt, images] = await Promise.all([
      iframe.getAttribute("src"), painted, editable, decoded, menu.click(),
    ]);
    const { clickedAt, mountedAt } = await main.evaluate(() => globalThis.presentationOpenTrace);
    const elapsed = (timestamp) => timestamp - clickedAt;
    const mountedMs = elapsed(mountedAt);
    const firstPaintMs = elapsed(firstPaintAt);
    const editorReadyMs = elapsed(editorReadyAt);
    const firstPageImages = { count: images.count, readyMs: elapsed(images.readyAt) };
    assert.ok(mountedMs >= 0 && firstPaintMs >= mountedMs && editorReadyMs >= mountedMs);
    editorOrigin = new URL(src).origin;
    const mediaRequestedAtReady = [...requestedMedia].filter((url) => url.startsWith(editorOrigin + "/")).length;
    const thumbnailsAtReady = await frame.locator("#pages .thumb > .sheet").count();
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const rendererIds = processInfo.filter(({ type }) => type === "renderer").map(({ id }) => id);
    const editorPort = Number(new URL(src).port);
    const processes = JSON.parse(execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      `$listeners = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ${editorPort} -State Listen); ` +
      `if ($listeners.Count -ne 1) { throw 'Expected one PPTX service listener' }; ` +
      `$servicePid = $listeners[0].OwningProcess; ` +
      `ConvertTo-Json -InputObject @(Get-Process -Id ${desktopPid},$servicePid${rendererIds.map((id) => `,${id}`).join("")} | ` +
      `Select-Object Id,PeakWorkingSet64) -Compress`,
    ], { encoding: "utf8", windowsHide: true }));
    const desktopPeakBytes = processes.find(({ Id }) => Id === desktopPid)?.PeakWorkingSet64;
    const servicePeakBytes = processes.find(({ Id }) => Id !== desktopPid && !rendererIds.includes(Id))?.PeakWorkingSet64;
    const rendererPeakBytes = processes.filter(({ Id }) => rendererIds.includes(Id)).map(({ PeakWorkingSet64 }) => PeakWorkingSet64);
    assert.ok(desktopPeakBytes > 0 && servicePeakBytes > 0 && rendererPeakBytes.length);
    const pages = await frame.locator("#pages .thumb").count();
    return { pages, mountedMs, firstPaintMs, editorReadyMs, firstPageImages, mediaRequestedAtReady,
      thumbnailsAtReady, desktopPeakBytes, servicePeakBytes, rendererPeakBytes };
  }
  try {
    const cold = await open();
    if (history) {
      await require("./verify-history-perf.cjs").verifyHistory(frame, history, {
        serviceMs: cold.mountedMs, firstPaintMs: cold.firstPaintMs, editorReadyMs: cold.editorReadyMs,
      });
      return { cold };
    }
    await tabs.getByRole("tab", { name: filename }).getByRole("button", { name: "关闭 " + filename }).click();
    await expect(iframe).toHaveCount(0);
    await expect.poll(async () =>
      (await fetch(editorOrigin, { signal: AbortSignal.timeout(1000) }).catch(() => null)) === null,
    ).toBe(true);
    await tabs.getByRole("tab", { name: /^文件(?: |$)/ }).click();
    const warm = await open();
    const resizer = main.getByRole("separator", { name: "调整右栏宽度" });
    const viewportWidth = async () => (await iframe.boundingBox()).width;
    await expect(resizer).toBeVisible();
    const narrow = await viewportWidth();
    const handle = await resizer.boundingBox();
    await main.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await main.mouse.down();
    await main.mouse.move(handle.x + handle.width / 2 - 64, handle.y + handle.height / 2, { steps: 4 });
    await main.mouse.up();
    await expect.poll(viewportWidth).toBeGreaterThan(narrow + 30);
    const wide = await viewportWidth();
    const aspectError = await frame.locator("#canvas .sheet").evaluate((node) => {
      const box = node.getBoundingClientRect();
      return Math.abs(box.width / box.height - state.deck.width / state.deck.height);
    });
    assert.ok(aspectError < 0.01);
    assert.equal(cold.pages, warm.pages);
    for (const sample of [cold, warm]) {
      if (sample.pages > 10 && sample.firstPageImages.count === 1) {
        assert.ok(sample.mediaRequestedAtReady > 0 && sample.mediaRequestedAtReady < sample.pages);
      }
    }
    return { cold, warm, resize: { beforePx: narrow, afterPx: wide, aspectError } };
  } finally {
    main.off("request", recordMedia);
    await cdp.detach();
  }
}

async function run() {
  const [executable, fixture, identifier, origin = "http://localhost:1420", mode] =
    process.argv.slice(2);
  const chartHiDpi = mode === "--chart-pattern-hidpi";
  assert.ok(executable && fixture && identifier, "需要隔离 Desktop 验证程序、PPTX 样本和应用标识");
  assert.match(identifier, /^com\.aaw\.(?:desktop|cordis-smoke)\.[\w.-]+$/);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aaw-native-presentation-"));
  console.log(JSON.stringify({ work }));
  const project = path.join(work, "演示文稿验收").replaceAll("\\", "/");
  fs.mkdirSync(project);
  const filename = "形状验收.pptx";
  const sample = path.join(project, filename);
  if (mode === "--template-group-frame") {
    const parts = unzipSync(fs.readFileSync(fixture));
    const page = "ppt/slides/slide1.xml";
    parts[page] = strToU8(strFromU8(parts[page]).replace(' showMasterSp="0"', ""));
    const relations = strFromU8(parts["ppt/slides/_rels/slide1.xml.rels"]);
    const layout = `ppt/${relations.match(/Target="\.\.\/(slideLayouts\/[^"/]+)"/)[1]}`;
    const layoutRelations = strFromU8(parts[layout.replace(/(\/)([^/]+)$/, "$1_rels/$2.rels")]);
    const master = `ppt/${layoutRelations.match(/Target="\.\.\/(slideMasters\/[^"/]+)"/)[1]}`;
    const xml = strFromU8(parts[layout]);
    const group = (id, x, body) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="Group ${id}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${x}" y="1000000"/><a:ext cx="2000000" cy="1500000"/><a:chOff x="100000" y="200000"/><a:chExt cx="1000000" cy="1000000"/></a:xfrm></p:grpSpPr>${body}</p:grpSp>`;
    const element = '<p:sp><p:nvSpPr><p:cNvPr id="903" name="Group member"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="180000" y="380000"/><a:ext cx="400000" cy="360000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="293F74"/></a:solidFill></p:spPr></p:sp>';
    const outsideTarget = element.replace('id="903"', 'id="906"').replace('x="180000"', 'x="2800000"');
    const line = (id, target, x) => `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="Connector ${id}"/><p:cNvCxnSpPr><a:stCxn id="${target}" idx="0"/></p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="${x}" y="440000"/><a:ext cx="440000" cy="250000"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom></p:spPr></p:cxnSp>`;
    const layoutObjects = group(901, 1100000, group(902, 400000, element + line(905, 906, 200000)))
      + outsideTarget + line(904, 903, 2100000);
    parts[layout] = strToU8(xml.replace("</p:spTree>", `${layoutObjects}</p:spTree>`));
    parts[master] = strToU8(strFromU8(parts[master]).replace("</p:spTree>",
      `${group(911, 1200000, element)}${line(914, 903, 2400000)}</p:spTree>`));
    fs.writeFileSync(sample, zipSync(parts));
  } else if (mode === "--table-cell-picture-luminance" || mode === "--table-cell-office-picture") {
    const office = mode === "--table-cell-office-picture";
    const parts = unzipSync(fs.readFileSync(fixture));
    const slide = "ppt/slides/slide1.xml";
    const rels = "ppt/slides/_rels/slide1.xml.rels";
    parts["ppt/media/table-luminance.png"] = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNwaDiAFTEMLQkAYvNgAXSglMMAAAAASUVORK5CYII=", "base64");
    if (office) {
      parts["ppt/media/table-luminance-original.png"] = parts["ppt/media/table-luminance.png"];
      parts["ppt/media/table-luminance.png"] = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMo7l2GFTEMLQkALG9pgYuBPAoAAAAASUVORK5CYII=", "base64");
    }
    const relationships = strFromU8(parts[rels]);
    const imageRelationship = (id, name) =>
      '<Relationship Id="' + id + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/' + name + '"/>';
    const originalPicture = office ? imageRelationship("rId901", "table-luminance-original.png") : "";
    parts[rels] = strToU8(relationships.replace("</Relationships>",
      imageRelationship("rId900", "table-luminance.png") + originalPicture + "</Relationships>"));
    const content = strFromU8(parts["[Content_Types].xml"]);
    if (!content.includes('Extension="png"')) parts["[Content_Types].xml"] = strToU8(content.replace(
      "</Types>", '<Default Extension="png" ContentType="image/png"/></Types>'));
    const effect = office
      ? '<a:extLst><a:ext uri="{BEBA8EAE-BF5A-486c-A8C5-ECC9F3942E4B}">' +
        '<a14:imgProps xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">' +
        '<a14:imgLayer r:embed="rId901"><a14:imgEffect><a14:brightnessContrast bright="20000" contrast="-50000"/>' +
        '</a14:imgEffect></a14:imgLayer></a14:imgProps></a:ext></a:extLst>'
      : '<a:lum bright="20000" contrast="-50000"/>';
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="999" name="Cell luminance test"/>
      <p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="7000000" y="1700000"/><a:ext cx="2400000" cy="1450000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
      <a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="2400000"/></a:tblGrid><a:tr h="1450000">
      <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr>
      <a:blipFill xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <a:blip r:embed="rId900">${effect}</a:blip>
      <a:stretch><a:fillRect/></a:stretch></a:blipFill></a:tcPr></a:tc></a:tr></a:tbl>
      </a:graphicData></a:graphic></p:graphicFrame>`;
    parts[slide] = strToU8(strFromU8(parts[slide]).replace("</p:spTree>", table + "</p:spTree>"));
    fs.writeFileSync(sample, zipSync(parts));
  } else if (mode === "--table-empty-paragraph" || mode === "--table-rotated-text-layout") {
    const parts = unzipSync(fs.readFileSync(fixture));
    const slide = "ppt/slides/slide1.xml";
    const body = [
      '<a:bodyPr/><a:lstStyle/>',
      '<a:p><a:r><a:t>Start</a:t></a:r></a:p>',
      '<a:p><a:pPr algn="ctr"/><a:endParaRPr sz="2800" b="1" i="1"><a:solidFill><a:srgbClr val="264C86"/></a:solidFill><a:latin typeface="Georgia"/></a:endParaRPr></a:p>',
      '<a:p><a:r><a:t>End</a:t></a:r></a:p>',
      '<a:p><a:endParaRPr sz="1800"/></a:p>',
    ].join("");
    const rotated = mode === "--table-rotated-text-layout";
    const rotation = rotated ? ' rot="1800000"' : "";
    const properties = rotated ? ' vert="vert270" anchor="ctr" marL="254000" marT="127000" marR="127000" marB="127000"' : "";
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="999" name="Table text test"/>
      <p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm${rotation}><a:off x="2000000" y="1700000"/><a:ext cx="4800000" cy="1700000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
      <a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="4800000"/></a:tblGrid><a:tr h="1700000">
      <a:tc><a:txBody>${body}</a:txBody><a:tcPr${properties}/></a:tc></a:tr></a:tbl>
      </a:graphicData></a:graphic></p:graphicFrame>`;
    const xml = strFromU8(parts[slide]);
    assert.ok(xml.includes("</p:spTree>"));
    parts[slide] = strToU8(xml.replace("</p:spTree>", table + "</p:spTree>"));
    fs.writeFileSync(sample, zipSync(parts));
  } else if (mode === "--show-powerpoint-motion-locked-layout") {
    const parts = unzipSync(fs.readFileSync(fixture));
    const slide = "ppt/slides/slide1.xml";
    const xml = strFromU8(parts[slide]);
    const unlocked = 'origin="layout" path="M 0 0 L 0 0.25 E" pathEditMode="relative"';
    assert.ok(xml.includes(unlocked));
    parts[slide] = strToU8(xml.replace(unlocked, unlocked.replace('"relative"', '"fixed"')));
    fs.writeFileSync(sample, zipSync(parts));
  } else if (mode === "--show-powerpoint-motion-rotation") {
    const parts = unzipSync(fs.readFileSync(fixture));
    const slide = "ppt/slides/slide1.xml";
    const xml = strFromU8(parts[slide]);
    assert.match(xml, /<p:animMotion origin="layout" path="M 0 0 L 0 0\.25 E"/);
    parts[slide] = strToU8(xml.replace(
      /<p:animMotion\b[^>]*>([\s\S]*?)<\/p:animMotion>/,
      '<p:animMotion origin="parent" path="M 0.5 0.3 L 0.5 0.6 E" pathEditMode="fixed" rAng="-5400000">' +
        '$1<p:rCtr x="50000" y="40000"/></p:animMotion>',
    ));
    fs.writeFileSync(sample, zipSync(parts));
  } else {
    fs.copyFileSync(fixture, sample);
  }
  const digest = () => createHash("sha256").update(fs.readFileSync(sample)).digest("hex");
  const initial = digest();
  const history = mode === "--history-perf" &&
    require("./verify-history-perf.cjs").prepareHistory(fixture, sample, path.join(work, "local"));

  const portProbe = net.createServer();
  portProbe.listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const port = portProbe.address().port;
  await new Promise((resolve) => portProbe.close(resolve));
  const child = spawn(executable, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      AAW_CORDIS_SMOKE_IDENTIFIER: identifier,
      AAW_DEV_INSTANCE_DIR: path.join(work, "instance"),
      APPDATA: path.join(work, "roaming"),
      LOCALAPPDATA: path.join(work, "local"),
      GIT_CEILING_DIRECTORIES: work,
      WEBVIEW2_USER_DATA_FOLDER: path.join(work, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}` +
        (chartHiDpi ? " --force-device-scale-factor=1.5" : ""),
    },
  });
  const exited = new Promise((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
  let browser;
  try {
    const cdp = `http://127.0.0.1:${port}`;
    await Promise.race([
      expect.poll(async () => (await fetch(cdp + "/json/version").catch(() => null))?.ok,
        { timeout: 20000 }).toBe(true),
      exited.then((code) => { throw new Error(`隔离 Desktop 提前退出 (${code})`); }),
    ]);
    browser = await chromium.connectOverCDP(cdp);
    const main = browser.contexts().flatMap((context) => context.pages())[0];
    assert.ok(main);
    const blockedRequests = [];
    if (mode === "--offline") {
      const permittedHosts = new Set(["127.0.0.1", "localhost", "ipc.localhost", "tauri.localhost"]);
      await main.context().route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (permittedHosts.has(url.hostname)) return route.continue();
        blockedRequests.push(url.origin);
        return route.abort("internetdisconnected");
      });
    }
    await main.addInitScript(() => {
      localStorage.setItem("aaw-desktop.auth.v1", JSON.stringify({
        version: 1, user: { id: "presentation-native-test", name: "PPTX 验收",
          employeeId: "test", email: null, department: null, source: "dev",
          loggedInAt: new Date().toISOString() },
      }));
    });
    const errors = [];
    const runtimeErrors = [];
    main.on("pageerror", (error) => {
      runtimeErrors.push(error.stack ?? error.message);
      errors.push(error.message);
    });
    main.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    if (mode === "--workbench-selection-motion" && process.env.AAW_MOTION_TEST_FRONTEND) {
      await main.route(origin + "/**", async (route) => {
        const destination = new URL(route.request().url());
        const frontend = new URL(process.env.AAW_MOTION_TEST_FRONTEND);
        assert.equal(frontend.hostname, "127.0.0.1");
        destination.host = frontend.host;
        await route.fulfill({ response: await route.fetch({ url: destination.href }) });
      });
    }
    const fixtureUrl = origin + "/tests/visual/optimization.html?native&workbench";
    await main.waitForURL(url => url.protocol !== "about:", { waitUntil: "domcontentloaded", timeout: 20000 });
    await main.goto(fixtureUrl);
    try {
      await main.waitForFunction(() => Boolean(globalThis.optimizationFixture), null, { timeout: 10000 });
    } catch {
      await main.goto(fixtureUrl);
      await main.waitForFunction(() => Boolean(globalThis.optimizationFixture), null, { timeout: 10000 })
        .catch(() => { throw new Error(`Desktop 测试工作区未加载：${errors.join(" | ") || main.url()}`); });
    }
    assert.equal(await main.evaluate(() => globalThis.__TAURI__.app.getIdentifier()), identifier);
    await main.evaluate((project) => {
      const { navigation, panels } = globalThis.optimizationFixture.workbench;
      navigation.getState().openView("project-overview", project);
      panels.getState().openTab(project, { id: "files", kind: "files" });
    }, project);
    const iframe = main.locator(`iframe[aria-label="${filename}"]`);
    if (mode === "--open-perf" || history) {
      const measurements = await openPerformance(main, browser, iframe, filename, child.pid, history);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ ...measurements, bytes: fs.statSync(sample).size, sha256: initial }));
      return;
    }
    const openFromTree = async () => {
      await main.getByRole("treeitem", { name: filename, exact: true }).click();
      await main.getByRole("menuitem", { name: "在演示文稿编辑器打开" }).click();
    };
    const pickEffect = async (index = 0) => {
      const row = editor.locator(".animation-row").nth(index);
      await expect(row).toBeVisible();
      if (await row.getAttribute("aria-expanded") !== "true") await row.locator("button").first().click();
      await expect(row).toHaveAttribute("aria-expanded","true");
    };
    const openEffect = async () => {
      await editor.locator("#editAnimations").click();
      await pickEffect();
    };
    const applySeconds = async value => {
      const field = editor.locator("#animationDuration");
      await field.fill(String(value));
      const [response] = await Promise.all([
        main.waitForResponse(r => r.request().postDataJSON()?.op === "setAnimationTiming"),
        field.press("Tab"),
      ]);
      assert.ok(response.ok(), await response.text());
      await expect(editor.locator("#animationForm")).not.toHaveAttribute("inert","");
    };
    const reopenFromTree = async (beforeOpen) => {
      const editorUrl = await iframe.getAttribute("src");
      const tabs = main.getByRole("tablist", { name: "内容标签" });
      await tabs.getByRole("tab", { name: filename })
        .getByRole("button", { name: "关闭 " + filename }).click();
      await expect(iframe).toHaveCount(0);
      await expect.poll(async () =>
        (await fetch(editorUrl, { signal: AbortSignal.timeout(1000) }).catch(() => null)) === null,
      ).toBe(true);
      await tabs.getByRole("tab", { name: /^文件(?: |$)/ }).click();
      if (beforeOpen) beforeOpen();
      await openFromTree();
      assert.notEqual(await iframe.getAttribute("src"), editorUrl);
    };
    if (mode === "--browser-coexistence") {
      const browserUrl = origin + "/favicon.ico?pptx-coexistence";
      await main.evaluate(async ({ project, browserUrl }) => {
        const invoke = globalThis.__TAURI__.core.invoke;
        const sessionId = crypto.randomUUID();
        await invoke("browser_create_space", { windowId: "main", workspaceId: project, sessionId });
        await invoke("browser_create_tab", {
          sessionId, url: browserUrl, bounds: { x: 0, y: 0, width: 160, height: 120 },
        });
      }, { project, browserUrl });
      await expect.poll(() => browser.contexts().flatMap((context) => context.pages())
        .some((tab) => tab !== main && tab.url() === browserUrl)).toBe(true);
    }
    const resizing = mode === "--resize-performance" || mode === "--resize-performance-with-feed";
    const pane = resizing ? process.env.AAW_RESIZE_PANE ?? "presentation" : "presentation";
    assert.ok(["presentation", "files", "left"].includes(pane));
    if (pane === "presentation") await openFromTree();
    const editor = iframe.contentFrame();
    if (mode === "--divider-stability") {
      await main.setViewportSize({ width: 1450, height: 800 });
      await main.evaluate(project => globalThis.optimizationFixture.workbench.panels.getState()
        .resize(project, 0.65), project);
      await require("./verify-divider-stability.cjs").checkRail(main, iframe);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      return;
    }
    if (mode === "--draw-connectors") {
      await main.setViewportSize({ width: 1800, height: 950 });
      await main.evaluate(project => globalThis.optimizationFixture.workbench.panels.getState()
        .resize(project, 0.72), project);
      await require("./verify-draw-connectors.cjs")(main, editor, digest, initial, sample, work);
      assert.deepEqual(runtimeErrors, []);
      return;
    }
    if (mode === "--browser-coexistence") {
      await expect(editor.locator("#canvas .sheet")).toBeVisible();
      assert.equal(digest(), initial);
      console.log("内置浏览器子 WebView 和 PPTX 编辑器可以同时打开");
      return;
    }
    if (mode === "--animation-pane") {
      const canvas = editor.locator("#canvas");
      await expect(canvas.locator(".sheet").first()).toBeVisible();
      await canvas.evaluate(() => {
        clearSelection();
        openAnimations();
      });
      const fields = editor.locator("#animationFields");
      const rows = editor.locator(".animation-row");
      await expect(rows).toHaveCount(1);
      await expect(fields).toBeHidden();
      await expect(editor.locator("#addAnimation")).toBeDisabled();
      await editor.locator("#canvas .animation-marker").first().click();
      await expect(fields).toBeVisible();
      await expect(editor.locator("#addAnimation")).toBeEnabled();
      await canvas.evaluate(() => showPage(state.deck.slides.length - 1));
      await expect(rows).toHaveCount(0);
      await expect(fields).toBeHidden();
      await canvas.evaluate(() => select(state.deck.slides[page].shapes[0]));
      for (const kind of ["fadeIn", "spin", "fadeOut"]) {
        await editor.locator("#addAnimation").click();
        await editor.locator('[data-animation-effect="' + kind + '"]').click();
      }
      await expect(rows).toHaveCount(3);
      await rows.first().locator("button").first().click();
      await expect(fields).toBeVisible();
      const duration = editor.locator("#animationDuration");
      const current = fields.locator("#animationReplacement");
      await fields.screenshot({ path: path.join(work, "fields.png") });
      await fields.evaluate(async (panel) => {
        const arrow = new Image();
        arrow.src = "/chevron-down.svg";
        await arrow.decode();
        for (const [id, pseudo] of [["animationReplacement","::after"], ["animationStart","::picker-icon"]]) {
          const css = getComputedStyle(panel.querySelector("#" + id), pseudo);
          if (!css.maskImage.includes("chevron-down.svg") || parseFloat(css.width) < 10)
            throw Error("缺失下拉箭头 " + id);
        }
      });
      for (const kind of ["motionPath:1", "flyIn", "fadeIn"]) {
        await current.click();
        const gallery = editor.locator("#animationGallery");
        await expect(gallery).toHaveAttribute("aria-label", "更换特效");
        await expect(gallery.locator(".animation-gallery-grid")).toHaveCount(4);
        await gallery.locator('[data-animation-effect="' + kind + '"]').click();
        await expect.poll(() => canvas.evaluate(() => state.deck.slides[page].show_animations[0].effects[0].kind)).toBe(kind.split(":")[0]);
        await expect(rows).toHaveCount(3);
        await rows.first().locator("button").first().click();
        if (!(await current.isVisible())) await rows.first().locator("button").first().click();
        if (kind === "motionPath:1") {
          const pane = editor.locator("#animationsDialog");
          await pane.evaluate(n => n.parentElement.style.maxWidth = "280px");
          await fields.evaluate(panel => {
            for (const item of panel.querySelectorAll("details:not([hidden])")) item.open = true;
          });
          await fields.locator("#addMotionCurve").click();
          await fields.evaluate(panel => {
            const labels = panel.querySelectorAll("#animationMotionPoints label");
            assertLayout(labels.length >= 10, "缺少曲线控制点");
            const edge = panel.querySelector("#animationAccelerate").getBoundingClientRect().right;
            for (const label of labels) {
              const text = label.querySelector("span").getBoundingClientRect();
              const box = label.control.getBoundingClientRect();
              assertLayout(text.right < box.left && Math.abs(box.right - edge) < 1 &&
                Math.abs(text.top + text.height / 2 - box.top - box.height / 2) <= 1, label.textContent);
            }
            function assertLayout(valid, name) {
              if (!valid) throw Error("路径坐标排列错误 " + name);
            }
          });
          await pane.evaluate(n => n.scrollTop = 0);
          await pane.hover({ position: {x: 30, y: 80} });
          await main.mouse.wheel(0, 8000);
          await expect.poll(() => pane.evaluate(n => n.scrollTop > 0 && n.scrollTop + n.clientHeight >= n.scrollHeight - 1)).toBe(true);
          await expect(fields.locator("#removeAnimation")).toBeInViewport();
          assert.ok(await pane.evaluate(n =>
            n.scrollWidth <= n.clientWidth + 1 &&
            n.parentElement.scrollHeight <= n.parentElement.clientHeight + 1 &&
            n.querySelector("#animationMotionPreview").getBoundingClientRect().right <= n.getBoundingClientRect().right
          ));
          await main.mouse.wheel(0, -8000);
          await expect.poll(() => pane.evaluate(n => n.scrollTop)).toBe(0);
          await pane.evaluate(n => n.parentElement.style.removeProperty("max-width"));
          await fields.evaluate(panel => {
            for (const item of panel.querySelectorAll("details")) item.open = false;
          });
        }
      }
      await fields.evaluate((panel) => {
        const root = document.documentElement;
        const old = root.dataset.editorScheme;
        const originalStyle = panel.getAttribute("style");
        const repeat = panel.querySelector("#animationRepeat");
        const speed = panel.querySelector("#animationSpeed");
        repeat.open = speed.open = true;
        for (const [scheme, width, size] of [["light", 240, 14], ["dark", 218, 16]]) {
          root.dataset.editorScheme = scheme;
          panel.style.cssText = `width:${width}px;font-size:${size}px`;
          for (const input of panel.querySelectorAll('input[type="number"]')) {
            if (!input.getClientRects().length) continue;
            const label = input.labels[0]?.getBoundingClientRect();
            const box = input.getBoundingClientRect();
            const css = getComputedStyle(input);
            if (!label || box.height < 32 || css.borderRadius !== "8px" ||
                css.textAlign !== "center" || label.right > box.left ||
                Math.abs(label.top + label.height / 2 - box.top - box.height / 2) > 1)
              throw Error("动画数值框布局异常 " + input.id + JSON.stringify({label,box}));
          }
          if (panel.scrollWidth > panel.clientWidth + 1) throw Error("动画面板横向溢出");
          const add = document.querySelector("#addAnimation");
          const centers = [...add.children].map((el) => {
            const rect = el.getBoundingClientRect();
            return rect.top + rect.height / 2;
          });
          if (centers.length !== 2 || Math.abs(centers[0] - centers[1]) > 1)
            throw Error("添加动画图文未居中");
        }
        repeat.open = speed.open = false;
        if (old == null) delete root.dataset.editorScheme;
        else root.dataset.editorScheme = old;
        if (originalStyle == null) panel.removeAttribute("style");
        else panel.setAttribute("style", originalStyle);
      });
      await editor.locator("#previewAnimationStep").click();
      const previewDialog = editor.locator("#animationPreviewDialog");
      await expect(previewDialog).toBeVisible();
      await previewDialog.evaluate((dialog) => {
        const close = dialog.querySelector("#closeAnimationPreview").getBoundingClientRect();
        const title = dialog.querySelector("h3").getBoundingClientRect();
        const replay = dialog.querySelector("#replayAnimationStep").getBoundingClientRect();
        const bounds = dialog.getBoundingClientRect();
        if (bounds.right - close.right > 22 || replay.right > close.left ||
            close.top - bounds.top > 24 || title.right > replay.left || replay.top !== close.top)
          throw Error("动画预览按钮没有靠右上角");
      });
      await previewDialog.locator(".preview-heading #replayAnimationStep").click();
      await previewDialog.locator(".preview-heading #closeAnimationPreview").click();
      await expect(previewDialog).toBeHidden();
      await duration.fill("1.25");
      await duration.press("Tab");
      await expect
        .poll(() =>
          canvas.evaluate(() => state.deck.slides[page].show_animations[0].effects[0].durationMs),
        )
        .toBe(1250);
      await editor.getByText("展开时间轴", { exact: true }).click();
      await expect(editor.locator("#animationList.wide")).toBeVisible();
      assert.ok(
        await editor.locator("#animationsDialog").evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
      );
      await editor.locator('[data-hint="下移"]').filter({ visible: true }).last().click();
      await expect
        .poll(() => canvas.evaluate(() => state.deck.slides[page].show_animations[1].effects[0].kind))
        .toBe("fadeIn");
      const readKinds = () =>
        canvas.evaluate(() =>
          state.deck.slides[page].show_animations.flatMap((step) => step.effects.map((r) => r.kind)),
        );
      const firstButton = (i) => rows.nth(i).locator("button").first();
      await firstButton(0).click();
      await firstButton(1).click({ modifiers: ["Control"] });
      await expect(editor.locator(".animation-row.current")).toHaveCount(2);
      await firstButton(0).dragTo(rows.nth(2), { targetPosition: { x: 12, y: 34 } });
      await expect.poll(readKinds).toEqual(["fadeOut", "spin", "fadeIn"]);
      await canvas.evaluate(() => $("undo").click());
      await expect.poll(readKinds).toEqual(["spin", "fadeIn", "fadeOut"]);
      await firstButton(1).click({ button: "right" });
      await editor.locator("#animationMenu").getByText("复制动画").click();
      await editor.getByText("粘贴动画", { exact: true }).click();
      await expect(rows).toHaveCount(4);
      await expect
        .poll(() =>
          canvas.evaluate(() => state.deck.slides[page].show_animations.at(-1).effects[0].durationMs),
        )
        .toBe(1250);
      const handle = rows.last().locator(".effect-track i");
      await handle.hover();
      const box = await handle.boundingBox();
      await main.mouse.down();
      await main.mouse.move(box.x - 12, box.y + 4, { steps: 6 });
      await main.mouse.up();
      await expect
        .poll(() =>
          canvas.evaluate(() => state.deck.slides[page].show_animations.at(-1).effects[0].durationMs),
        )
        .toBeLessThan(1250);
      await editor.locator("#closeInspector").click();
      await expect(editor.locator(".animation-marker")).toHaveCount(0);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      assert.deepEqual(runtimeErrors, []);
      const durationMs = await canvas.evaluate(
        () => state.deck.slides[page].show_animations.at(-1).effects[0].durationMs,
      );
      console.log(JSON.stringify({ sample, durationMs }));
      return;
    }
    if (mode === "--animation-edit-regression") {
      const canvas = editor.locator("#canvas");
      await expect(canvas.locator(".sheet").first()).toBeVisible();
      const labels = await canvas.evaluate(async () => {
        const labels = {};
        for (const kind of ["crawlIn","peekIn","crawlOut","peekOut"]) {
          showPage(state.deck.slides.findIndex(s => s.show_animations[0]?.effects[0]?.kind === kind));
          openAnimations(state.deck.slides[page].show_animations[0].effects[0].timingId);
          labels[kind] = $("animationEffectDirection").options[0].text;
          closeAnimationPanel();
        }
        showPage(0);
        let slide = state.deck.slides[0];
        const target = slide.show_animations[0].effects[0].target;
        async function edit(op, effect) {
          slide = (await cmd({op, slide: slide.id, version: slide.animation_version,
            timingId: slide.show_animations.at(-1).effects[0].timingId, targets:[target], effect})).deck.slides[0];
        }
        await edit("addAnimations","zoomIn");
        await edit("removeAnimation");
        for (const kind of ["colorRevealIn","spinnerIn"]) {
          await edit("addAnimations",kind);
          await edit("addAnimations","fadeIn");
          await edit("replaceAnimationEffect",kind);
        }
        return labels;
      });
      await canvas.evaluate(() => location.reload());
      await expect(canvas.locator(".sheet").first()).toBeVisible();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      for (const [kind, label] of Object.entries(labels)) {
        assert.ok(label.endsWith(kind.endsWith("In") ? "进入" : "退出"), kind + label);
      }
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({sample,labels}));
      return;
    }
    if (mode === "--animation-catalog") {
      const canvas = editor.locator("#canvas");
      await expect(canvas.locator(".sheet").first()).toBeVisible();
      const result = await canvas.evaluate(async canvas => {
        const documentSlides = state.deck.slides;
        const imported = documentSlides.slice(0, -1).map(slide => ({
          slide, effects: slide.show_animations.flatMap(step => step.effects),
        }));
        if (imported.length !== 134 || imported.some(item => item.effects.length !== 1))
          throw new Error("原生样本没有逐页识别出 134 个效果");
        if (motionPresets.length !== 64) throw new Error("原生画布动作路径目录不完整");
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const observe = async (slide, effect) => {
          const preview = sheet(slide, false, true, "animationPreview");
          preview.dataset.animationPreviewSheet = "";
          canvas.append(preview);
          const target = preview.querySelector('[data-show-object="' + effect.target + '"]');
          if (!target) throw new Error("动画目标不存在 " + effect.kind);
          let finished = false;
          const sequence = prepareShowObjectSequence(preview, [{
            onClick: false, effects: [{...effect, offsetMs: 0}],
          }], () => { finished = true; });
          try {
            sequence.start(0);
            await frame();
            await frame();
            const animations = target.getAnimations({subtree: true});
            if (!finished && !animations.length && !target.querySelector("[data-show-emphasis-letter]"))
              throw new Error("原生画布没有播放 " + effect.kind);
            if (effect.motionPath && !animations.some(animation =>
                animation.effect.getKeyframes().some(frame => frame.translate &&
                  frame.translate.split(" ").some(part => Math.abs(parseFloat(part)) > .01))))
              throw new Error("动作路径没有产生位移 " + effect.motionPath.presetId);
          } finally {
            sequence.stop();
            preview.remove();
          }
        };
        for (const {slide, effects} of imported) await observe(slide, effects[0]);

        const first = imported[0];
        const entries = motionPresets.map(({id, officeId}) => ({id, officeId}));
        const pathSlide = documentSlides.at(-1);
        const target = Number(pathSlide.shapes[0].id.split("#").at(-1));
        const request = (op, slide, values) => cmd({op, slide: slide.id, version: slide.animation_version, ...values});
        let current = pathSlide;
        for (const {id} of entries) {
          const preview = (await request("previewAddedAnimations", pathSlide, {
            targets: [target], effect: "motionPath", motionPreset: id,
          })).effects[0];
          if (preview.motionPath?.presetId !== id) throw new Error("动作路径预设不符 " + id);
          await observe(pathSlide, preview);
          current = (await request("addAnimations", current, {
            targets: [target], effect: "motionPath", motionPreset: id,
          })).deck.slides.at(-1);
        }
        if (current.show_animations.length !== entries.length) throw new Error("动作路径添加数量不符");
        let edited = first.slide;
        for (const effect of ["spiralIn", "spiralOut", "verticalGrow"]) {
          const response = await request("addAnimations", edited, {targets: [first.effects[0].target], effect});
          edited = response.deck.slides[0];
          const last = edited.show_animations.at(-1).effects[0];
          if (last.kind !== effect) throw new Error("原生编辑器添加预设不符 " + effect);
          const retimed = await request("setAnimationTiming", edited, {timingId: last.timingId, durationMs: 750});
          edited = retimed.deck.slides[0];
          const updated = edited.show_animations.at(-1).effects[0];
          if (updated.durationMs !== 750) throw new Error("原生编辑器时长修改不符 " + effect);
          await observe(edited, updated);
        }
        return { imported: imported.length, paths: entries, added: edited.show_animations.length - 1 };
      });
      assert.equal(result.added, 3);
      assert.equal(digest(), initial);
      await canvas.evaluate(() => location.reload());
      await expect(canvas.locator(".sheet").first()).toBeVisible();
      await editor.locator("#footerSlideshow").click();
      await expect(editor.locator("#slideshowStage")).toBeVisible();
      const object = editor.locator("#slideshowFrame [data-show-object]").first();
      await main.keyboard.press("ArrowRight");
      await expect(object).toBeVisible();
      for (const property of ["translate", "translate", "scale"]) {
        await main.keyboard.press("ArrowRight");
        await expect.poll(() => object.evaluate((node, property) =>
          node.getAnimations({subtree: true}).some(animation =>
            animation.effect.getKeyframes().some(frame => frame[property] != null)), property)).toBe(true);
      }
      await main.keyboard.press("Escape");
      await expect(editor.locator("#slideshowStage")).toBeHidden();
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect(canvas.locator(".sheet").first()).toBeVisible();
      const reopened = await canvas.evaluate(() => [
        state.deck.slides[0].show_animations.at(-1).effects[0].kind,
        state.deck.slides.at(-1).show_animations.map(step => step.effects[0].motionPath.presetId),
      ]);
      assert.deepEqual(reopened, ["verticalGrow", result.paths.map(path => path.id)]);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ sample, ...result }));
      return;
    }
    if (mode === "--draft-conflict") {
      const canvas = editor.locator("#canvas");
      const originalTitle = "研发工作方式升级";
      const draftTitle = "需要找回的旧草稿";
      const latestTitle = "磁盘上的更新版本";
      await expect(canvas.getByRole("button", { name: originalTitle, exact: true })).toBeVisible();
      await canvas.evaluate(async (_, { originalTitle, draftTitle }) => {
        const shape = state.deck.slides[page].shapes.find((item) => item.text === originalTitle);
        await change({ op: "set", changes: [
          { object: shape.id, property: "text", text: draftTitle, version: shape.version },
        ] });
      }, { originalTitle, draftTitle });
      await expect(canvas.getByRole("button", { name: draftTitle, exact: true })).toBeVisible();
      assert.equal(digest(), initial);

      const zip = unzipSync(fs.readFileSync(sample));
      const part = "ppt/slides/slide1.xml";
      const markup = strFromU8(zip[part]);
      assert.ok(markup.includes(originalTitle));
      zip[part] = strToU8(markup.replace(originalTitle, latestTitle));
      const latest = zipSync(zip);
      await reopenFromTree(() => fs.writeFileSync(sample, latest));
      await expect(canvas.getByRole("button", { name: latestTitle, exact: true })).toBeVisible();
      const banner = editor.locator("#draftConflictBanner");
      await expect(banner).toBeVisible();
      await banner.getByRole("button", { name: "查看草稿" }).click();
      const details = editor.getByRole("dialog", { name: "旧草稿" });
      await expect(details.getByText(draftTitle, { exact: false })).toBeVisible();
      await expect(details.getByRole("button", { name: "恢复为副本" })).toBeEnabled();
      await details.getByRole("button", { name: "关闭", exact: true }).click();
      const confirmSave = async (accept = true) => {
        await editor.locator("#save").click();
        const confirmation = editor.getByRole("dialog", { name: "保存并清理旧草稿" });
        await expect(confirmation).toContainText("手动保存成功后会清理此文稿的旧草稿");
        await confirmation.getByRole("button", { name: accept ? "保存并清理" : "取消", exact: true }).click();
      };
      await confirmSave(false);
      await expect(banner).toBeVisible();
      zip[part] = strToU8(markup.replace(originalTitle, "窗口打开后再次修改"));
      fs.writeFileSync(sample, zipSync(zip));
      await confirmSave();
      await expect(editor.locator("#notice")).toContainText("草稿仍保留");
      await expect(banner).toBeVisible();

      fs.writeFileSync(sample, latest);
      await confirmSave();
      await expect(banner).toBeHidden();
      await reopenFromTree();
      await expect(canvas.getByRole("button", { name: latestTitle, exact: true })).toBeVisible();
      await expect(banner).toBeHidden();
      assert.deepEqual(fs.readFileSync(sample), Buffer.from(latest));
      console.log(JSON.stringify({ openedLatest: true, review: true, blockedSaveRetainedDraft: true, manualSaveClearedDraft: true }));
      return;
    }
    const insertChart = async (kind) => {
      const tabs = editor.getByRole("group", { name: "工具分组" });
      await tabs.getByRole("button", { name: "插入", exact: true }).click();
      const chart = editor.locator('button[popovertarget="homeChartMenu"]').filter({ visible: true });
      if (!(await chart.count())) {
        await editor.locator("#insertTools").getByRole("button", { name: "更多", exact: true }).click();
      }
      await chart.click();
      const family = editor.locator(`#homeChartMenu button[data-chart-options~="${kind}"]`);
      if (await family.count()) await family.press("ArrowRight");
      await editor.locator(`.toolbar-menu:popover-open button[data-option-value="${kind}"]`).click();
    };
    if (mode === "--home-commands") {
      const peer = path.join(__dirname, "verify-presentation-acp-peer.cjs");
      const command = [process.execPath, peer, filename].map((value) => `"${value}"`).join(" ");
      const started = await main.evaluate(async ({ command, workspace }) => {
        const { agents, project } = globalThis.optimizationFixture;
        const name = "PPTX 批注验收";
        const find = () => agents.configuration.getState().agents.find((item) => item.name === name);
        const existing = find();
        const error = existing ? agents.updateCustomAgent(existing.id, name, command) : agents.addCustomAgent(name, command);
        if (error) throw new Error(error);
        await project.sessions.switchAgent(find().id);
        return project.sessions.startNewSession(workspace);
      }, { command, workspace: project });
      assert.ok(started.ok, started.reason);
      if (!(await iframe.isVisible())) {
        const tab = main.getByRole("tab", { name: filename, exact: true });
        if (await tab.isVisible()) {
          await tab.click();
        } else {
          await main.evaluate((workspace) => {
            globalThis.optimizationFixture.workbench.panels.getState()
              .openTab(workspace, { id: "files", kind: "files" });
          }, project);
          await openFromTree();
        }
      }
      const { verifyHomeCommands } = require("./verify-home-commands.cjs");
      await verifyHomeCommands({ main, editor, project, work });
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect.poll(digest).not.toBe(initial);
      console.log(JSON.stringify({ work, homeCommands: true, savedCopy: true }));
      return;
    }
    if (mode === "--ordinary-line") {
      const cli = path.join(__dirname, "target", "desktop-dist", "aaw-slides.exe");
      const inspect = () => JSON.parse(execFileSync(cli, ["inspect", sample], { encoding: "utf8" })).deck;
      const before = inspect();
      assert.deepEqual(before.warnings, []);
      const line = before.slides[0].shapes.find((shape) => shape.endpoints);
      assert.ok(line, "验收文件缺少普通直线");
      const points = [...line.endpoints];
      points[2] += 8;
      const canvas = editor.locator("#canvas .sheet");
      await expect(canvas).toBeVisible();
      await canvas.evaluate(async (_, { object, version, points }) => {
        await change({ op: "set", changes: [{ object, version, property: "endpoints", text: JSON.stringify(points) }] });
      }, { object: line.id, version: line.endpoints_version, points });
      assert.equal(digest(), initial);
      await editor.getByRole("button", { name: "保存", exact: true }).click();
      await expect.poll(digest).not.toBe(initial);
      await reopenFromTree();
      await expect(editor.locator("#canvas .sheet")).toBeVisible();
      const saved = inspect();
      const result = saved.slides[0].shapes.find((shape) => shape.id === line.id);
      assert.deepEqual(saved.warnings, []);
      assert.ok(result.endpoints.every((value, index) => Math.abs(value - points[index]) < 0.001));
      assert.deepEqual(result.geometry, line.geometry);
      console.log(JSON.stringify({ work, object: line.id, before: line.endpoints, after: result.endpoints }));
      return;
    }
    if (resizing) {
      const feed = process.env.AAW_RESIZE_FEED ?? "single";
      assert.ok(["single", "multi", "stream"].includes(feed));
      if (mode.endsWith("-with-feed")) {
        const peer = path.join(__dirname, "verify-presentation-acp-peer.cjs");
        const command = [process.execPath, peer, filename, "--resize-feed", feed].map((arg) => `"${arg}"`).join(" ");
        const started = await main.evaluate(async ({ command, workspace }) => {
          const { agents, project } = globalThis.optimizationFixture;
          const name = "PPTX 拖动验收";
          const find = () => agents.configuration.getState().agents.find((item) => item.name === name);
          const previous = find();
          const error = previous ? agents.updateCustomAgent(previous.id, name, command) : agents.addCustomAgent(name, command);
          if (error) throw new Error(error);
          await project.sessions.switchAgent(find().id);
          return project.sessions.startNewSession(workspace);
        }, { command, workspace: project });
        assert.ok(started.ok, started.reason);
        const turns = feed === "multi" ? 6 : 1;
        for (let turn = 1; turn <= turns; turn++) {
          await main.getByRole("textbox", { name: "消息输入框" }).fill("生成验收用进度和变更记录 " + turn);
          await main.getByRole("button", { name: "发送", exact: true }).click();
          await expect(main.locator('[data-item-kind="assistant"]').getByText("验收信息流完成")).toHaveCount(turn);
        }
        if (pane === "presentation" && !(await iframe.isVisible())) {
          await main.getByRole("tab", { name: filename, exact: true }).click();
        }
      }
      const { verifyPaneResize } = require("./verify-pane-resize.cjs");
      const result = await verifyPaneResize({ main, browser, iframe, editor, project, desktopPid: child.pid, pane, withFeed: mode.endsWith("-with-feed") });
      assert.equal(digest(), initial);
      console.log(JSON.stringify({ work, pane, feed, ...result }));
      assert.ok(result.rounds.every(r => r.live), "两栏必须实时重排，消息正文必须实际变宽和换行");
      assert.ok(result.rounds.every(({ budget }) =>
        budget.frames && budget.cpu && budget.privateMemory), "拖动性能未达到验收门槛");
      return;
    }
    if (mode === "--ribbon-motion") {
      const { verifyRibbonMotion } = require("./verify-panel-motion.cjs");
      await verifyRibbonMotion(main, editor);
      assert.equal(digest(), initial);
      console.log("PPTX 功能区下划线、键盘切换与减少动态效果已验证");
      return;
    }
    if (mode === "--panel-motion") {
      const { verifyPanelMotion } = require("./verify-panel-motion.cjs");
      await verifyPanelMotion({ main, browser, editor, project, desktopPid: child.pid });
      assert.equal(digest(), initial);
      return;
    }
    if (mode === "--workbench-selection-motion") {
      const { verifyWorkbenchSelection } = require("./verify-panel-motion.cjs");
      await verifyWorkbenchSelection({ main, browser, editor, desktopPid: child.pid, origin, filename });
      assert.equal(digest(), initial);
      return;
    }
    if (mode === "--template-navigation") {
      await verifyTemplateNavigation(editor);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({masterClick:true, layoutClick:true, layoutHover:true,
        keyboard:true, stacking:true, visibility:true, sourceUnchanged:true}));
      return;
    }
    if (mode === "--placeholder-fill") {
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      const result = await verifyPlaceholderFill(editor, () => assert.equal(digest(), initial), reopenFromTree);
      assert.notEqual(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, sourceUnchangedUntilSave: true, ...result }));
      return;
    }
    if (mode === "--show-after-dim") {
      const show = editor.getByRole("dialog", { name: "幻灯片放映" });
      const stage = show.locator("#slideshowStage");
      const shape = show.locator('[data-show-object="2"]');
      const text = show.locator('[data-show-object="3"]');
      const cue = show.locator('[data-show-object="4"]');
      const colors = async locator => {
        const image = (await locator.screenshot()).toString("base64");
        return main.evaluate(async image => {
          const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = canvas.getContext("2d");
          context.drawImage(bitmap, 0, 0);
          const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
          const counts = { red: 0, green: 0, blue: 0, dim: 0 };
          for (let i = 0; i < pixels.length; i += 4) {
            const [r, g, b] = pixels.subarray(i, i + 3);
            if (r === 255 && g === 0 && b === 0) counts.red++;
            if (r === 0 && g === 255 && b === 0) counts.green++;
            if (r === 0 && g === 0 && b === 255) counts.blue++;
            if (r === 96 && g === 120 && b === 144) counts.dim++;
          }
          return Object.fromEntries(Object.entries(counts).map(([name, count]) => [name, count >= 10]));
        }, image);
      };
      const play = async () => {
        await editor.locator("#startSlideshow").click();
        await expect(shape).toHaveCSS("visibility", "hidden");
        await stage.click({ position: { x: 5, y: 5 } });
        await expect.poll(() => colors(shape)).toEqual({ red: true, green: true, blue: true, dim: false });
        await expect.poll(() => colors(text)).toEqual({ red: false, green: true, blue: false, dim: false });
        await expect(cue).toHaveCSS("visibility", "hidden");
        await stage.click({ position: { x: 5, y: 5 } });
        await expect(cue).toBeVisible();
        await expect.poll(() => colors(shape)).toEqual({ red: false, green: false, blue: false, dim: true });
        await expect.poll(() => colors(text)).toEqual({ red: false, green: false, blue: false, dim: true });
        await main.keyboard.press("Escape");
      };
      await play();
      await play();
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const slide = cli("get", "/slide[1]");
        const effect = slide.show_animations[0].effects[0];
        cli("set", "/slide[1]/animations", "--expect-version", String(slide.animation_version),
          "--order-version", String(cli("get").orderVersion), "--prop", "timingId=" + effect.timingId,
          "--prop", "durationMs=500");
        assert.equal(digest(), initial);
        const [saved] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
          editor.getByRole("button", { name: "保存", exact: true }).click(),
        ]);
        assert.ok(saved.ok(), await saved.text());
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const after = file => strFromU8(unzipSync(fs.readFileSync(file))["ppt/slides/slide1.xml"])
        .match(/<p:subTnLst>[\s\S]*?<\/p:subTnLst>/g);
      assert.equal(after(fixture)?.length, 2);
      assert.deepEqual(after(sample), after(fixture));
      await reopenFromTree();
      await play();
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ dimColor: "#607890", nextClick: true, replay: true, sourceUnchanged: true, preservedAfterSave: true }));
      return;
    }
    if (mode === "--show-after-hide") {
      const show = editor.getByRole("dialog", { name: "幻灯片放映" });
      const stage = show.locator("#slideshowStage");
      const first = show.locator('[data-show-object="2"]');
      const second = show.locator('[data-show-object="3"]');
      const play = async index => {
        await editor.locator("#pages .thumb").nth(index).click();
        await editor.locator("#startSlideshow").click();
        await expect(first).toHaveCSS("visibility", "hidden");
        await stage.click({ position: { x: 5, y: 5 } });
      };
      await play(1);
      await expect(first).toHaveCSS("visibility", "visible");
      await expect(first).toHaveCSS("visibility", "hidden");
      await expect(second).toHaveCSS("visibility", "hidden");
      await stage.click({ position: { x: 5, y: 5 } });
      await expect(second).toBeVisible();
      await main.keyboard.press("Escape");
      await play(2);
      await expect(first).toBeVisible();
      await expect.poll(() => first.evaluate(node => node.getAnimations().length)).toBe(0);
      await expect(first).toBeVisible();
      await expect(second).toHaveCSS("visibility", "hidden");
      await stage.click({ position: { x: 5, y: 5 } });
      await expect(second).toBeVisible();
      await expect(first).toHaveCSS("visibility", "hidden");
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const slide = cli("get", "/slide[2]");
        const effect = slide.show_animations[0].effects[0];
        cli("set", "/slide[2]/animations", "--expect-version", String(slide.animation_version),
          "--order-version", String(cli("get").orderVersion), "--prop", "timingId=" + effect.timingId,
          "--prop", "durationMs=850");
        assert.equal(digest(), initial);
        const [saved] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
          editor.getByRole("button", { name: "保存", exact: true }).click(),
        ]);
        assert.ok(saved.ok(), await saved.text());
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const part = "ppt/slides/slide2.xml";
      const after = file => strFromU8(unzipSync(fs.readFileSync(file))[part]).match(/<p:subTnLst>[\s\S]*?<\/p:subTnLst>/)?.[0];
      assert.ok(after(fixture));
      assert.equal(after(sample), after(fixture));
      await reopenFromTree();
      await expect.poll(() => editor.locator("#canvas .sheet").evaluate(() =>
        state.deck.slides[1].show_animations[0].effects[0].durationMs)).toBe(850);
      await play(1);
      await expect(first).toBeVisible();
      await expect(first).toHaveCSS("visibility", "hidden");
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ hideAfterEnd: true, hideOnNextClick: true, preservedAfterSave: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--show-kiosk") {
      const canvas = editor.locator("#canvas .sheet");
      const { pages, target, type } = await canvas.evaluate(() => ({
        pages: state.deck.slides.map(slide => slide.id),
        target: state.deck.slides[1].show_animations[0].effects[0].target,
        type: state.deck.show_properties.showType,
      }));
      assert.equal(type, "kiosk");
      const start = editor.locator("#startSlideshow");
      const show = editor.getByRole("dialog", { name: "幻灯片放映" });
      const stage = show.locator("#slideshowStage");
      const current = show.locator("#slideshowFrame > .sheet").last();
      await start.click();
      await expect(current).toHaveAttribute("data-show-slide", pages[0]);
      await expect(show.locator("#previousShowSlide")).toBeHidden();
      await expect(show.locator("#nextShowSlide")).toBeHidden();
      await stage.click({ position: { x: 5, y: 5 } });
      await main.keyboard.press("ArrowRight");
      await expect(current).toHaveAttribute("data-show-slide", pages[0]);
      await expect(current).toHaveAttribute("data-show-slide", pages[1]);
      await expect(current.locator(`[data-show-object="${target}"]`)).toBeVisible();
      await expect(current).toHaveAttribute("data-show-slide", pages[2]);
      await expect(current).toHaveAttribute("data-show-slide", pages[0]);
      await main.keyboard.press("Escape");
      await expect(show).toBeHidden();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.locator("#editShowSettings").click();
      const settings = editor.getByRole("dialog", { name: "放映设置" });
      await settings.getByLabel("放映方式").selectOption("speaker");
      await settings.getByLabel("使用计时换页").uncheck();
      await settings.getByRole("button", { name: "应用", exact: true }).click();
      await expect(settings).toBeHidden();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toContainText("已保存");
      const baseline = unzipSync(fs.readFileSync(fixture));
      const written = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(baseline).sort(), Object.keys(written).sort());
      assert.deepEqual(Object.keys(baseline).filter(name => !Buffer.from(baseline[name]).equals(Buffer.from(written[name]))), ["ppt/presProps.xml"]);
      await reopenFromTree();
      await start.click();
      await expect(show.locator("#nextShowSlide")).toBeVisible();
      await main.keyboard.press("Escape");
      await expect(show).toBeHidden();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, kioskPlayback: true, changed: ["ppt/presProps.xml"], reopened: true }));
      return;
    }
    if (mode === "--show-linked-custom") {
      const canvas = editor.locator("#canvas .sheet");
      const [first, second, third] = await canvas.evaluate(() => state.deck.slides.map(slide => slide.id));
      const start = editor.locator("#startSlideshow");
      const show = editor.locator("#slideshow");
      const current = show.locator("#slideshowFrame > .sheet").last();
      const next = show.locator("#nextShowSlide");
      const run = async shouldReturn => {
        await start.click();
        await current.locator('[data-show-action="custom"]').press("Enter");
        await expect(current).toHaveAttribute("data-show-slide", third);
        await next.click();
        await expect(current).toHaveAttribute("data-show-slide", second);
        await next.click();
        if (shouldReturn) {
          await expect(current).toHaveAttribute("data-show-slide", first);
          await main.keyboard.press("Escape");
        }
        await expect(show).toBeHidden();
      };
      await run(true);
      await canvas.locator(".shape[data-object-id]").first().click();
      const actions = editor.locator("#showActionEditor");
      await actions.locator("summary").click();
      const form = actions.locator('form:not([data-hover-action-form])');
      await expect(form.locator('select[name="custom"]')).toHaveValue("0");
      await form.locator('[name="returnToCaller"]').uncheck();
      await form.getByRole("button", {name:"应用放映动作"}).click();
      await expect(editor.locator("#save")).toBeEnabled();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toContainText("已保存");
      await reopenFromTree();
      await run(false);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({linkedOrder:[third,second], callerRestored:true, editedReturnFlag:true, reopened:true}));
      return;
    }
    if (mode === "--show-hover-actions") {
      const show = editor.locator("#slideshow");
      const current = show.locator("#slideshowFrame > .sheet").last();
      const canvas = editor.locator("#canvas .sheet");
      const parts = await canvas.evaluate(() => state.deck.slides.map(slide => slide.id));
      const start = editor.locator("#startSlideshow");
      const first = editor.locator("#pages .thumb").first();
      const hover = async kind => {
        const target = current.locator(`[data-show-hover-action="${kind}"]`);
        await expect(target).toBeVisible();
        const box = await target.boundingBox();
        assert.ok(box);
        await main.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await expect(current).toHaveAttribute("data-show-slide", parts[2]);
        await main.keyboard.press("Escape");
        await expect(show).toBeHidden();
      };
      await start.click();
      await hover("last");
      await first.click();
      await canvas.locator(".shape[data-object-id]").first().click();
      const actions = editor.locator("#showActionEditor");
      await actions.locator("summary").click();
      const form = actions.locator("[data-hover-action-form]");
      await form.locator('select[name="action"]').selectOption("slide");
      await form.locator('select[name="target"]').selectOption(parts[2]);
      await form.getByRole("button", {name:"应用悬停动作"}).click();
      await expect(editor.locator("#save")).toBeEnabled();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toContainText("已保存");
      await reopenFromTree();
      await first.click();
      await start.click();
      await hover("slide");
      await first.click();
      await start.click();
      await current.locator('[data-show-action="next"]').press("Enter");
      await expect(current).toHaveAttribute("data-show-slide", parts[1]);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({hoverAction:true, clickActionPreserved:true, reopened:true}));
      return;
    }
    if (mode === "--chart-category-append") {
      const chart = editor.locator("#canvas .chart-object").first();
      await chart.click();
      const data = editor.locator("#chartEditor");
      const categories = data.getByLabel(/^类别 \d+$/);
      const count = await categories.count();
      assert.ok(count > 0);
      const numeric = await categories.last().getAttribute("type") === "number";
      const last = Number(await categories.last().inputValue());
      const labelAfter = numeric ? String(last + 2) : "新增月份";
      await data.getByRole("button", {name: "新增类别", exact: true}).click();
      await expect(categories).toHaveCount(count + 1);
      await editor.locator("#undo").click();
      await expect(categories).toHaveCount(count);
      await editor.locator("#redo").click();
      await expect(categories).toHaveCount(count + 1);
      const label = data.getByLabel(`类别 ${count + 1}`, {exact: true});
      const value = data.getByLabel(`系列 1 · 类别 ${count + 1}`, {exact: true});
      if (numeric) await expect(label).toHaveValue(String(last + 1));
      await label.fill(labelAfter);
      await value.fill("41");
      await data.getByRole("button", {name: "应用图表数据", exact: true}).click();
      await expect.poll(() => label.evaluate(() => state.deck.slides[0].shapes.find(shape => shape.chart)?.chart.data.categories.at(-1))).toBe(labelAfter);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await chart.click();
      await expect(label).toHaveValue(labelAfter);
      await expect(value).toHaveValue("41");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({rightPane: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true}));
      return;
    }
    if (mode === "--chart-visible-cells") {
      const chart = editor.locator("#canvas .chart-object");
      const cells = chart.locator("[data-series][data-value]");
      await expect(cells).toHaveCount(12);
      await chart.click();
      const styles = editor.locator("#chartStyleEditor");
      await styles.getByText("图表样式", { exact: true }).click();
      await styles.getByText("绘图区布局", { exact: true }).click();
      const setting = styles.getByLabel("仅绘制可见单元格", { exact: true });
      await expect(setting).toBeChecked();
      await setting.uncheck();
      await styles.getByRole("button", { name: "应用图表样式" }).click();
      await expect.poll(() => chart.evaluate(() => state.deck.slides[0].shapes.find(shape => shape.chart).chart.plotVisibleOnly)).toBe(false);
      await expect(cells).toHaveCount(12);
      assert.equal(digest(), initial);
      await editor.locator("#undo").click();
      await expect(setting).toBeChecked();
      await editor.locator("#redo").click();
      await expect(setting).not.toBeChecked();
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toContainText("已保存");
      const baseline = unzipSync(fs.readFileSync(fixture));
      const written = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(baseline).sort(), Object.keys(written).sort());
      const part = "ppt/charts/chart1.xml";
      assert.deepEqual(Object.keys(baseline).filter(name => !Buffer.from(baseline[name]).equals(Buffer.from(written[name]))), [part]);
      assert.equal(strFromU8(written[part]), strFromU8(baseline[part]).replace(
        '<c:plotVisOnly val="1"/>', '<c:plotVisOnly val="0"/>'));
      await reopenFromTree();
      await expect(cells).toHaveCount(12);
      assert.equal(await chart.evaluate(() => state.deck.slides[0].shapes.find(shape => shape.chart).chart.plotVisibleOnly), false);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, changed: [part], cachedPoints: 12, reopened: true }));
      return;
    }
    if (mode === "--template-chart-edit") {
      const canvas = editor.locator("#canvas .sheet");
      const { part, number, initialValue } = await canvas.evaluate(() => {
        const { slides, masters, layouts } = state.deck;
        const layout = layouts.find(({ id }) => id === slides[0].layout);
        const master = masters.find(({ id }) => id === layout.master);
        const owner = master.objects.some(({ is_chart }) => is_chart) ? master : layout;
        const shape = owner.scene.shapes.find(({ chart }) => chart);
        return { part: owner.id, number: objectNumber(shape.id), initialValue: shape.chart.data.series[0].values[0] };
      });
      const inherited = canvas.locator(`.template-scene[data-template="${part}"]`);
      const value = inherited.locator('[data-series="0"][data-category="0"]');
      await expect(value).toHaveAttribute("data-value", String(initialValue));
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "母版与版式" }).click();
      const template = editor.getByRole("dialog", { name: "母版与版式" });
      await template.locator("#templateTarget").selectOption(part);
      const frames = template.locator("#templateFrames");
      if (!await frames.evaluate(node => node.open)) await frames.locator("summary").click();
      await template.locator("#templateSlot").selectOption(`shape:${number}`);
      await template.getByRole("button", { name: "编辑图表", exact: true }).click();
      const chart = editor.getByRole("dialog", { name: "编辑模板图表" });
      await chart.getByLabel("系列 1 · 类别 1", { exact: true }).fill("12.5");
      await chart.getByRole("button", { name: "应用图表数据" }).click();
      await expect(value).toHaveAttribute("data-value", "12.5");
      await chart.getByText("图表样式", { exact: true }).click();
      await chart.getByLabel("图表标题", { exact: true }).fill("经营预算");
      await chart.getByRole("button", { name: "应用图表样式" }).click();
      await expect(inherited.locator("[data-chart-title]")).toHaveText("经营预算");
      await chart.getByRole("button", { name: "关闭", exact: true }).click();
      await template.locator("#cancelTemplate").click();
      assert.equal(digest(), initial);
      await editor.locator("#undo").click();
      await expect(inherited.locator("[data-chart-title]").filter({ hasText: "经营预算" })).toHaveCount(0);
      await expect(value).toHaveAttribute("data-value", "12.5");
      await editor.locator("#redo").click();
      await expect(inherited.locator("[data-chart-title]")).toHaveText("经营预算");
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toContainText("已保存");
      const baseline = unzipSync(fs.readFileSync(fixture));
      const written = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(baseline).sort(), Object.keys(written).sort());
      const updated = Object.keys(baseline).filter(name => !Buffer.from(baseline[name]).equals(Buffer.from(written[name])));
      assert.ok(updated.length === 2 && updated.some(name => /^ppt\/charts\/chart[^/]+\.xml$/.test(name))
        && updated.some(name => /^ppt\/embeddings\/[^/]+\.xlsx$/.test(name)), updated.join(", "));
      await reopenFromTree();
      await expect(inherited.locator("[data-chart-title]")).toHaveText("经营预算");
      await expect(value).toHaveAttribute("data-value", "12.5");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, part, updated, reopened: true }));
      return;
    }
    if (mode === "--template-charts") {
      const canvas = editor.locator("#canvas .sheet");
      const { original, destination, number } = await canvas.evaluate(() => {
        const { slides, masters, layouts } = state.deck;
        const layout = layouts.find(({ id }) => id === slides[0].layout);
        const master = masters.find(({ id }) => id === layout.master);
        const fromMaster = master.objects.find(({ is_chart }) => is_chart);
        const source = fromMaster ? master : layout;
        return {
          original: source.id,
          destination: (fromMaster ? layout : master).id,
          number: (fromMaster ?? source.objects.find(({ is_chart }) => is_chart)).object,
        };
      });
      const chart = part => canvas.locator(`.template-scene[data-template="${part}"] [data-series][data-value]`).first();
      await expect(chart(original)).toBeVisible();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      const open = () => editor.getByRole("button", { name: "母版与版式" }).click();
      await open();
      const dialog = editor.getByRole("dialog", { name: "母版与版式" });
      await dialog.locator("#templateTarget").selectOption(destination);
      await dialog.getByLabel("新增普通对象").selectOption("chart");
      await dialog.getByLabel("图表类型", { exact: true }).selectOption("bar");
      await dialog.getByRole("button", { name: "添加到模板" }).click();
      await expect(dialog.locator("#templateSlot")).toHaveValue(/^shape:/);
      await dialog.locator("#templateSlotX").fill("270");
      await dialog.locator("#templateSlotWidth").fill("290");
      await dialog.locator("#confirmTemplate").click();
      await expect(dialog).toBeHidden();
      await expect(chart(destination)).toBeVisible();

      await open();
      await dialog.locator("#templateTarget").selectOption(original);
      const frames = dialog.locator("#templateFrames");
      if (!await frames.evaluate(node => node.open)) await frames.locator("summary").click();
      await dialog.locator("#templateSlot").selectOption(`shape:${number}`);
      await dialog.locator("#removeTemplateObject").click();
      await expect(dialog.locator(`#templateSlot option[value="shape:${number}"]`)).toHaveCount(0);
      await dialog.locator("#cancelTemplate").click();
      await expect(chart(original)).toHaveCount(0);
      await editor.locator("#undo").click();
      await expect(chart(original)).toBeVisible();
      await editor.locator("#redo").click();
      await expect(chart(original)).toHaveCount(0);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toContainText("已保存");
      const xml = unzipSync(fs.readFileSync(sample));
      assert.doesNotMatch(strFromU8(xml[original]), /<c:chart\b/);
      assert.match(strFromU8(xml[destination]), /<c:chart\b/);
      assert.equal(Object.keys(xml).filter(name => name.startsWith("ppt/embeddings/")).length, 1);
      await reopenFromTree();
      await expect(chart(destination)).toBeVisible();
      await expect(chart(original)).toHaveCount(0);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, original, destination, reopened: true }));
      return;
    }
    if (mode === "--template-group-frame") {
      const canvas = editor.locator("#canvas .sheet");
      const member = canvas.locator('.template-scene [data-group="902"] .shape-geometry');
      const masterMember = canvas.locator('.template-scene [data-group="911"] .shape-geometry');
      const measure = object => object.evaluate(node => {
        const page = node.closest(".sheet").getBoundingClientRect();
        const { left, top, width, height } = node.getBoundingClientRect();
        return [(left - page.left) / page.width, (top - page.top) / page.height,
          width / page.width, height / page.height].map(value => Number(value.toFixed(4)));
      });
      const placement = () => measure(member);
      const previous = await placement();
      const beforeMaster = await measure(masterMember);
      const [part, master] = await canvas.evaluate(() => {
        const layout = state.deck.layouts.find(layout => layout.id === state.deck.slides[0].layout);
        return [layout.id, layout.master];
      });
      const readLines = () => canvas.evaluate((_, { part, master }) =>
        [[part, [904, 905]], [master, [914]]].flatMap(([name, ids]) => {
          const scene = [...state.deck.layouts, ...state.deck.masters].find(item => item.id === name).scene;
          const groups = groupScene(scene);
          const project = groups.projector();
          return ids.map(id => {
            const line = scene.shapes.find(shape => objectNumber(shape.id) === id);
            return projectShape(line, project(groups.parent(line))).endpoints;
          });
        }), { part, master });
      const closeTo = (a, b) => assert.ok(Math.abs(a - b) < 0.002, `${a} != ${b}`);
      const checkTranslation = (before, after, moveStart, delta) => {
        for (const [i, point] of before.entries()) closeTo(point + (i === (moveStart ? 0 : 2) ? delta : 0), after[i]);
      };
      const initialLines = await readLines();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "母版与版式" }).click();
      const dialog = editor.getByRole("dialog", { name: "母版与版式" });
      await dialog.locator("#templateTarget").selectOption(part);
      const frames = dialog.locator("#templateFrames");
      if (!await frames.evaluate(node => node.open)) await frames.locator("summary").click();
      await dialog.getByLabel("对象", { exact: true }).selectOption("group:902");
      await dialog.locator("#templateSlotX").fill("80");
      await dialog.locator("#templateSlotWidth").fill("180");
      await dialog.locator("#templateSlotRotation").fill("22");
      await dialog.getByLabel("水平翻转", { exact: true }).check();
      await dialog.getByRole("button", { name: "应用", exact: true }).click();
      await expect(dialog).toBeHidden();
      const changed = await placement();
      assert.notDeepEqual(changed, previous);
      const changedLines = await readLines();
      assert.notDeepEqual(changedLines[0].slice(0, 2), initialLines[0].slice(0, 2));
      await editor.locator("#undo").click();
      await expect.poll(placement).toEqual(previous);
      await expect.poll(readLines).toEqual(initialLines);
      await editor.locator("#redo").click();
      await expect.poll(placement).toEqual(changed);
      await expect.poll(readLines).toEqual(changedLines);
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const { layouts, masters } = cli("get").deck;
        const index = layouts.findIndex(layout => layout.id === part) + 1;
        const outerPath = `/slideLayout[${index}]/object[901]`;
        const outer = cli("get", outerPath);
        assert.equal(outer.is_group, true);
        const updated = cli("set", outerPath, "--expect-version", String(outer.version), "--prop", "x=120pt");
        await expect.poll(() => canvas.evaluate(() => state.rev)).toBe(updated.rev);
        assert.equal(cli("get", outerPath).bounds[0], 160);
        const translated = await readLines();
        checkTranslation(changedLines[0], translated[0], true, 160 - outer.bounds[0]);
        checkTranslation(changedLines[1], translated[1], false, 160 - outer.bounds[0]);
        const masterPath = `/slideMaster[${masters.findIndex(item => item.id === master) + 1}]/object[911]`;
        const original = cli("get", masterPath);
        assert.equal(original.is_group, true);
        const movedMaster = cli("set", masterPath, "--expect-version", String(original.version), "--prop", "rotation=12");
        await expect.poll(() => canvas.evaluate(() => state.rev)).toBe(movedMaster.rev);
        assert.equal(cli("get", masterPath).bounds[4], 12);
        const rotated = (await readLines())[2];
        assert.notDeepEqual(rotated.slice(0, 2), initialLines[2].slice(0, 2));
        rotated.slice(2).forEach((point, i) => closeTo(point, initialLines[2][i + 2]));
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const combined = await placement();
      const combinedLines = await readLines();
      assert.notDeepEqual(combined, changed);
      const changedMaster = await measure(masterMember);
      assert.notDeepEqual(changedMaster, beforeMaster);
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const xml = strFromU8(unzipSync(fs.readFileSync(sample))[part]);
      assert.match(xml, /<a:xfrm rot="1320000" flipH="1"><a:off x="1016000" y="1000000"\/><a:ext cx="2286000" cy="1500000"\/><a:chOff x="100000" y="200000"\/><a:chExt cx="1000000" cy="1000000"\/>/);
      assert.match(xml, /<a:xfrm><a:off x="180000" y="380000"\/><a:ext cx="400000" cy="360000"\/>/);
      assert.match(xml, /<a:stCxn id="903" idx="0"\/>/);
      assert.match(xml, /<a:stCxn id="906" idx="0"\/>/);
      assert.match(strFromU8(unzipSync(fs.readFileSync(sample))[master]), /<a:xfrm rot="720000">/);
      await reopenFromTree();
      await expect.poll(placement).toEqual(combined);
      await expect.poll(() => measure(masterMember)).toEqual(changedMaster);
      await expect.poll(readLines).toEqual(combinedLines);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ nestedGroup: 902, undo: true, redo: true, reopened: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--table-cell-picture-luminance" || mode === "--table-cell-office-picture") {
      const office = mode === "--table-cell-office-picture";
      const before = office ? unzipSync(fs.readFileSync(sample)) : null;
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const fill = scope => scope.locator("[data-cell-picture-fill]");
      const check = async (scope, expected = [115, 141, 166, 255], contrast = "0.5") => {
        const frame = fill(scope);
        if (office) {
          await expect(frame.locator("feComponentTransfer")).toHaveCount(0);
        } else {
          await expect(frame.locator("feComponentTransfer feFuncR")).toHaveCount(2);
          await expect(frame.locator("feComponentTransfer feFuncR").first()).toHaveAttribute("slope", "0.8");
          await expect(frame.locator("feComponentTransfer feFuncR").last()).toHaveAttribute("slope", contrast);
        }
        await expect.poll(() => frame.locator("img").evaluate(image => image.complete && image.naturalWidth)).toBe(8);
        await expect.poll(async () => {
          const png = await frame.screenshot();
          return frame.evaluate(async (_, { base64, expected }) => {
            const bytes = Uint8Array.from(atob(base64), byte => byte.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
            const { width, height } = bitmap;
            const context = new OffscreenCanvas(width, height).getContext("2d");
            context.drawImage(bitmap, 0, 0);
            bitmap.close();
            const samples = [];
            for (const x of [0.25, 0.5, 0.75]) {
              const rgba = context.getImageData(Math.floor(width * x), Math.floor(height / 2), 1, 1).data;
              samples.push(expected.map((value, index) => Math.abs(value - rgba[index]) <= 2
                ? value : rgba[index]));
            }
            return samples;
          }, { base64: png.toString("base64"), expected });
        }).toEqual(Array.from({ length: 3 }, () => expected));
      };
      const final = office ? [115, 141, 166, 255] : [70, 109, 147, 255];
      const finalContrast = office ? "0.5" : "0.75";
      try {
        await check(canvas);
        const table = "/slide[1]/table[1]";
        cli("set", table + "/cell[1,1]", "--prop", "cellPictureCrop=10,0,0,0",
          "--expect-version", String(cli("get", table).structure_version));
        await expect.poll(() => fill(canvas).locator("img").evaluate(node => parseFloat(node.style.width))).toBeGreaterThan(110);
        await check(canvas);
        if (!office) {
          await canvas.locator(".table-cell").click();
          const inspector = editor.locator("#tableEditor");
          await inspector.locator("summary").filter({ hasText: /^单元格填充$/ }).click();
          const appearance = inspector.getByRole("group", { name: "图片外观", exact: true });
          await expect(appearance.getByLabel("亮度 (%)", { exact: true })).toHaveValue("20");
          await expect(appearance.getByLabel("对比度 (%)", { exact: true })).toHaveValue("-50");
          await appearance.getByLabel("亮度 (%)", { exact: true }).fill("-20");
          await appearance.getByRole("button", { name: "应用图片外观" }).click();
          const changedBrightness = [89, 115, 141, 255];
          await check(canvas, changedBrightness);
          cli("set", table + "/cell[1,1]", "--prop", "cellPictureContrast=-25%",
            "--expect-version", String(cli("get", table).structure_version));
          await check(canvas, final, "0.75");
          await editor.locator("#undo").click();
          await check(canvas, changedBrightness);
          await editor.locator("#redo").click();
        }
        await check(editor.locator("#pages .thumb").first(), final, finalContrast);
        await editor.locator("#startSlideshow").click();
        const frame = editor.locator("#slideshowFrame");
        await check(frame, final, finalContrast);
        await frame.press("Escape");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const saved = unzipSync(fs.readFileSync(sample));
      const slide = "ppt/slides/slide1.xml";
      const xml = strFromU8(saved[slide]);
      if (office) {
        const blip = /<a:blip r:embed="rId900">[\s\S]*?<\/a:blip>/;
        assert.match(xml, blip);
        assert.equal(xml.match(blip)[0], strFromU8(before[slide]).match(blip)[0]);
        for (const part of ["ppt/slides/_rels/slide1.xml.rels", "ppt/media/table-luminance.png",
          "ppt/media/table-luminance-original.png"]) {
          assert.deepEqual(saved[part], before[part], part);
        }
      } else {
        assert.match(xml, /<a:lum bright="-20000" contrast="-25000"\/>/);
      }
      assert.match(xml, /<a:srcRect[^>]* l="10000"/);
      await reopenFromTree();
      await check(canvas, final, finalContrast);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, luminancePixels: true, officeOriginalPreserved: office, crop: true, thumbnail: true,
        slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--table-empty-paragraph") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const cell = editor.locator("#canvas .table-cell").filter({ hasText: "Start" });
      const lines = cell.locator("[data-text-paragraph]");
      const run = (n) => "/slide[1]/table[1]/cell[1,1]/paragraph[" + n + "]/run[1]";
      try {
        assert.equal(cli("get", run(2)).text, "");
        assert.equal(cli("get", run(2)).sizePt, 28);
        await lines.nth(1).dblclick();
        const field = lines.nth(1).locator("[data-inline-text]");
        await expect(field).toHaveText("");
        await expect(field).toHaveCSS("font-family", /Georgia/);
        await expect(field).toHaveCSS("font-weight", "700");
        await expect(field).toHaveCSS("font-style", "italic");
        await expect(field).toHaveCSS("color", "rgb(38, 76, 134)");
        await field.fill("Styled & new");
        await field.press("Enter");
        await expect(lines.nth(1)).toHaveText("Styled & new");
        await expect(lines.nth(0)).toHaveText("Start");
        await expect(lines.nth(2)).toHaveText("End");
        assert.equal(cli("get", run(2)).sizePt, 28);
        cli("set", run(4), "--prop", "text=Last paragraph",
          "--expect-version", String(cli("get", run(4)).version));
        await expect(lines.nth(3)).toHaveText("Last paragraph");
        await editor.locator("#undo").click();
        await expect(lines.nth(3)).toHaveText("");
        await editor.locator("#redo").click();
        await expect(lines.nth(3)).toHaveText("Last paragraph");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const xml = strFromU8(unzipSync(fs.readFileSync(sample))["ppt/slides/slide1.xml"]);
      const saved = xml.split("</a:p>").find(paragraph => paragraph.includes("Styled &amp; new"));
      const runProperties = saved?.match(/<a:rPr\b([^>]*)>/)?.[1] ?? "";
      for (const attribute of ['sz="2800"', 'b="1"', 'i="1"']) {
        assert.ok(runProperties.includes(attribute), runProperties);
      }
      await reopenFromTree();
      await expect(lines.nth(1)).toHaveText("Styled & new");
      await expect(lines.nth(1).locator("[data-editable-run]")).toHaveCSS("font-weight", "700");
      await expect(lines.nth(3)).toHaveText("Last paragraph");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, emptyParagraphTarget: true, inheritedStyle: true,
        cli: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--table-rotated-text-layout") {
      const canvas = editor.locator("#canvas");
      const cell = scope => scope.locator(".table-cell").filter({ hasText: "Start" });
      const layout = scope => cell(scope).evaluate(node => {
        const frame = node.querySelector(".shape-text");
        const groupRotation = new DOMMatrixReadOnly(getComputedStyle(node.parentElement).transform);
        const textRotation = new DOMMatrixReadOnly(getComputedStyle(frame).transform);
        const matrix = groupRotation.multiply(textRotation);
        const bounds = frame.getBoundingClientRect();
        const letters = frame.querySelector(".rich-label").getBoundingClientRect();
        const radians = Math.atan2(matrix.b, matrix.a);
        const dx = letters.x + letters.width / 2 - bounds.x - bounds.width / 2;
        const dy = letters.y + letters.height / 2 - bounds.y - bounds.height / 2;
        const blockOffset = -Math.sin(radians) * dx + Math.cos(radians) * dy;
        return {
          angle: Math.round(radians * 180 / Math.PI),
          anchor: getComputedStyle(frame).justifyContent.replace(/^(?:flow|flex)-/, ""),
          localWidth: Number.parseFloat(frame.style.width) * state.deck.width
            / (Number.parseFloat(node.style.height) * state.deck.height),
          localHeight: Number.parseFloat(frame.style.height) / Number.parseFloat(node.style.width),
          blockOffset,
        };
      });
      const check = async (scope, angle, anchor) => {
        await expect.poll(async () => {
          const result = await layout(scope);
          return [result.angle, result.anchor];
        }).toEqual([angle, anchor]);
        const { localWidth, localHeight } = await layout(scope);
        assert.ok(Math.abs(localWidth - 0.85) < 0.04, String(localWidth));
        assert.ok(Math.abs(localHeight - 0.92) < 0.04, String(localHeight));
      };
      await check(canvas, -60, "center");
      const center = (await layout(canvas)).blockOffset;
      await cell(canvas).click();
      await editor.getByRole("combobox", { name: "纵向对齐", exact: true }).selectOption("b");
      await check(canvas, -60, "end");
      assert.ok((await layout(canvas)).blockOffset - center > 8);
      await editor.getByRole("combobox", { name: "文字方向", exact: true }).selectOption("vert");
      await check(canvas, 120, "end");
      await check(editor.locator("#pages .thumb").first(), 120, "end");
      await editor.locator("#startSlideshow").click();
      await check(editor.locator("#slideshowFrame"), 120, "end");
      await editor.locator("#slideshowFrame").press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await check(canvas, 120, "end");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, rotatedTable: true, textRotation: true,
        alignment: true, asymmetricInsets: true, thumbnail: true, slideshow: true, reopened: true }));
      return;
    }
    if (mode === "--arrow-anchor-center") {
      const canvas = editor.locator("#canvas .sheet");
      const arrow = scope => scope.locator(".shape:has(.shape-text)").nth(2);
      const frame = scope => arrow(scope).locator(".shape-text");
      const checkCentered = async scope => {
        await expect(frame(scope)).toHaveAttribute("data-text-anchor-center", /.+/);
        await expect.poll(() => frame(scope).locator(".rich-label")
          .evaluate(label => Number.parseFloat(label.style.translate))).toBeLessThan(-2.5);
      };
      const pages = editor.locator("#pages .thumb");
      await pages.nth(1).click();
      await checkCentered(canvas);
      await checkCentered(pages.nth(1));
      await editor.locator("#startSlideshow").click();
      await checkCentered(editor.locator("#slideshowFrame"));
      await editor.locator("#slideshowFrame").press("Escape");
      await arrow(canvas).click();
      const toggle = editor.getByLabel("文字块水平居中", { exact: true });
      await expect(toggle).toBeChecked();
      await toggle.uncheck();
      await expect(frame(canvas)).not.toHaveAttribute("data-text-anchor-center", /.+/);
      await editor.locator("#undo").click();
      await checkCentered(canvas);
      await editor.locator("#redo").click();
      await expect(toggle).not.toBeChecked();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const after = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort());
      const changed = Object.keys(before).filter(part =>
        !Buffer.from(before[part]).equals(Buffer.from(after[part])));
      assert.deepEqual(changed, ["ppt/slides/slide2.xml"]);
      assert.equal((strFromU8(before[changed[0]]).match(/\sanchorCtr="1"/g) ?? []).length, 6);
      assert.equal((strFromU8(after[changed[0]]).match(/\sanchorCtr="1"/g) ?? []).length, 5);
      await reopenFromTree();
      await pages.nth(1).click();
      await expect(frame(canvas)).not.toHaveAttribute("data-text-anchor-center", /.+/);
      await arrow(canvas).click();
      await expect(toggle).not.toBeChecked();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, rightPane: true, thumbnail: true, slideshow: true,
        undoRedo: true, sourceUnchangedUntilSave: true, nativeBodyPropertyOnly: true, reopened: true }));
      return;
    }
    if (mode === "--rich-stacked-outline") {
      const canvas = editor.locator("#canvas .sheet");
      const check = async (scope, firstVertical) => {
        const ink = await stackedOutlineInk(scope);
        assert.equal(ink.length, 4);
        assert.ok(firstVertical ? ink[0].height > 2 * ink[0].width : ink[0].width > 2 * ink[0].height);
        for (const box of ink.slice(1))
          assert.ok(box.height > 2 * box.width, JSON.stringify(ink));
      };
      await check(canvas, false);
      const thumbnail = editor.locator("#pages .thumb").first().locator("canvas.text-outline[width]");
      await expect(thumbnail).toHaveCount(4);
      const thumbAxes = await thumbnail.evaluateAll(nodes => nodes.map(node => node.height > node.width));
      assert.deepEqual(thumbAxes, [false, true, true, true]);
      const reverse = canvas.locator(".shape-text").filter({hasText:"WXYZ"});
      const groupAngle = await reverse.evaluate(node => {
        const matrix = new DOMMatrix(getComputedStyle(node.closest(".shape")).transform);
        return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
      });
      assert.ok(Math.abs(groupAngle - 20) < 0.1, `group rotation ${groupAngle}`);
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshowFrame");
      await check(slideshow, false);
      await slideshow.press("Escape");
      await canvas.locator(".shape:has(.text-outline)").first().click();
      const orientation = editor.getByRole("combobox", {name:"文字方向", exact:true});
      await orientation.selectOption("wordArtVert");
      await expect.poll(async () => {
        const [first] = await stackedOutlineInk(canvas);
        return first.height > 2 * first.width;
      }).toBe(true);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const after = unzipSync(fs.readFileSync(sample));
      const changed = Object.keys(before).filter(part => !Buffer.from(before[part]).equals(Buffer.from(after[part])));
      assert.deepEqual(changed, ["ppt/slides/slide1.xml"]);
      const groupMarkup = zip => strFromU8(zip[changed[0]]).match(/<p:grpSp>.*?<\/p:grpSp>/s)?.[0];
      assert.ok(groupMarkup(before));
      assert.equal(groupMarkup(after), groupMarkup(before));
      const lineMarkup = zip => strFromU8(zip[changed[0]]).match(/<a:ln\b[^>]*>.*?<\/a:ln>/gs);
      assert.deepEqual(lineMarkup(after), lineMarkup(before));
      await reopenFromTree();
      await check(canvas, true);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({saved:sample, canvas:true, thumbnail:true, slideshow:true,
        groupAngle, sourceUnchangedUntilSave:true, originalOutlinePreserved:true, reopened:true}));
      return;
    }
    if (mode === "--rich-pattern-outline") {
      const canvas = editor.locator("#canvas .sheet");
      const outline = (scope, part) => scope.locator(`[data-text-outline-pattern="${part}"]`);
      await expect(outline(canvas, "pct50")).toBeVisible();
      await expect(outline(editor.locator("#pages"), "pct50").first()).toBeAttached();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshowFrame");
      await expect(outline(slideshow, "pct50")).toBeVisible();
      await slideshow.press("Escape");
      await canvas.locator(".shape:has(.text-outline)").first().click();
      const style = editor.locator("#runEditor details").last();
      await style.locator("summary").click();
      await expect(style.getByLabel("描边填充", {exact:true})).toHaveValue("pattern");
      await style.getByLabel("文字描边图案").selectOption("ltHorz");
      await style.getByLabel("描边图案前景色").fill("#22aa66");
      await style.getByRole("button", {name:"应用文字样式"}).click();
      await expect(outline(canvas, "ltHorz")).toBeVisible();
      await editor.locator("#undo").click();
      await expect(outline(canvas, "pct50")).toBeVisible();
      await editor.locator("#redo").click();
      await expect(outline(canvas, "ltHorz")).toBeVisible();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const source = unzipSync(fs.readFileSync(fixture));
      const saved = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(source).sort(), Object.keys(saved).sort());
      const changed = Object.keys(source).filter(part =>
        !Buffer.from(source[part]).equals(Buffer.from(saved[part])));
      assert.deepEqual(changed, ["ppt/slides/slide1.xml"]);
      const xml = strFromU8(saved[changed[0]]);
      assert.match(xml, /<a:pattFill prst="ltHorz">.*?val="22AA66"/s);
      assert.match(xml, /val="006060"/);
      await reopenFromTree();
      await expect(outline(canvas, "ltHorz")).toBeVisible();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({saved:sample, rightPane:true, thumbnail:true, slideshow:true,
        undoRedo:true, sourceUnchangedUntilSave:true, reopened:true}));
      return;
    }
    if (mode === "--text-overflow") {
      const canvas = editor.locator("#canvas .sheet");
      const frame = scope => scope.locator(".shape-text").first();
      const verify = async (scope, vertical, horizontal) => {
        await expect(frame(scope)).toHaveAttribute("data-text-overflow-vertical", vertical);
        await expect(frame(scope)).toHaveAttribute("data-text-overflow-horizontal", horizontal);
        await expect(frame(scope).locator("[data-text-overflow-ellipsis]")).toHaveCount(vertical === "ellipsis" ? 1 : 0);
        assert.ok(await frame(scope).locator(".rich-label").evaluate(node => node.textContent.includes("OPQRSTUVWXYZ")));
      };
      await verify(canvas, "ellipsis", "overflow");
      await verify(editor.locator("#pages .thumb").first(), "ellipsis", "overflow");
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshowFrame");
      await verify(slideshow, "ellipsis", "overflow");
      await slideshow.press("Escape");
      await frame(canvas).locator("..").click();
      const vertical = editor.getByLabel("纵向文字溢出");
      await expect(vertical).toHaveValue("ellipsis");
      await vertical.selectOption("clip");
      await verify(canvas, "clip", "overflow");
      const horizontal = editor.getByLabel("横向文字溢出");
      await horizontal.selectOption("clip");
      await verify(canvas, "clip", "clip");
      await editor.locator("#undo").click();
      await verify(canvas, "clip", "overflow");
      await editor.locator("#redo").click();
      await verify(canvas, "clip", "clip");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const source = unzipSync(fs.readFileSync(fixture));
      const saved = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(source).sort(), Object.keys(saved).sort());
      const changed = Object.keys(source).filter(part =>
        !Buffer.from(source[part]).equals(Buffer.from(saved[part])));
      assert.deepEqual(changed, ["ppt/slides/slide1.xml"]);
      assert.equal(strFromU8(saved[changed[0]]), strFromU8(source[changed[0]])
        .replace('vertOverflow="ellipsis" horzOverflow="overflow"', 'vertOverflow="clip" horzOverflow="clip"'));
      await reopenFromTree();
      await verify(canvas, "clip", "clip");
      await frame(canvas).locator("..").click();
      await expect(vertical).toHaveValue("clip");
      await expect(horizontal).toHaveValue("clip");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({saved: sample, rightPane: true, thumbnail: true, slideshow: true,
        undoRedo: true, sourceUnchangedUntilSave: true, nativeBodyPropertiesOnly: true, reopened: true}));
      return;
    }
    if (mode === "--text-edge-paragraph-spacing") {
      const canvas = editor.locator("#canvas .sheet");
      const shape = scope => scope.locator(".shape:has(.shape-text)").first();
      const frame = scope => shape(scope).locator(".shape-text");
      const checkEdges = async (scope, enabled) => {
        const box = frame(scope);
        if (enabled) await expect(box).toHaveAttribute("data-text-edge-paragraph-spacing", "");
        else await expect(box).not.toHaveAttribute("data-text-edge-paragraph-spacing");
        const value = await box.locator(".rich-label > div").evaluateAll(paragraphs => ({
          first: parseFloat(getComputedStyle(paragraphs[0]).paddingBlockStart),
          last: parseFloat(getComputedStyle(paragraphs.at(-1)).paddingBlockEnd),
          interior: parseFloat(getComputedStyle(paragraphs[0]).paddingBlockEnd),
        }));
        assert.equal(value.first > 0, enabled);
        assert.equal(value.last > 0, enabled);
        assert.ok(value.interior > 0);
      };
      const pages = editor.locator("#pages .thumb");
      await pages.nth(1).click();
      await checkEdges(canvas, true);
      await checkEdges(pages.nth(1), true);
      await editor.locator("#startSlideshow").click();
      await checkEdges(editor.locator("#slideshowFrame"), true);
      await editor.locator("#slideshowFrame").press("Escape");
      await shape(canvas).click();
      const toggle = editor.getByLabel("保留首尾段落间距", { exact: true });
      await expect(toggle).toBeChecked();
      await toggle.uncheck();
      await checkEdges(canvas, false);
      await editor.locator("#undo").click();
      await checkEdges(canvas, true);
      await editor.locator("#redo").click();
      await checkEdges(canvas, false);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const after = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort());
      const changed = Object.keys(before).filter(part =>
        !Buffer.from(before[part]).equals(Buffer.from(after[part])));
      assert.deepEqual(changed, ["ppt/slides/slide2.xml"]);
      assert.equal((strFromU8(before[changed[0]]).match(/\sspcFirstLastPara="1"/g) ?? []).length, 6);
      assert.equal((strFromU8(after[changed[0]]).match(/\sspcFirstLastPara="1"/g) ?? []).length, 5);
      await reopenFromTree();
      await pages.nth(1).click();
      await checkEdges(canvas, false);
      await shape(canvas).click();
      await expect(toggle).not.toBeChecked();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, rightPane: true, thumbnail: true, slideshow: true,
        undoRedo: true, sourceUnchangedUntilSave: true, nativeBodyPropertyOnly: true, reopened: true }));
      return;
    }
    if (mode === "--chart-area-typography") {
      const canvas = editor.locator("#canvas");
      const labels = ["[data-chart-value-tick]", "[data-chart-category-label]", "[data-chart-area-legend]"];
      const sizes = async scope => Promise.all(labels.map(selector => scope.locator(selector).first()
        .evaluate(label => Number(label.getAttribute("font-size")))));
      const first = canvas.locator(labels[0]).first();
      await expect(first).toBeAttached();
      const expected = await first.evaluate(label => {
        const { width, height } = label.ownerSVGElement.viewBox.baseVal;
        return 20 * Math.min(width / 866, height / 506);
      });
      const assertSizes = async (scope, wanted) => {
        const actual = await sizes(scope);
        assert.ok(actual.every(size => Math.abs(size - wanted) < 0.01), `${actual} != ${wanted}`);
      };
      for (const index of [0, 1, 2]) {
        await editor.locator("#pages .thumb").nth(index).click();
        await assertSizes(canvas, expected);
      }
      await editor.locator("#startSlideshow").click();
      await assertSizes(editor.getByRole("dialog", { name: "幻灯片放映" }), expected);
      await editor.locator("#slideshow").press("Escape");
      await editor.locator("#pages .thumb").first().click();
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const target = "/slide[1]/chart[1]";
        const version = cli("get", target).chart.styleVersion;
        cli("set", target, "--expect-version", String(version), "--prop", "valueAxisFont=18pt",
          "--prop", "categoryAxisFont=18pt", "--prop", "legend.font=18pt");
        await expect(first).toHaveAttribute("font-size", "24");
        await assertSizes(canvas, 24);
        await editor.locator("#undo").click();
        await expect.poll(async () => Math.abs((await sizes(canvas))[0] - expected)).toBeLessThan(0.01);
        await assertSizes(canvas, expected);
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ areaKinds: 3, defaultFont: expected, explicitFont: 24, sourceUnchanged: true }));
      return;
    }
    if (mode === "--table-cell-inherited-picture-layout") {
      const canvas = editor.locator("#canvas");
      const frames = canvas.locator("[data-cell-picture-fill]");
      const inspector = editor.locator("#tableEditor");
      const go = () => editor.locator("#pages .thumb").nth(1).click();
      await go();
      await expect(frames).toHaveCount(2);
      await canvas.getByRole("button", {name: "第二格", exact: true}).press("F2");
      await inspector.locator("summary").filter({hasText: /^单元格填充$/}).click();
      await expect(inspector.getByRole("button", {name: "恢复继承的填充", exact: true})).toHaveCount(0);
      const appearance = inspector.getByRole("group", {name: "图片外观"});
      await expect(appearance.getByLabel("亮度 (%)", {exact: true})).toHaveValue("0");
      await appearance.getByLabel("对比度 (%)", {exact: true}).fill("-25");
      await appearance.getByRole("button", {name: "应用图片外观", exact: true}).click();
      const stroke = frames.nth(1).locator("feComponentTransfer feFuncR");
      await expect(stroke).toHaveAttribute("slope", "0.75");
      await editor.locator("#undo").click();
      await expect(stroke).toHaveCount(0);
      await editor.locator("#redo").click();
      await expect(stroke).toHaveAttribute("slope", "0.75");
      const layoutTitle = inspector.locator("summary").filter({hasText: /^单元格填充$/});
      if (!(await layoutTitle.evaluate(node => node.parentElement.open))) await layoutTitle.click();
      const layout = inspector.getByRole("group", {name: "图片布局"});
      const field = layout.getByLabel("裁切右侧 (%)", {exact: true});
      await expect(field).toHaveValue("0");
      await field.fill("22");
      const second = frames.nth(1).locator("img");
      const priorAsset = await second.getAttribute("data-asset");
      const [response] = await Promise.all([
        main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
        layout.getByRole("button", {name: "应用图片布局", exact: true}).click(),
      ]);
      assert.ok(response.ok(), await response.text());
      const verify = async () => {
        await expect(frames).toHaveCount(2);
        await expect(second).toHaveAttribute("data-asset", priorAsset);
        await expect(stroke).toHaveAttribute("slope", "0.75");
        await expect.poll(() => second.evaluate(img => img.naturalWidth)).toBe(16);
        const width = await second.evaluate(img => parseFloat(img.style.width));
        assert.ok(Math.abs(width - 100 / 0.78) < 0.01);
        assert.equal(await frames.first().evaluate(node => node.style.left), "17%");
      };
      await verify();
      await expect(inspector.getByRole("button", {name: "恢复继承的填充", exact: true})).toBeVisible();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await go();
      await verify();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({rightPane: true, editedThemePicture: true, neighborPreserved: true, reopened: true}));
      return;
    }
    if (["--background-picture-replacement-color", "--background-picture-alpha-replacement"].includes(mode)) {
      const alpha = mode === "--background-picture-alpha-replacement";
      const picture = root => root.locator(alpha ? ".slide-background-picture .picture-filtered-raster" : ".slide-background-picture feColorMatrix").first();
      const inspect = root => alpha ? picture(root).evaluate(node => {
        const context = node.getContext("2d");
        const middle = node.height >> 1;
        const first = context.getImageData(node.width >> 3, middle, 1, 1).data;
        const last = context.getImageData(Math.floor(node.width * 7 / 8), middle, 1, 1).data;
        return [first[3], ...last];
      }) : picture(root).getAttribute("values");
      const canvas = editor.locator("#canvas .sheet");
      const tile = editor.locator("#pages .thumb").first();
      const slideshow = editor.locator("#slideshowFrame .sheet");
      const sourceFilter = await inspect(canvas);
      assert.ok(sourceFilter);
      if (alpha) assert.deepEqual(sourceFilter, [102, 0, 0, 0, 102]);
      await expect.poll(() => inspect(tile)).toEqual(sourceFilter);
      await editor.locator("#startSlideshow").click();
      await expect.poll(() => inspect(slideshow)).toEqual(sourceFilter);
      await main.keyboard.press("Escape");
      await editor.getByRole("button", {name: "设计", exact: true}).click();
      await editor.locator("#editPageBackground").click();
      const control = editor.getByLabel(alpha ? "替换不透明度 (%)" : "替换颜色", {exact: true});
      await expect(control).toHaveValue(alpha ? "40" : "#ab6d39");
      await control.fill(alpha ? "65" : "#36b299");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(() => inspect(canvas)).not.toEqual(sourceFilter);
      const edited = await inspect(canvas);
      if (alpha) assert.deepEqual(edited, [166, 0, 0, 0, 166]);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect.poll(() => inspect(canvas)).toEqual(edited);
      const xml = strFromU8(unzipSync(fs.readFileSync(sample))["ppt/slides/slide1.xml"]);
      assert.match(xml, alpha
        ? /<a:alphaModFix amt="60000"\/><a:alphaRepl a="65000"\/><a:alphaModFix amt="60000"\/>/
        : /<a:clrRepl><a:srgbClr val="36B299">/);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({rightPane: true, thumbnail: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true}));
      return;
    }
    if (mode === "--background-picture-color-key") {
      const layer = editor.locator("#canvas .slide-background-picture .picture-filtered-raster");
      const alpha = () => layer.evaluate(node => {
        const ctx = node.getContext("2d");
        return [1 / 6, 1 / 2, 5 / 6].map(position =>
          ctx.getImageData(Math.floor(node.width * position), node.height >> 1, 1, 1).data[3]);
      });
      await expect.poll(alpha).toEqual([255, 0, 128]);
      await editor.getByRole("button", {name: "设计", exact: true}).click();
      await editor.locator("#editPageBackground").click();
      const key = editor.getByLabel("透明色（RGB）", {exact: true});
      await expect(key).toHaveValue("#00A000");
      await key.fill("#ff0000");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(alpha).toEqual([0, 255, 128]);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect.poll(alpha).toEqual([0, 255, 128]);
      const parts = unzipSync(fs.readFileSync(sample));
      assert.match(strFromU8(parts["ppt/slides/slide1.xml"]), /<a:clrChange><a:clrFrom><a:srgbClr val="FF0000"\/><\/a:clrFrom>/);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({rightPane: true, keyedAlpha: true, sourceUnchangedUntilSave: true, reopened: true}));
      return;
    }
    if (["--table-cell-picture", "--table-cell-picture-insert", "--table-cell-picture-layout"].includes(mode)) {
      const canvas = editor.locator("#canvas");
      const frames = canvas.locator("[data-cell-picture-fill]");
      const inspector = editor.locator("#tableEditor");
      const opened = async () => {
        await expect(canvas.locator(".sheet")).toBeVisible({timeout: 15000});
        await expect(frames).toHaveCount(2);
        await expect.poll(() => frames.locator("img").evaluateAll(images =>
          images.every(image => image.complete && image.naturalWidth === 16))).toBe(true);
        assert.equal(await frames.first().evaluate(node => node.style.left),
          mode === "--table-cell-picture-layout" ? "14%" : "12.5%");
        const tiled = frames.nth(1).locator("canvas.picture-tile-pattern");
        await expect.poll(() => tiled.evaluate(tile => tile.getContext("2d").getImageData(0, 0, 1, 1).data[3])).toBe(255);
      };
      try {
        await opened();
      } catch (error) {
        const context = await canvas.evaluate(() => ({
          page, warnings: state.deck.warnings,
          pictures: state.deck.slides[page]?.tables.flatMap(table =>
            table.rows.flat().map(shape => !!shape.cell.fill_picture)),
        })).catch(() => ({}));
        throw new Error(JSON.stringify({context, runtimeErrors}), {cause: error});
      }
      await canvas.getByRole("button", {name: "原始", exact: true}).press("F2");
      await inspector.locator("summary").filter({hasText: /^单元格填充$/}).click();
      await expect(inspector.getByLabel("单元格填充类型", {exact: true})).toHaveValue("picture");
      if (mode === "--table-cell-picture-layout") {
        const layout = inspector.getByRole("group", {name: "图片布局"});
        const crop = layout.getByLabel("裁切左侧 (%)", {exact: true});
        const inset = layout.getByLabel("留白左侧 (%)", {exact: true});
        await expect(crop).toHaveValue("30");
        await expect(inset).toHaveValue("14");
        await crop.fill("35");
        await inset.fill("18");
        const [response] = await Promise.all([
          main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
          layout.getByRole("button", {name: "应用图片布局", exact: true}).click(),
        ]);
        assert.ok(response.ok(), await response.text());
        const check = async () => {
          await expect(frames).toHaveCount(2);
          assert.equal(await frames.first().evaluate(node => node.style.left), "18%");
          const sourceWidth = await frames.first().locator("img").evaluate(node => parseFloat(node.style.width));
          assert.ok(Math.abs(sourceWidth - 100 / (1 - 0.35 - 0.125)) < 0.01);
          await expect(frames.nth(1).locator("canvas.picture-tile-pattern")).toHaveCount(1);
        };
        await check();
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        await reopenFromTree();
        await check();
        assert.deepEqual(runtimeErrors, []);
        console.log(JSON.stringify({rightPane: true, editedCrop: true, editedInset: true, neighborPreserved: true, reopened: true}));
        return;
      }
      if (mode === "--table-cell-picture-insert") {
        const buffer = Buffer.from(await canvas.evaluate(() => {
          const image = document.createElement("canvas");
          image.width = 20;
          image.height = 14;
          const ctx = image.getContext("2d");
          ctx.fillStyle = "#5D2EA0";
          ctx.fillRect(0, 0, image.width, image.height);
          return image.toDataURL("image/png").split(",")[1];
        }), "base64");
        await expect(inspector.getByRole("button", {name: "替换填充图片", exact: true})).toBeVisible();
        const [upload] = await Promise.all([
          main.waitForResponse(res => res.url().endsWith("/cell/picture") && res.request().method() === "POST"),
          inspector.getByLabel("单元格图片文件", {exact: true}).setInputFiles({
            name: "单元格填充.png", mimeType: "image/png", buffer,
          }),
        ]);
        assert.ok(upload.ok(), await upload.text());
        const check = async () => {
          await expect(frames).toHaveCount(2);
          await expect.poll(() => frames.locator("img").evaluateAll(images =>
            images.map(image => image.naturalWidth))).toEqual([20, 16]);
          assert.equal(await frames.first().evaluate(node => node.style.left), "0%");
        };
        await check();
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        await reopenFromTree();
        await check();
        assert.deepEqual(runtimeErrors, []);
        console.log(JSON.stringify({rightPane: true, inserted: true, neighborPreserved: true, sourceUnchangedUntilSave: true, reopened: true}));
        return;
      }
      await inspector.locator("summary").filter({hasText: /^边线样式$/}).click();
      await inspector.getByLabel("单元格边线", {exact: true}).selectOption("left");
      await inspector.getByLabel("边线实色", {exact: true}).fill("#407186");
      const [response] = await Promise.all([
        main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
        inspector.getByRole("button", {name: "应用实色", exact: true}).click(),
      ]);
      assert.ok(response.ok(), await response.text());
      await opened();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await opened();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({rightPane: true, crop: true, tile: true, sourceUnchangedUntilSave: true, reopened: true}));
      return;
    }
    if (mode === "--table-cell-fill") {
      const inspector = editor.locator("#tableEditor");
      const canvas = editor.locator("#canvas");
      const open = async () => {
        await canvas.getByRole("button", {name: "原始", exact: true}).press("F2");
        const summary = inspector.locator("summary").filter({hasText: /^单元格填充$/});
        if (!await summary.evaluate(node => node.parentElement.open)) await summary.click();
      };
      await open();
      const type = inspector.getByLabel("单元格填充类型", {exact: true});
      const opacity = inspector.getByLabel("单元格填充不透明度 (%)", {exact: true});
      await expect(opacity).toHaveValue("60");
      const [response] = await Promise.all([
        main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
        type.selectOption("pattern"),
      ]);
      assert.ok(response.ok(), await response.text());
      await expect(type).toHaveValue("pattern");
      await expect(canvas.locator("canvas[data-cell-fill]")).toHaveCount(1);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await open();
      await expect(type).toHaveValue("pattern");
      await expect(inspector.getByLabel("单元格填充图案", {exact: true})).toHaveValue("pct25");
      await expect(canvas.locator("canvas[data-cell-fill]")).toHaveCount(1);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({rightPane: true, themeFill: true, editedPattern: true, reopened: true}));
      return;
    }
    if (["--table-border-gradient-convert", "--table-border-paint", "--table-border-stroke"].includes(mode)) {
      const cell = editor.locator("#canvas").getByRole("button", { name: "原始", exact: true });
      const inspector = editor.locator("#tableEditor");
      const side = inspector.getByLabel("单元格边线", { exact: true });
      const open = async () => {
        await cell.press("F2");
        const summary = inspector.getByText("边线样式", { exact: true });
        if (!await summary.evaluate(node => node.parentElement.open)) await summary.click();
        await side.selectOption("right");
      };
      await open();
      if (mode === "--table-border-stroke") {
        const width = inspector.getByLabel("边线线宽（pt）", {exact: true});
        const line = inspector.getByLabel("边线线型", {exact: true});
        const color = inspector.getByLabel("边线实色", {exact: true});
        await expect(width).toHaveValue("4.5");
        await expect(line).toHaveValue("custom");
        await expect(color).toHaveValue("#7c5bba");
        await width.fill("7.5");
        const [response] = await Promise.all([
          main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
          inspector.getByRole("button", {name: "应用线型", exact: true}).click(),
        ]);
        assert.ok(response.ok(), await response.text());
        await expect(line).toHaveValue("custom");
        await expect(color).toHaveValue("#7c5bba");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        await reopenFromTree();
        await open();
        await expect(width).toHaveValue("7.5");
        await expect(line).toHaveValue("custom");
        await expect(color).toHaveValue("#7c5bba");
        assert.deepEqual(runtimeErrors, []);
        console.log(JSON.stringify({rightPane: true, inheritedWidth: true, customDashPreserved: true, reopened: true}));
        return;
      }
      if (mode === "--table-border-paint") {
        const color = inspector.getByLabel("边线实色", {exact: true});
        const opacity = inspector.getByLabel("边线实色不透明度 (%)", {exact: true});
        const click = async name => {
          const [result] = await Promise.all([
            main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
            inspector.getByRole("button", {name, exact: true}).click(),
          ]);
          assert.ok(result.ok(), await result.text());
        };
        await expect(color).toHaveValue("#884400");
        await click("隐藏本格边线");
        await expect(inspector.getByRole("button", {name: "隐藏本格边线", exact: true})).toHaveCount(0);
        await click("恢复继承");
        await expect(color).toHaveValue("#884400");
        await color.fill("#26858c");
        await opacity.fill("65");
        await click("应用实色");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        await reopenFromTree();
        await open();
        await expect(color).toHaveValue("#26858c");
        await expect(opacity).toHaveValue("65");
        assert.deepEqual(runtimeErrors, []);
        console.log(JSON.stringify({rightPane: true, hidden: true, inherited: true, recolored: true, reopened: true}));
        return;
      }
      const [response] = await Promise.all([
        main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
        inspector.getByRole("button", { name: "改为渐变", exact: true }).click(),
      ]);
      assert.ok(response.ok(), await response.text());
      const color = inspector.getByLabel("边线色标 1颜色", { exact: true });
      await expect(color).toHaveValue("#884400");
      await side.selectOption("diagonalUp");
      const [added] = await Promise.all([
        main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
        inspector.getByRole("button", { name: "添加渐变", exact: true }).click(),
      ]);
      assert.ok(added.ok(), await added.text());
      await expect(color).toHaveValue("#b7c6d8");
      await expect(editor.locator("#canvas canvas.table-border-gradient")).toHaveCount(4);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await open();
      await expect(color).toHaveValue("#884400");
      await side.selectOption("diagonalUp");
      await expect(color).toHaveValue("#b7c6d8");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, inheritedGradientCreated: true, newEdgeCreated: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--table-fixed-gradient" || mode === "--table-border-gradient-edit") {
      const check = async container => {
        const edges = container.locator("canvas.table-border-gradient");
        await expect(edges).toHaveCount(2);
        const [fixed, rotating] = await edges.evaluateAll(canvases => canvases
          .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
          .map(canvas => {
            const context = canvas.getContext("2d");
            const redAt = fraction => context.getImageData(Math.floor(canvas.width * fraction),
              Math.floor(canvas.height / 2), 1, 1).data[0];
            return Math.abs(redAt(0.2) - redAt(0.8));
          }));
        assert.ok(fixed <= 2 && rotating > 60, JSON.stringify({ fixed, rotating }));
        return { fixed, rotating };
      };
      const canvas = editor.locator("#canvas");
      const pages = editor.locator("#pages .thumb");
      const samples = [];
      for (const index of [0, 1]) {
        await pages.nth(index).click();
        samples.push(await check(canvas));
        await check(pages.nth(index));
        await editor.locator("#startSlideshow").click();
        await check(editor.locator("#slideshowFrame"));
        await main.keyboard.press("Escape");
      }
      if (mode === "--table-border-gradient-edit") {
        const firstCell = canvas.getByRole("button", { name: "原始", exact: true });
        await firstCell.press("F2");
        const inspector = editor.locator("#tableEditor");
        await inspector.getByText("边线样式", { exact: true }).click();
        await inspector.getByLabel("单元格边线", { exact: true }).selectOption("top");
        const color = inspector.getByLabel("边线色标 1颜色", { exact: true });
        await expect(color).toHaveValue("#34a26f");
        const [response] = await Promise.all([
          main.waitForResponse(res => res.request().postDataJSON()?.op === "tableLayout"),
          color.fill("#bf4521"),
        ]);
        assert.ok(response.ok(), await response.text());
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        await reopenFromTree();
        await pages.nth(1).click();
        await firstCell.press("F2");
        const summary = inspector.getByText("边线样式", { exact: true });
        const expanded = await summary.evaluate(node => node.parentElement.open);
        if (!expanded) await summary.click();
        await inspector.getByLabel("单元格边线", { exact: true }).selectOption("top");
        await expect(color).toHaveValue("#bf4521");
        assert.deepEqual(runtimeErrors, []);
        console.log(JSON.stringify({ rightPane: true, gradientEdited: true, sourceUnchangedUntilSave: true, reopened: true }));
        return;
      }
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, samples, slideshow: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--background-reflection") {
      const second = editor.locator("#pages .thumb").nth(1);
      await second.click();
      const selector = ".slide-background-reflection";
      const reflected = editor.locator("#canvas " + selector);
      await expect(reflected).toHaveCount(1);
      await expect(second.locator(selector)).toHaveCount(1);
      const mask = () => reflected.evaluate(node => node.style.maskImage);
      const original = await mask();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.locator("#editPageBackground").click();
      await expect(editor.locator("#templateReflectionStartOpacity")).toHaveValue("100");
      await editor.locator("#templateReflectionStartOpacity").fill("45");
      await editor.locator("#templateReflectionFadeAngle").fill("135");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(mask).toContain("225deg");
      await expect.poll(mask).toContain("0.45");
      const adjusted = await mask();
      await editor.locator("#undo").click();
      await expect.poll(mask).toBe(original);
      await editor.locator("#redo").click();
      await expect.poll(mask).toBe(adjusted);
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame " + selector)).toHaveCount(1);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const parts = unzipSync(fs.readFileSync(sample));
      const matches = Object.entries(parts).filter(([name, bytes]) => name.startsWith("ppt/slides/") &&
        /<a:reflection\b[^>]*stA="45000"[^>]*fadeDir="8100000"[^>]*sy="-100000"/s.test(strFromU8(bytes)));
      assert.equal(matches.length, 1);
      await reopenFromTree();
      await editor.locator("#pages .thumb").nth(1).click();
      await expect.poll(mask).toBe(adjusted);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, reflection: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--shape-picture-fixed") {
      const canvas = editor.locator("#canvas .sheet");
      const contents = root => root.locator("[data-shape-picture-fill]");
      const check = async root => {
        const fills = contents(root);
        await expect(fills).toHaveCount(8);
        await expect(fills.locator(".picture-tile-pattern[data-ready='true']")).toHaveCount(4);
        const orientation = await fills.evaluateAll(nodes => nodes.map(node => {
          const transform = element => new DOMMatrix(getComputedStyle(element).transform);
          const world = transform(node.closest(".shape")).multiply(transform(node)).multiply(transform(node.firstElementChild));
          return [node.dataset.shapePictureFill, Math.abs(world.b)];
        }));
        for (const [index, [mode, sine]] of orientation.entries()) {
          assert.equal(mode, index % 2 ? "shape" : "slide");
          assert.ok(index % 2 ? sine > 0.5 : sine < 0.001);
        }
      };
      await check(canvas);
      await check(editor.locator("#pages .thumb").first());
      await editor.locator("#startSlideshow").click();
      await check(editor.locator("#slideshowFrame .sheet"));
      await main.keyboard.press("Escape");
      const listButton = editor.locator("#showObjects");
      if (!(await listButton.isVisible())) await editor.getByRole("button", {name: "对象", exact: true}).click();
      await listButton.click();
      await editor.locator("#objectList").getByRole("button", {name: /shape-1-0/}).dblclick();
      await editor.getByRole("textbox", {name: "对象名称"}).fill("固定裁切纹理");
      await editor.locator("#slideNameForm button[type=submit]").click();
      await expect(canvas.getByRole("button", {name: "固定裁切纹理", exact: true})).toBeVisible();
      assert.equal(digest(), initial);
      const paintXml = file => strFromU8(unzipSync(fs.readFileSync(file))["ppt/slides/slide1.xml"])
        .match(/<a:blipFill\b[^>]*>[\s\S]*?<\/a:blipFill>/g);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      assert.equal(paintXml(fixture).length, 8);
      assert.deepEqual(paintXml(sample), paintXml(fixture));
      await reopenFromTree();
      await check(canvas);
      await expect(canvas.getByRole("button", {name: "固定裁切纹理", exact: true})).toBeVisible();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({pictureFill: true, canvas: true, thumbnail: true, slideshow: true, originalPaintXml: true, reopened: true}));
      return;
    }
    if (mode === "--diagonal-circular-gradient") {
      const nativeShape = () => {
        const xml = strFromU8(unzipSync(fs.readFileSync(sample))["ppt/slides/slide1.xml"]);
        return [...xml.matchAll(/<p:sp>.*?<\/p:sp>/gs)][1][0];
      };
      const previousXml = nativeShape();
      const figure = editor.locator("#canvas .shape").nth(1);
      const bitmap = figure.locator("canvas.shape-geometry");
      const coverage = canvas => canvas.evaluate(node => {
        const context = node.getContext("2d");
        return [[0.7, 0.5], [0.8, 0.65], [0.9, 0.8]].map(([x, y]) =>
          context.getImageData(Math.floor(x * node.width), Math.floor(y * node.height), 1, 1).data[3]);
      });
      assert.deepEqual(await coverage(bitmap), [255, 255, 255]);
      const thumbnail = editor.locator("#pages .thumb").first();
      assert.deepEqual(await coverage(thumbnail.locator("canvas.shape-geometry").nth(1)), [255, 255, 255]);
      await editor.locator("#startSlideshow").click();
      const frame = editor.locator("#slideshowFrame");
      assert.deepEqual(await coverage(frame.locator("canvas.shape-geometry").nth(1)), [255, 255, 255]);
      await main.keyboard.press("Escape");
      await figure.click();
      const direction = editor.getByLabel("填充渐变旋转");
      await expect(direction).toHaveValue("slide");
      const before = await bitmap.evaluate(node => node.toDataURL());
      const inset = editor.getByLabel("填充平铺左侧 (%)");
      await expect(inset).toHaveValue("10");
      await inset.fill("15");
      await inset.press("Tab");
      await expect.poll(() => bitmap.evaluate(node => node.toDataURL())).not.toBe(before);
      const changed = await bitmap.evaluate(node => node.toDataURL());
      await editor.locator("#undo").click();
      await expect.poll(() => bitmap.evaluate(node => node.toDataURL())).toBe(before);
      await editor.locator("#redo").click();
      await expect.poll(() => bitmap.evaluate(node => node.toDataURL())).toBe(changed);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const circle = nativeShape();
      assert.equal(circle, previousXml.replace(/(<a:tileRect[^>]*\bl=")10000"/, (_, prefix) => prefix + '15000"'));
      assert.match(circle, /<a:xfrm[^>]*rot="1920000"/);
      assert.match(circle, /<a:gradFill[^>]*rotWithShape="0"/);
      assert.match(circle, /<a:tileRect[^>]*l="15000"/);
      await reopenFromTree();
      await expect.poll(() => bitmap.evaluate(node => node.toDataURL())).toBe(changed);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, circularTileClipping: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--background-double-shadow") {
      const second = editor.locator("#pages .thumb").nth(1);
      await second.click();
      const selector = ".slide-background-outer-shadow";
      const shadows = editor.locator("#canvas " + selector);
      await expect(shadows).toHaveCount(2);
      await expect(second.locator(selector)).toHaveCount(2);
      const poses = () => shadows.evaluateAll(nodes => nodes.map(node => node.firstElementChild.style.transform));
      const original = await poses();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.locator("#editPageBackground").click();
      await expect(editor.locator("#templateOuterShadowBlur")).toBeHidden();
      await expect(editor.locator("#templateOuterShadowDistance")).toHaveValue("60");
      await editor.locator("#templateOuterShadowDistance").fill("18");
      await editor.locator("#templateOuterShadowOpacity").fill("41");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(poses).not.toEqual(original);
      const adjusted = await poses();
      await editor.locator("#undo").click();
      await expect.poll(poses).toEqual(original);
      await editor.locator("#redo").click();
      await expect.poll(poses).toEqual(adjusted);
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame " + selector)).toHaveCount(2);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const parts = unzipSync(fs.readFileSync(sample));
      const matches = Object.entries(parts).filter(([name, bytes]) => name.startsWith("ppt/slides/") &&
        /<a:prstShdw prst="shdw13" dist="228600"[^>]*>.*?<a:alpha val="41000"\/>.*?<\/a:prstShdw>/s.test(strFromU8(bytes)));
      assert.equal(matches.length, 1);
      await reopenFromTree();
      await editor.locator("#pages .thumb").nth(1).click();
      await expect.poll(poses).toEqual(adjusted);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, doubleShadow: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--background-preset-shadow") {
      const fourth = editor.locator("#pages .thumb").nth(3);
      await fourth.click();
      const selector = ".slide-background-outer-shadow";
      const shadow = editor.locator("#canvas " + selector);
      await expect(shadow).toHaveCount(1);
      await expect(fourth.locator(selector)).toHaveCount(1);
      const appearance = () => shadow.evaluate(node => ({
        transform: node.firstElementChild.style.transform,
        opacity: node.previousElementSibling.querySelector("feColorMatrix").getAttribute("values").split(" ")[18],
      }));
      const before = await appearance();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.locator("#editPageBackground").click();
      await expect(editor.locator("#templateOuterShadowDistance")).toHaveValue("60");
      await editor.locator("#templateOuterShadowDistance").fill("18");
      await editor.locator("#templateOuterShadowOpacity").fill("41");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(async () => (await appearance()).opacity).toBe("0.41");
      const changed = await appearance();
      assert.notEqual(changed.transform, before.transform);
      await editor.locator("#undo").click();
      await expect.poll(appearance).toEqual(before);
      await editor.locator("#redo").click();
      await expect.poll(appearance).toEqual(changed);
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame " + selector)).toHaveCount(1);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const parts = unzipSync(fs.readFileSync(sample));
      const saved = Object.entries(parts).find(([name, bytes]) => name.startsWith("ppt/slides/") &&
        /<a:prstShdw prst="shdw9" dist="228600"[^>]*>.*?<a:alpha val="41000"\/>.*?<\/a:prstShdw>/s.test(strFromU8(bytes)));
      assert.ok(saved, "the existing preset node retains its type and edited attributes");
      await reopenFromTree();
      await editor.locator("#pages .thumb").nth(3).click();
      await expect.poll(appearance).toEqual(changed);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, presetShadow: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--background-outer-shadow") {
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.locator("#editPageBackground").click();
      await editor.locator("#templateBackground").selectOption("solid");
      await editor.locator("#templateSoftEdgeRadius").fill("18");
      await editor.locator("#templateOuterShadowEnabled").check();
      await editor.locator("#templateOuterShadowDistance").fill("9");
      await editor.locator("#templateOuterShadowAngle").fill("90");
      await editor.locator("#templateOuterShadowBlur").fill("6");
      await editor.locator("#templateOuterShadowOpacity").fill("40");
      await editor.locator("#confirmTemplate").click();
      const selector = ".slide-background-outer-shadow";
      const shadow = editor.locator("#canvas " + selector);
      const verifyShadow = async (surface) => {
        await expect(surface).toHaveCount(1);
        const style = await surface.evaluate(node => ({
          filter: node.style.filter,
          transform: node.firstElementChild.style.transform,
          opacity: node.previousElementSibling.querySelector("feColorMatrix").getAttribute("values").split(" ")[18],
        }));
        assert.match(style.filter, /blur\(0\.208333cqw\)/);
        assert.match(style.transform, /translate\([^,]+, 0\.9375cqw\)/);
        assert.equal(style.opacity, "0.4");
      };
      await verifyShadow(shadow);
      await editor.locator("#undo").click();
      await expect(shadow).toHaveCount(0);
      await editor.locator("#redo").click();
      await verifyShadow(shadow);
      await editor.locator("#startSlideshow").click();
      await verifyShadow(editor.locator("#slideshowFrame " + selector));
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const parts = unzipSync(fs.readFileSync(sample));
      const slide = strFromU8(parts["ppt/slides/slide1.xml"]);
      assert.match(slide, /<a:outerShdw blurRad="76200" dist="114300" dir="5400000".*?<a:alpha val="40000"\/>.*?<\/a:outerShdw><a:softEdge rad="228600"\/>/);
      await reopenFromTree();
      await verifyShadow(shadow);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, backgroundOuterShadow: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--background-glow") {
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.locator("#editPageBackground").click();
      await editor.locator("#templateBackground").selectOption("solid");
      await editor.locator("#templateSoftEdgeRadius").fill("18");
      await editor.locator("#templateGlowEnabled").check();
      await editor.locator("#templateGlowRadius").fill("9");
      await editor.locator("#templateGlowOpacity").fill("45");
      await editor.locator("#confirmTemplate").click();
      const glow = editor.locator("#canvas .slide-background-glow");
      const verifyGlow = async (surface) => {
        await expect(surface.locator("rect")).toHaveAttribute("fill-opacity", "0.45");
        await expect(surface.locator("rect")).toHaveAttribute("fill", "#FFFFFF");
        await expect(surface.locator("feGaussianBlur")).toHaveAttribute("stdDeviation", /^2\.4/);
      };
      await verifyGlow(glow);
      await editor.locator("#undo").click();
      await expect(glow).toHaveCount(0);
      await editor.locator("#redo").click();
      await verifyGlow(glow);
      await editor.locator("#startSlideshow").click();
      await verifyGlow(editor.locator("#slideshowFrame .slide-background-glow"));
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const parts = unzipSync(fs.readFileSync(sample));
      const slide = strFromU8(parts["ppt/slides/slide1.xml"]);
      assert.match(slide, /<a:glow rad="114300">.*?<a:alpha val="45000"\/>.*?<\/a:glow><a:softEdge rad="228600"\/>/);
      await reopenFromTree();
      await verifyGlow(glow);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, backgroundGlow: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--background-effect-container") {
      const second = editor.locator("#pages .thumb").nth(1);
      await second.click();
      const check = async (container, blend) => {
        const overlay = container.locator(".slide-background-overlay");
        await expect(overlay).toHaveCSS("mix-blend-mode", blend);
        await expect(overlay).toHaveCSS("background-color", "rgb(192, 128, 96)");
        await expect(overlay).toHaveCSS("opacity", "0.6");
      };
      await check(editor.locator("#canvas"), "screen");
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.locator("#editPageBackground").click();
      const mode = editor.locator("#templateOverlayMode");
      await expect(mode).toHaveValue("screen");
      await expect(editor.locator("#templateBlurRadius")).toBeHidden();
      await expect(editor.locator("#templateShadowFields")).toBeHidden();
      await mode.selectOption("multiply");
      await editor.locator("#confirmTemplate").click();
      await check(editor.locator("#canvas"), "multiply");
      await check(second, "multiply");
      await editor.locator("#startSlideshow").click();
      await check(editor.locator("#slideshowFrame"), "multiply");
      await main.keyboard.press("Escape");
      const third = editor.locator("#pages .thumb").nth(2);
      await third.click();
      const canvas = editor.locator("#canvas");
      const edge = canvas.locator(".slide-background-soft-edge");
      const mask = await edge.evaluate(node => node.style.maskImage);
      assert.ok(mask.includes("linear-gradient"));
      await expect(canvas.locator(".slide-background-inner-shadow")).toHaveCount(1);
      await editor.locator("#editPageBackground").click();
      const softEdge = editor.locator("#templateSoftEdgeRadius");
      await expect(softEdge).toHaveValue("6");
      await expect(editor.locator("#templateBlurRadius")).toHaveValue("12");
      await expect(editor.locator("#templateOverlayMode")).toHaveValue("multiply");
      await expect(editor.locator("#templateShadowEnabled")).toBeChecked();
      await softEdge.fill("12");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(() => edge.evaluate(node => node.style.maskImage)).not.toBe(mask);
      const editedMask = await edge.evaluate(node => node.style.maskImage);
      const fifth = editor.locator("#pages .thumb").nth(4);
      await fifth.click();
      const reverse = canvas.locator(".slide-background-effects");
      const reverseMask = await reverse.evaluate(node => node.style.maskImage);
      const reverseFilter = await reverse.evaluate(node => node.style.filter);
      assert.ok(reverseMask.includes("linear-gradient"));
      assert.match(reverseFilter, /^blur\(/);
      await expect(edge).toHaveCount(0);
      await editor.locator("#editPageBackground").click();
      const blurRadius = editor.locator("#templateBlurRadius");
      await expect(blurRadius).toHaveValue("9");
      await blurRadius.fill("15");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(() => reverse.evaluate(node => node.style.filter)).not.toBe(reverseFilter);
      const editedFilter = await reverse.evaluate(node => node.style.filter);
      assert.equal(await reverse.evaluate(node => node.style.maskImage), reverseMask);
      const sixth = editor.locator("#pages .thumb").nth(5);
      const checkShadowFirst = async expected => {
        const overlay = canvas.locator(".slide-background-overlay");
        await expect(overlay).toHaveCSS("mix-blend-mode", expected);
        assert.ok(await overlay.evaluate(node => node.previousElementSibling?.matches(".slide-background-inner-shadow")));
      };
      await sixth.click();
      await checkShadowFirst("screen");
      await editor.locator("#editPageBackground").click();
      await expect(mode).toHaveValue("screen");
      await mode.selectOption("multiply");
      await editor.locator("#confirmTemplate").click();
      await checkShadowFirst("multiply");
      await editor.locator("#pages .thumb").nth(6).click();
      await expect(canvas.locator(".slide-background-over-transfer > .slide-background-inner-shadow")).toHaveCount(1);
      const glowPage = editor.locator("#pages .thumb").nth(9);
      const shadowPage = editor.locator("#pages .thumb").nth(11);
      const blurredGlowPage = editor.locator("#pages .thumb").nth(13);
      const glowShadowPage = editor.locator("#pages .thumb").nth(15);
      const shadowGlowPage = editor.locator("#pages .thumb").nth(16);
      const glow = canvas.locator(".slide-background-glow rect");
      const glowMask = canvas.locator(".slide-background-effects");
      const shadow = canvas.locator(".slide-background-outer-shadow .slide-background-effects");
      const blurredGlow = canvas.locator('.slide-background-glow feFlood');
      const glowShadowSource = canvas.locator('.slide-background-shadow-source');
      const shadowGlowComposite = canvas.locator('.sheet > .slide-background-glow');
      await glowPage.click();
      await expect(glow).toHaveAttribute("fill-opacity", "0.5");
      await expect(glowMask).toHaveCSS("mask-image", /^linear-gradient/);
      await editor.locator("#editPageBackground").click();
      await expect(editor.locator("#templateGlowEnabled")).toBeChecked();
      await expect(editor.locator("#templateSoftEdgeRadius")).toHaveValue("6");
      await expect(editor.locator("#templateOverlayMode")).toHaveValue("multiply");
      await expect(editor.locator("#templateShadowEnabled")).toBeChecked();
      await expect(editor.locator("#templateOuterShadowEnabled")).toBeHidden();
      await editor.locator("#templateGlowOpacity").fill("35");
      await editor.locator("#confirmTemplate").click();
      await expect(glow).toHaveAttribute("fill-opacity", "0.35");
      await shadowPage.click();
      await expect(shadow).toHaveCount(1);
      await editor.locator("#editPageBackground").click();
      await expect(editor.locator("#templateOuterShadowEnabled")).toBeChecked();
      await expect(editor.locator("#templateGlowEnabled")).toBeHidden();
      await editor.locator("#templateOuterShadowDistance").fill("18");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(() => shadow.evaluate(node => node.style.transform)).toMatch(/translate\([^,]+, 1\.875cqw\)/);
      const shadowTransform = await shadow.evaluate(node => node.style.transform);
      await blurredGlowPage.click();
      await expect(blurredGlow).toHaveAttribute("flood-opacity", "0.5");
      await editor.locator("#editPageBackground").click();
      await expect(editor.locator("#templateBlurRadius")).toHaveValue("36");
      await expect(editor.locator("#templateGlowRadius")).toHaveValue("18");
      await editor.locator("#templateGlowOpacity").fill("45");
      await editor.locator("#confirmTemplate").click();
      await expect(blurredGlow).toHaveAttribute("flood-opacity", "0.45");
      await glowShadowPage.click();
      await expect(glowShadowSource.locator(".slide-background-glow rect")).toHaveAttribute("fill-opacity", "0.5");
      await editor.locator("#editPageBackground").click();
      await expect(editor.locator("#templateGlowEnabled")).toBeChecked();
      await expect(editor.locator("#templateOuterShadowEnabled")).toBeChecked();
      await expect(editor.locator("#templateOuterShadowDistance")).toHaveValue("9");
      await editor.locator("#templateOuterShadowDistance").fill("15");
      await editor.locator("#confirmTemplate").click();
      await expect.poll(() => glowShadowSource.evaluate(node => node.style.transform)).toMatch(/translate\([^,]+, 1\.5625cqw\)/);
      await shadowGlowPage.click();
      await expect(shadowGlowComposite.locator(".slide-background-outer-shadow")).toHaveCount(1);
      await expect(shadowGlowComposite.locator("feFlood")).toHaveAttribute("flood-opacity", "0.5");
      await editor.locator("#editPageBackground").click();
      await expect(editor.locator("#templateOuterShadowEnabled")).toBeChecked();
      await expect(editor.locator("#templateGlowRadius")).toHaveValue("18");
      await editor.locator("#templateGlowOpacity").fill("40");
      await editor.locator("#confirmTemplate").click();
      await expect(shadowGlowComposite.locator("feFlood")).toHaveAttribute("flood-opacity", "0.4");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await second.click();
      await check(editor.locator("#canvas"), "multiply");
      await third.click();
      await expect.poll(() => edge.evaluate(node => node.style.maskImage)).toBe(editedMask);
      await fifth.click();
      await expect.poll(() => reverse.evaluate(node => node.style.filter)).toBe(editedFilter);
      assert.equal(await reverse.evaluate(node => node.style.maskImage), reverseMask);
      await sixth.click();
      await checkShadowFirst("multiply");
      await glowPage.click();
      await expect(glow).toHaveAttribute("fill-opacity", "0.35");
      await expect(glowMask).toHaveCSS("mask-image", /^linear-gradient/);
      await expect(canvas.locator(".slide-background-overlay")).toHaveCSS("mix-blend-mode", "multiply");
      await expect(canvas.locator(".slide-background-inner-shadow")).toHaveCount(1);
      await shadowPage.click();
      await expect.poll(() => shadow.evaluate(node => node.style.transform)).toBe(shadowTransform);
      await blurredGlowPage.click();
      await expect(blurredGlow).toHaveAttribute("flood-opacity", "0.45");
      await glowShadowPage.click();
      await expect.poll(() => glowShadowSource.evaluate(node => node.style.transform)).toMatch(/translate\([^,]+, 1\.5625cqw\)/);
      await shadowGlowPage.click();
      await expect(shadowGlowComposite.locator("feFlood")).toHaveAttribute("flood-opacity", "0.4");
      assert.deepEqual(runtimeErrors, []);
      const savedParts = unzipSync(fs.readFileSync(sample));
      const nestedSlide = Object.entries(savedParts)
        .filter(([part]) => /^ppt\/slides\/[^/]+\.xml$/.test(part))
        .map(([, data]) => strFromU8(data))
        .find(xml => /<a:cont type="tree" name="edges"><a:softEdge rad="152400"\/>/.test(xml));
      assert.ok(nestedSlide);
      assert.match(nestedSlide, /<a:effectDag type="tree" name="shade"><a:cont type="tree" name="stages">/);
      assert.match(nestedSlide, /<a:cont type="tree" name="paint">[\s\S]*?<\/a:cont>/);
      const underlays = Object.entries(savedParts)
        .filter(([part]) => /^ppt\/slides\/[^/]+\.xml$/.test(part))
        .map(([, data]) => strFromU8(data)).join("\n");
      assert.match(underlays, /<a:effectDag type="tree"><a:effect ref="fill"\/><a:cont type="sib"><a:fillOverlay blend="mult">/);
      assert.match(underlays, /name="underlay" type="tree"><a:cont type="tree" name="paint"><a:fillOverlay blend="mult">.*?<a:innerShdw blurRad="19050" dist="38100".*?<\/a:cont><a:cont name="edge"><a:softEdge rad="76200"\/><\/a:cont><a:cont name="stage"><a:glow rad="190500">.*?<a:alpha val="35000"\/>/);
      assert.match(underlays, /name="underlay" type="tree"><a:cont name="edges" type="tree"><a:softEdge rad="76200"\/><a:blur rad="114300" grow="0"\/><\/a:cont><a:cont name="stage"><a:outerShdw blurRad="38100" dist="228600"/);
      assert.match(underlays, /name="blurGlow" type="tree"><a:blur rad="457200" grow="0"\/><a:glow rad="228600">.*?<a:alpha val="45000"\/>/);
      assert.match(underlays, /name="glowShadow" type="tree"><a:glow rad="114300">.*?<\/a:glow><a:cont name="cast"><a:outerShdw blurRad="0" dist="190500"/);
      assert.match(underlays, /name="shadowGlow" type="tree"><a:outerShdw blurRad="0" dist="0".*?<\/a:outerShdw><a:cont name="shine"><a:glow rad="228600">.*?<a:alpha val="40000"\/>/);
      console.log(JSON.stringify({ rightPane: true, effectChain: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-box-whisker-independent") {
      const chart = editor.locator("#canvas .chart-object");
      const plot = chart.locator("[data-chart-box-whisker]");
      const control = plot.locator('[data-chart-box="0"][data-box-group-index="1"]');
      const treatment = plot.locator('[data-chart-box="1"][data-box-group-index="1"]');
      await expect(control).toHaveAttribute("data-box-source-group", "South");
      await expect(treatment).toHaveAttribute("data-box-source-group", "West");
      await expect(treatment).toHaveAttribute("data-box-group", "South");
      await chart.click();
      const data = editor.locator("#chartEditor");
      for (const observation of [9, 10, 11, 12, 13, 14, 15]) {
        await data.getByLabel(`系列 2 · 分组 ${observation}`, { exact: true }).fill("West QA");
      }
      await data.getByLabel("系列 2 · 类别 2", { exact: true }).fill("-8");
      await data.getByRole("button", { name: "应用图表数据" }).click();
      await expect(control).toHaveAttribute("data-box-source-group", "South");
      await expect(treatment).toHaveAttribute("data-box-source-group", "West QA");
      await expect(treatment).toHaveAttribute("data-box-group", "South");
      await editor.locator("#undo").click();
      await expect(treatment).toHaveAttribute("data-box-source-group", "West");
      await editor.locator("#redo").click();
      await expect(treatment).toHaveAttribute("data-box-source-group", "West QA");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const after = unzipSync(fs.readFileSync(sample));
      const workbook = "ppt/embeddings/BoxWorkbook.xlsx";
      assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort());
      assert.deepEqual(Object.keys(before).filter(part =>
        !Buffer.from(before[part]).equals(Buffer.from(after[part]))).sort(), ["ppt/charts/chartEx1.xml", workbook].sort());
      const worksheet = "xl/worksheets/sheet1.xml";
      const cells = (parts) => new Map([...strFromU8(unzipSync(parts[workbook])[worksheet])
        .matchAll(/<c r="([A-Z]+\d+)"[^>]*>[\s\S]*?<\/c>/g)]
        .map(match => [match[1], match[0]]));
      const originalCells = cells(before);
      const editedCells = cells(after);
      const changed = [...new Set([...originalCells.keys(), ...editedCells.keys()])]
        .filter(cell => originalCells.get(cell) !== editedCells.get(cell));
      assert.deepEqual(changed.sort(), ["C10", "C11", "C12", "C13", "C14", "C15", "C16", "D3"].sort());
      assert.match(editedCells.get("C10"), />West QA</);
      assert.match(editedCells.get("D3"), /<v>-8<\/v>/);
      await reopenFromTree();
      await expect(treatment).toHaveAttribute("data-box-source-group", "West QA");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, independentSeries: true, originalUnchangedUntilSave: true,
        changedWorksheetCells: changed, undoRedo: true, reopened: true }));
      return;
    }
    if (mode === "--chart-radial-default-legend") {
      const nativeLegend = async (scope) => scope.locator("text[data-chart-legend-category]")
        .evaluateAll(labels => ({
          fontPoints: labels.map(label => Number(label.getAttribute("font-size")) * 0.75),
          rows: new Set(labels.map(label => label.getAttribute("y"))).size,
        }));
      const chart = editor.locator("#canvas .chart-object");
      await expect(chart.locator("text[data-chart-legend-category]")).toHaveCount(5);
      const legend = await nativeLegend(chart);
      assert.equal(legend.rows, 2);
      assert.equal(legend.fontPoints.length, 5);
      assert.ok(legend.fontPoints.every(value => Math.abs(value - 10) < 0.01));
      const bounds = await chart.locator("path[data-category]").evaluateAll(paths => {
        const boxes = paths.map(path => path.getBBox());
        return [
          (Math.max(...boxes.map(box => box.x + box.width)) - Math.min(...boxes.map(box => box.x))) * 0.75,
          (Math.max(...boxes.map(box => box.y + box.height)) - Math.min(...boxes.map(box => box.y))) * 0.75,
        ];
      });
      assert.ok(bounds.every(value => Math.abs(value - 99.37) < 0.5), JSON.stringify(bounds));
      await editor.locator("#startSlideshow").click();
      const show = editor.locator("#slideshowFrame");
      await expect(show.locator("text[data-chart-legend-category]")).toHaveCount(5);
      assert.deepEqual(await nativeLegend(show), legend);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ fontPt: 10, rows: legend.rows, plotPt: bounds, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-series-shadow") {
      const chart = editor.locator("#canvas .chart-object");
      const painted = (color) => chart
        .locator(`[data-chart-series-shadow="0"][data-chart-shadow-color="${color}"]`).first();
      await expect(painted("#B93152")).toBeAttached();
      await expect(editor.locator('#pages .thumb [data-chart-series-shadow="0"]').first()).toBeAttached();
      await chart.click();
      const panel = editor.locator("#chartStyleEditor");
      const save = panel.getByRole("button", { name: "应用图表样式" });
      if (!await save.isVisible()) await panel.getByText("图表样式", { exact: true }).click();
      const heading = panel.getByText("系列阴影", { exact: true });
      await heading.click();
      const controls = heading.locator("..");
      await controls.getByLabel("阴影颜色", { exact: true }).fill("#3A65B4");
      await controls.getByLabel("阴影距离（pt）", { exact: true }).fill("11");
      await controls.getByLabel("阴影角度（度）", { exact: true }).fill("0");
      await save.click();
      await expect(painted("#3A65B4")).toBeAttached();
      await editor.locator("#undo").click();
      await expect(painted("#B93152")).toBeAttached();
      await editor.locator("#redo").click();
      await expect(painted("#3A65B4")).toBeAttached();
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator('#slideshowFrame [data-chart-series-shadow="0"]').first())
        .toHaveAttribute("data-chart-shadow-color", "#3A65B4");
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      const before = unzipSync(fs.readFileSync(sample));
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const after = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
      assert.deepEqual(Object.keys(before).filter(part => !Buffer.from(before[part]).equals(Buffer.from(after[part]))),
        ["ppt/charts/chart1.xml"]);
      await reopenFromTree();
      await expect(painted("#3A65B4")).toBeAttached();
      await expect(chart.locator('[data-chart-series-shadow="1"]')).toHaveCount(0);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, chartPartOnly: true, originalUnchangedBeforeSave: true }));
      return;
    }
    if (mode === "--chart-box-whisker") {
      const chart = editor.locator("#canvas .chart-object");
      const boxPlot = chart.locator("[data-chart-box-whisker]");
      const north = boxPlot.locator('[data-chart-box="0"][data-box-group="North"]');
      const treatment = boxPlot.locator('[data-chart-box="1"][data-box-group="North"]');
      const northOutliers = boxPlot.locator(
        '[data-chart-box-point="outlier"][data-box-series="0"][data-box-group="North"]',
      );
      await expect(boxPlot.locator("[data-chart-box]")).toHaveCount(6);
      await expect(north).toHaveAttribute("data-box-q1", "-3");
      await expect(north).toHaveAttribute("data-box-median", "2");
      await expect(north).toHaveAttribute("data-box-q3", "5");
      await expect(north).toHaveAttribute("data-box-low", "-3");
      await expect(north).toHaveAttribute("data-box-high", "5");
      await expect(northOutliers).toHaveCount(2);
      assert.deepEqual(await northOutliers.evaluateAll(points =>
        points.map(point => Number(point.getAttribute("data-box-value"))).sort((a, b) => a - b)), [-25, 40]);
      const treatmentQuartile = await treatment.getAttribute("data-box-q1");
      await chart.click();
      const style = editor.locator("#chartStyleEditor");
      const saveStyle = style.getByRole("button", { name: "应用图表样式" });
      if (!(await saveStyle.isVisible()))
        await style.getByText("图表样式", { exact: true }).click();
      await style.getByLabel("图表标题", { exact: true }).fill("测量分布");
      await style.getByLabel("数据组", { exact: true }).selectOption({ label: "Control" });
      await style.getByLabel("四分位数算法", { exact: true }).selectOption("inclusive");
      await style.getByLabel("显示内部点", { exact: true }).check();
      await style.getByLabel("显示均值线", { exact: true }).check();
      await style.getByLabel("箱体描边颜色", { exact: true }).fill("#35684C");
      await style.getByLabel("箱体描边宽度（pt）", { exact: true }).fill("2.25");
      await style.getByLabel("箱体描边线型", { exact: true }).selectOption("dash");
      await saveStyle.click();
      await expect(chart.getByText("测量分布", { exact: true })).toBeVisible();
      await expect(north).toHaveAttribute("data-box-q1", "-2");
      await expect(north).toHaveAttribute("data-box-q3", "4");
      await expect(north).toHaveAttribute("stroke", /#35684c/i);
      await expect(north).toHaveAttribute("stroke-dasharray", /\d/);
      await expect(treatment).toHaveAttribute("data-box-q1", treatmentQuartile);
      await expect(boxPlot.locator("[data-chart-box-mean-line]")).toHaveCount(1);
      await expect(boxPlot.locator('[data-chart-box-point="inner"][data-box-series="0"]').first())
        .toBeVisible();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const styleSaved = unzipSync(fs.readFileSync(sample));
      const chartPart = "ppt/charts/chartEx1.xml";
      const workbook = "ppt/embeddings/BoxWorkbook.xlsx";
      const changedEntries = (previous, current) => {
        assert.deepEqual(Object.keys(previous).sort(), Object.keys(current).sort());
        return Object.keys(previous).filter(part =>
          !Buffer.from(previous[part]).equals(Buffer.from(current[part]))).sort();
      };
      assert.deepEqual(changedEntries(before, styleSaved), [chartPart]);
      const styledXml = strFromU8(styleSaved[chartPart]);
      assert.deepEqual([...styledXml.matchAll(/quartileMethod="([^"]+)"/g)].map(match => match[1]),
        ["inclusive", "exclusive"]);
      assert.match(styledXml, /<a:ln\b[^>]*\bw="28575"[^>]*>[\s\S]*?val="35684C"[\s\S]*?val="dash"[\s\S]*?<\/a:ln>/i);
      const afterStyle = digest();
      await reopenFromTree();
      await expect(north).toHaveAttribute("data-box-q1", "-2");
      await expect(north).toHaveAttribute("stroke", /#35684c/i);
      await chart.click();
      const data = editor.locator("#chartEditor");
      await data.getByLabel("系列 1 · 类别 2", { exact: true }).fill("-2");
      await data.getByRole("button", { name: "应用图表数据" }).click();
      await expect(north).toHaveAttribute("data-box-q1", "-1.5");
      await expect(north).toHaveAttribute("data-box-median", "2");
      await expect(treatment).toHaveAttribute("data-box-q1", treatmentQuartile);
      await editor.locator("#undo").click();
      await expect(north).toHaveAttribute("data-box-q1", "-2");
      await editor.locator("#redo").click();
      await expect(north).toHaveAttribute("data-box-q1", "-1.5");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator('#slideshowFrame [data-chart-box="0"][data-box-group="North"]'))
        .toHaveAttribute("data-box-q1", "-1.5");
      await main.keyboard.press("Escape");
      assert.equal(digest(), afterStyle);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const dataSaved = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(changedEntries(styleSaved, dataSaved), [chartPart, workbook].sort());
      const sheet = strFromU8(unzipSync(dataSaved[workbook])["xl/worksheets/sheet1.xml"]);
      const cell = (reference) => sheet.match(new RegExp(`<c r="${reference}"[^>]*>([\\s\\S]*?)<\\/c>`))?.[1];
      assert.equal(cell("B3"), "<v>-2</v>");
      assert.equal(cell("B2"), "<v>-25</v>");
      assert.equal(cell("C3"), "<v>-12</v>");
      const edited = path.join(work, "已编辑的箱线图.pptx");
      fs.copyFileSync(sample, edited);
      const afterData = digest();
      await reopenFromTree();
      await expect(north).toHaveAttribute("data-box-q1", "-1.5");
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      await insertChart("boxWhisker");
      await expect(boxPlot).toHaveCount(2);
      assert.equal(digest(), afterData);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const inserted = unzipSync(fs.readFileSync(sample));
      const added = Object.keys(inserted).filter(part => !(part in dataSaved));
      assert.equal(added.filter(part => part.endsWith(".xml") &&
        strFromU8(inserted[part]).includes('layoutId="boxWhisker"')).length, 1);
      assert.equal(added.filter(part => part.endsWith(".xlsx")).length, 1);
      assert.deepEqual(Buffer.from(inserted[workbook]), Buffer.from(dataSaved[workbook]));
      await reopenFromTree();
      await expect(boxPlot).toHaveCount(2);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: edited, inserted: sample, rawObservation: -2,
        changedQuartile: -1.5, sourceUnchangedUntilSave: true, undoRedo: true, slideshow: true, reopened: true }));
      return;
    }
    if (mode === "--chart-histogram" || mode === "--chart-pareto") {
      const kind = mode === "--chart-histogram" ? "histogram" : "pareto";
      const isHistogram = kind === "histogram";
      const chart = editor.locator("#canvas .chart-object");
      const statistics = chart.locator(`[data-chart-statistical="${kind}"]`);
      const bars = statistics.locator("[data-chart-statistical-bar]");
      const marker = statistics.locator("[data-chart-statistical-cumulative]");
      const cumulative = statistics.locator("[data-chart-statistical-line]");
      const checkValues = (values) => expect.poll(() => bars.evaluateAll(nodes =>
        nodes.map(node => Number(node.getAttribute("data-statistical-value"))))).toEqual(values);
      const originalValues = isHistogram ? [4, 3, 3, 3, 3, 5] : [11, 9, 5, 5, 4];
      await checkValues(originalValues);
      if (!isHistogram) {
        await expect(bars.first()).toHaveAttribute("data-statistical-label", "Beta");
        await expect(marker.last()).toHaveAttribute("data-statistical-percent", "100");
      }
      await chart.click();
      const style = editor.locator("#chartStyleEditor");
      const saveStyle = style.getByRole("button", { name: "应用图表样式" });
      if (!(await saveStyle.isVisible()))
        await style.getByText("图表样式", { exact: true }).click();
      const title = isHistogram ? "样本分布" : "主要原因";
      await style.getByLabel("图表标题", { exact: true }).fill(title);
      if (isHistogram) {
        await style.getByLabel("分组方式", { exact: true }).selectOption("count");
        await style.getByLabel("组数", { exact: true }).fill("4");
      } else {
        await style.getByText("坐标轴与图例", { exact: true }).click();
        await style.getByLabel("累计线颜色", { exact: true }).fill("#288279");
        await style.getByLabel("累计线宽（pt）", { exact: true }).fill("3");
        await style.getByLabel("累计线型", { exact: true }).selectOption("dash");
      }
      await saveStyle.click();
      await expect(chart.getByText(title, { exact: true })).toBeVisible();
      const styledValues = isHistogram ? [4, 6, 6, 5] : originalValues;
      await checkValues(styledValues);
      if (!isHistogram) await expect(cumulative).toHaveAttribute("stroke", /#288279/i);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const source = unzipSync(fs.readFileSync(fixture));
      const styleSaved = unzipSync(fs.readFileSync(sample));
      const chartPart = "ppt/charts/chartEx1.xml";
      const workbook = "ppt/embeddings/ObservationWorkbook.xlsx";
      const changedEntries = (previous, current) => {
        assert.deepEqual(Object.keys(previous).sort(), Object.keys(current).sort());
        return Object.keys(previous).filter(part =>
          !Buffer.from(previous[part]).equals(Buffer.from(current[part]))).sort();
      };
      assert.deepEqual(changedEntries(source, styleSaved), [chartPart]);
      const styledXml = strFromU8(styleSaved[chartPart]);
      if (isHistogram) assert.match(styledXml, /<cx:binCount\b[^>]*\bval="4"/);
      else {
        const line = styledXml.match(/<cx:series\b[^>]*layoutId="paretoLine"[^>]*>[\s\S]*?<\/cx:series>/);
        assert.match(line?.[0], /\bval="288279"/i);
        assert.match(line?.[0], /\bw="38100"/);
      }
      const afterStyle = digest();
      await reopenFromTree();
      await checkValues(styledValues);
      await chart.click();
      const data = editor.locator("#chartEditor");
      const index = isHistogram ? 9 : 2;
      const replacement = isHistogram ? 14 : 12;
      await data.getByLabel(`系列 1 · 类别 ${index}`, { exact: true }).fill(String(replacement));
      await data.getByRole("button", { name: "应用图表数据" }).click();
      const editedValues = isHistogram ? [4, 5, 7, 5] : [14, 11, 5, 5, 4];
      await checkValues(editedValues);
      if (!isHistogram) {
        await expect(bars.first()).toHaveAttribute("data-statistical-label", "Alpha");
        await expect(marker.last()).toHaveAttribute("data-statistical-percent", "100");
      }
      await editor.locator("#undo").click();
      await checkValues(styledValues);
      await editor.locator("#redo").click();
      await checkValues(editedValues);
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator(`#slideshowFrame [data-chart-statistical="${kind}"] [data-chart-statistical-bar]`))
        .toHaveCount(editedValues.length);
      await main.keyboard.press("Escape");
      assert.equal(digest(), afterStyle);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const dataSaved = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(changedEntries(styleSaved, dataSaved), [chartPart, workbook].sort());
      const sheet = strFromU8(unzipSync(dataSaved[workbook])["xl/worksheets/sheet1.xml"]);
      const cell = (reference) => sheet.match(new RegExp(`<c r="${reference}"[^>]*>([\\s\\S]*?)<\\/c>`))?.[1];
      assert.equal(cell(isHistogram ? "A10" : "B3"), `<v>${replacement}</v>`);
      assert.equal(cell(isHistogram ? "A2" : "B2"), isHistogram ? "<v>-12</v>" : "<v>8</v>");
      if (isHistogram) assert.equal(cell("A23"), undefined);
      const edited = path.join(work, "已编辑的统计图.pptx");
      fs.copyFileSync(sample, edited);
      const afterData = digest();
      await reopenFromTree();
      await checkValues(editedValues);
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      await insertChart(kind);
      await expect(statistics).toHaveCount(2);
      assert.equal(digest(), afterData);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const inserted = unzipSync(fs.readFileSync(sample));
      const added = Object.keys(inserted).filter(part => !(part in dataSaved));
      assert.equal(added.filter(part => part.endsWith(".xml") &&
        strFromU8(inserted[part]).includes('layoutId="clusteredColumn"')).length, 1);
      assert.equal(added.filter(part => part.endsWith(".xlsx")).length, 1);
      assert.deepEqual(Buffer.from(inserted[workbook]), Buffer.from(dataSaved[workbook]));
      await reopenFromTree();
      await expect(statistics).toHaveCount(2);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ kind, saved: edited, inserted: sample, sourceUnchangedUntilSave: true,
        rawObservations: true, editedValues, undoRedo: true, slideshow: true, reopened: true }));
      return;
    }
    if (mode === "--chart-treemap" || mode === "--chart-sunburst") {
      const kind = mode === "--chart-treemap" ? "treemap" : "sunburst";
      const nodeLabel = kind === "treemap" ? "图块" : "扇区";
      const chart = editor.locator("#canvas .chart-object");
      const hierarchy = chart.locator(`[data-chart-hierarchy="${kind}"]`);
      const leaf = (region, group, name) => hierarchy.locator(
        `[data-chart-hierarchy-node="leaf"][data-hierarchy-path='${JSON.stringify([region, group, name])}']`,
      );
      const north = leaf("North", "Common", "Shared");
      const south = leaf("South", "Common", "Shared");
      const other = leaf("North", "Other", "Shared");
      const updated = leaf("North", "Pilot", "Growth 2027");
      const color = "#964DB6";
      await expect(north).toHaveAttribute("data-hierarchy-value", "56");
      await expect(south).toHaveAttribute("data-hierarchy-value", "28");
      await expect(other).toHaveAttribute("data-hierarchy-value", "18");
      const oldSouthIndex = await south.getAttribute("data-chart-hierarchy-index");
      assert.ok(oldSouthIndex);
      await chart.click();
      const style = editor.locator("#chartStyleEditor");
      const saveStyle = style.getByRole("button", { name: "应用图表样式" });
      if (!(await saveStyle.isVisible()))
        await style.getByText("图表样式", { exact: true }).click();
      await style.getByLabel("图表标题", { exact: true }).fill("区域收入");
      await style.getByLabel("分支配色", { exact: true }).fill("#305D89, #E0924E");
      await style.getByLabel("显示数值标签", { exact: true }).check();
      if (kind === "treemap")
        await style.getByLabel("父级标签", { exact: true }).selectOption("overlapping");
      await style.getByLabel(nodeLabel, { exact: true }).selectOption({ label: "South / Common / Shared" });
      await style.getByLabel(nodeLabel + "填充", { exact: true }).fill(color);
      await saveStyle.click();
      await expect(chart.getByText("区域收入", { exact: true })).toBeVisible();
      await expect(south).toHaveAttribute("fill", new RegExp(color, "i"));
      await expect(north).not.toHaveAttribute("fill", new RegExp(color, "i"));
      const paletteColor = kind === "treemap" ? "#6284a5" : "#7b97b3";
      await expect(other).toHaveAttribute("fill", new RegExp(paletteColor, "i"));
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const styleSaved = unzipSync(fs.readFileSync(sample));
      const chartPart = "ppt/charts/chartEx1.xml";
      const colorStyle = "ppt/charts/colors1.xml";
      const workbook = "ppt/embeddings/HierarchyWorkbook.xlsx";
      const changedEntries = (previous, current) => {
        assert.deepEqual(Object.keys(previous).sort(), Object.keys(current).sort());
        return Object.keys(previous).filter(part =>
          !Buffer.from(previous[part]).equals(Buffer.from(current[part]))).sort();
      };
      assert.deepEqual(changedEntries(before, styleSaved), [chartPart, colorStyle].sort());
      const paletteXml = strFromU8(styleSaved[colorStyle]);
      assert.match(paletteXml, /\bval="305D89"/i);
      assert.match(paletteXml, /\bval="E0924E"/i);
      if (kind === "treemap")
        assert.match(strFromU8(styleSaved[chartPart]), /<cx:parentLabelLayout\b[^>]*\bval="overlapping"/);
      const afterStyle = digest();
      await reopenFromTree();
      await expect(south).toHaveAttribute("fill", new RegExp(color, "i"));
      await chart.click();
      const data = editor.locator("#chartEditor");
      await data.getByLabel("类别 2 · 第 2 级", { exact: true }).fill("Pilot");
      await data.getByLabel("类别 2", { exact: true }).fill("Growth 2027");
      await data.getByLabel("系列 1 · 类别 2", { exact: true }).fill("27");
      await data.getByRole("button", { name: "应用图表数据" }).click();
      await expect(updated).toHaveAttribute("data-hierarchy-value", "27");
      await expect(south).toHaveAttribute("fill", new RegExp(color, "i"));
      const newSouthIndex = await south.getAttribute("data-chart-hierarchy-index");
      assert.ok(newSouthIndex);
      assert.notEqual(newSouthIndex, oldSouthIndex);
      await editor.locator("#undo").click();
      await expect(leaf("North", "Common", "Growth")).toHaveAttribute("data-hierarchy-value", "24");
      await expect(south).toHaveAttribute("data-chart-hierarchy-index", oldSouthIndex);
      await editor.locator("#redo").click();
      await expect(updated).toHaveAttribute("data-hierarchy-value", "27");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator(`#slideshowFrame [data-chart-hierarchy="${kind}"] [data-chart-hierarchy-node="leaf"][data-hierarchy-value="27"]`))
        .toHaveCount(1);
      await main.keyboard.press("Escape");
      assert.equal(digest(), afterStyle);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const dataSaved = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(changedEntries(styleSaved, dataSaved), [chartPart, workbook].sort());
      const chartXml = strFromU8(dataSaved[chartPart]);
      const dataPoint = chartXml.match(new RegExp(`<cx:dataPt\\b[^>]*\\bidx="${newSouthIndex}"[^>]*>([\\s\\S]*?)<\\/cx:dataPt>`));
      assert.match(dataPoint?.[1], /\bval="964DB6"/i);
      const sheet = strFromU8(unzipSync(dataSaved[workbook])["xl/worksheets/sheet1.xml"]);
      const cell = (reference) => sheet.match(new RegExp(`<c r="${reference}"[^>]*>([\\s\\S]*?)<\\/c>`))?.[1];
      assert.match(cell("B3"), />Pilot</);
      assert.match(cell("C3"), />Growth 2027</);
      assert.match(cell("D3"), /<v>27<\/v>/);
      assert.match(cell("B2"), />Common</);
      assert.match(cell("D2"), /<v>56<\/v>/);
      const edited = path.join(work, "已编辑的层级图.pptx");
      fs.copyFileSync(sample, edited);
      const afterData = digest();
      await reopenFromTree();
      await expect(updated).toHaveAttribute("data-hierarchy-value", "27");
      await expect(south).toHaveAttribute("fill", new RegExp(color, "i"));
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      await insertChart(kind);
      await expect(hierarchy).toHaveCount(2);
      assert.equal(digest(), afterData);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const inserted = unzipSync(fs.readFileSync(sample));
      const added = Object.keys(inserted).filter(part => !(part in dataSaved));
      assert.equal(added.filter(part => part.endsWith(".xml") &&
        strFromU8(inserted[part]).includes(`layoutId="${kind}"`)).length, 1);
      assert.equal(added.filter(part => part.endsWith(".xlsx")).length, 1);
      assert.deepEqual(Buffer.from(inserted[workbook]), Buffer.from(dataSaved[workbook]));
      await reopenFromTree();
      await expect(hierarchy).toHaveCount(2);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ kind, saved: edited, inserted: sample, sourceUnchangedUntilSave: true,
        parentLeafValueUpdated: true, nodePaintStable: true, undoRedo: true, slideshow: true, reopened: true }));
      return;
    }
    if (mode === "--chart-waterfall-legacy") {
      const chart = editor.locator("#canvas .chart-object").filter({ hasText: "Default colors" });
      const waterfall = chart.locator('[data-chart-waterfall="stacked"]');
      const bar = (index) => waterfall.locator(`[data-chart-waterfall-bar="${index}"]`);
      await expect(waterfall.locator("[data-chart-waterfall-bar]")).toHaveCount(6);
      await expect(bar(2)).toHaveAttribute("data-waterfall-start", "130");
      await expect(bar(2)).toHaveAttribute("data-waterfall-end", "115");
      await expect(bar(5)).toHaveAttribute("data-waterfall-role", "total");
      await expect(bar(5)).toHaveAttribute("fill", /#2e75b6/i);
      await chart.click();
      const data = editor.locator("#chartEditor");
      await expect(data.getByLabel("系列 1 名称", { exact: true })).toHaveValue("Base");
      await expect(data.getByLabel("系列 2 名称", { exact: true })).toHaveValue("Increase");
      await expect(data.getByLabel("系列 3 名称", { exact: true })).toHaveValue("Decrease");
      await data.getByLabel("类别 2", { exact: true }).fill("Updated inflow");
      await data.getByRole("button", { name: "应用图表数据" }).click();
      await expect(bar(2)).toHaveAttribute("data-waterfall-end", "115");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const after = unzipSync(fs.readFileSync(sample));
      const chartPart = "ppt/slides/charts/chart1.xml";
      assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort());
      assert.deepEqual(Object.keys(before).filter(part =>
        !Buffer.from(before[part]).equals(Buffer.from(after[part]))), [chartPart]);
      const xml = strFromU8(after[chartPart]);
      assert.match(xml, /<c:grouping val="stacked"/);
      assert.match(xml, /Updated inflow/);
      await reopenFromTree();
      await expect(bar(5)).toHaveAttribute("data-waterfall-role", "total");
      await chart.click();
      await expect(data.getByLabel("类别 2", { exact: true })).toHaveValue("Updated inflow");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, stackedWaterfall: true, originalSeries: 3,
        sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-waterfall") {
      const chart = editor.locator("#canvas .chart-object");
      const waterfall = chart.locator("[data-chart-waterfall]");
      const bar = (index) => waterfall.locator(`[data-chart-waterfall-bar="${index}"]`);
      const connectors = waterfall.locator("[data-chart-waterfall-connector]");
      await expect(waterfall.locator("[data-chart-waterfall-bar]")).toHaveCount(8);
      await expect(bar(1)).toHaveAttribute("data-value", "34");
      await expect(bar(1)).toHaveAttribute("fill", /#993311/i);
      await expect(bar(2)).toHaveAttribute("data-waterfall-start", "49");
      await expect(bar(2)).toHaveAttribute("data-waterfall-end", "-19");
      await expect(bar(4)).toHaveAttribute("data-waterfall-start", "0");
      await expect(bar(4)).toHaveAttribute("data-waterfall-end", "-12");
      const checkSignedLabels = async (object) => {
        for (const [index, value] of [[2, "-68"], [4, "-12"], [5, "-19"]]) {
          const label = object.locator(`[data-label-category="${index}"]`);
          const column = object.locator(`[data-chart-waterfall-bar="${index}"]`);
          await expect(label).toHaveText(value);
          const below = await column.evaluate(node => Number(node.getAttribute("y")) + Number(node.getAttribute("height")));
          assert.ok(Number(await label.getAttribute("y")) > below);
        }
      };
      await checkSignedLabels(chart);
      await editor.locator("#startSlideshow").click();
      await checkSignedLabels(editor.locator("#slideshowFrame .chart-object"));
      await main.keyboard.press("Escape");
      await expect(connectors).toHaveCount(0);
      await chart.click();
      const style = editor.locator("#chartStyleEditor");
      const saveStyle = style.getByRole("button", { name: "应用图表样式" });
      if (!(await saveStyle.isVisible()))
        await style.getByText("图表样式", { exact: true }).click();
      await style.getByLabel("图表标题", { exact: true }).fill("经营变动");
      await style.getByLabel("增加填充", { exact: true }).fill("#29895B");
      await style.getByLabel("显示连接线", { exact: true }).check();
      await style.getByLabel("数据标签位置", { exact: true }).selectOption("b");
      const stage = style.getByLabel("瀑布阶段", { exact: true });
      await stage.selectOption("1");
      await style.getByLabel("阶段填充", { exact: true }).fill("#8D4690");
      await stage.selectOption("3");
      await style.getByLabel("设为合计", { exact: true }).check();
      await style.getByText("坐标轴与图例", { exact: true }).click();
      await style.getByLabel("数值轴下限", { exact: true }).fill("-40");
      await style.getByLabel("数值轴上限", { exact: true }).fill("100");
      await style.getByLabel("主刻度", { exact: true }).fill("20");
      await style.getByLabel("图例位置", { exact: true }).selectOption("b");
      await saveStyle.click();
      await expect(chart.getByText("经营变动", { exact: true })).toBeVisible();
      await expect(bar(1)).toHaveAttribute("fill", /#8d4690/i);
      await expect(bar(6)).toHaveAttribute("fill", /#29895b/i);
      await expect(bar(3)).toHaveAttribute("data-waterfall-start", "0");
      await expect(bar(3)).toHaveAttribute("data-waterfall-end", "6");
      await expect(connectors).toHaveCount(7);
      await expect(connectors.nth(2)).toHaveAttribute("data-waterfall-connector-start", "-19");
      await expect(connectors.nth(2)).toHaveAttribute("data-waterfall-connector-end", "6");
      await expect(waterfall.locator("[data-chart-value-tick]")).toHaveCount(8);
      await expect(chart.locator('[data-chart-waterfall-legend="increase"]')).toBeVisible();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const styleSaved = unzipSync(fs.readFileSync(sample));
      const chartPart = "ppt/charts/chartEx1.xml";
      const stylePart = "ppt/charts/colors1.xml";
      const workbook = "ppt/embeddings/WaterfallWorkbook.xlsx";
      const changedEntries = (previous, current) => Object.keys(previous).filter(part =>
        !Buffer.from(previous[part]).equals(Buffer.from(current[part]))).sort();
      assert.deepEqual(Object.keys(before).sort(), Object.keys(styleSaved).sort());
      assert.deepEqual(changedEntries(before, styleSaved), [chartPart, stylePart].sort());
      const styleXml = strFromU8(styleSaved[chartPart]);
      assert.match(styleXml, /<cx:subtotals\b[^>]*>[\s\S]*?<cx:idx\b[^>]*\bval="3"/);
      assert.doesNotMatch(styleXml, /\bconnectorLines="0"/);
      assert.match(styleXml, /<cx:dataLabels\b[^>]*\bpos="b"/);
      const afterStyle = digest();
      await reopenFromTree();
      await expect(connectors).toHaveCount(7);
      await expect(bar(6)).toHaveAttribute("fill", /#29895b/i);
      await expect(waterfall.locator("[data-chart-value-tick]")).toHaveCount(8);
      await chart.click();
      const data = editor.locator("#chartEditor");
      await data.getByLabel("系列 1 · 类别 2", { exact: true }).fill("29");
      await data.getByRole("button", { name: "应用图表数据" }).click();
      await expect(bar(1)).toHaveAttribute("data-value", "29");
      await editor.locator("#undo").click();
      await expect(bar(1)).toHaveAttribute("data-value", "34");
      await editor.locator("#redo").click();
      await expect(bar(1)).toHaveAttribute("data-value", "29");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator('#slideshowFrame [data-chart-waterfall-bar="1"]'))
        .toHaveAttribute("data-value", "29");
      await main.keyboard.press("Escape");
      assert.equal(digest(), afterStyle);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const dataSaved = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(styleSaved).sort(), Object.keys(dataSaved).sort());
      assert.deepEqual(changedEntries(styleSaved, dataSaved), [chartPart, workbook].sort());
      const sheet = strFromU8(unzipSync(dataSaved[workbook])["xl/worksheets/sheet1.xml"]);
      assert.match(sheet, /<c r="B3"[^>]*><v>29<\/v><\/c>/);
      assert.match(sheet, /<c r="B4"[^>]*><v>-68<\/v><\/c>/);
      const edited = path.join(work, "已编辑的瀑布图.pptx");
      fs.copyFileSync(sample, edited);
      const afterData = digest();
      await reopenFromTree();
      await expect(bar(1)).toHaveAttribute("data-value", "29");
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      await insertChart("waterfall");
      await expect(waterfall).toHaveCount(2);
      assert.equal(digest(), afterData);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const inserted = unzipSync(fs.readFileSync(sample));
      const added = Object.keys(inserted).filter(part => !(part in dataSaved));
      assert.equal(added.filter(part => part.endsWith(".xml") &&
        strFromU8(inserted[part]).includes('layoutId="waterfall"')).length, 1);
      assert.equal(added.filter(part => part.endsWith(".xlsx")).length, 1);
      assert.deepEqual(Buffer.from(inserted[workbook]), Buffer.from(dataSaved[workbook]));
      await reopenFromTree();
      await expect(waterfall).toHaveCount(2);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: edited, inserted: sample, value: 29, workbookUnchangedByStyle: true,
        workbookUpdatedWithData: true, sourceUnchangedUntilSave: true, undoRedo: true,
        slideshow: true, reopened: true, authoredAndReopened: true }));
      return;
    }
    if (mode === "--chart-funnel") {
      const chart = editor.locator("#canvas .chart-object");
      const funnel = chart.locator("[data-chart-funnel]");
      const bars = funnel.locator("[data-chart-funnel-bar]");
      const categories = funnel.locator("[data-chart-funnel-category]");
      await expect(bars).toHaveCount(5);
      assert.deepEqual(await categories.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
        ["Inbound / Équipe", "Qualified", "Trial", "Offer", "Won"]);
      await expect(chart.getByText("Revenue pipeline", { exact: true })).toBeVisible();
      await expect(bars.nth(0)).toHaveAttribute("fill", /#296ba1/i);
      await expect(bars.nth(1)).toHaveAttribute("fill", /#d78f23/i);
      await expect(bars.nth(1)).toHaveAttribute("data-value", "75");
      const workbook = "ppt/embeddings/Microsoft_Excel_Worksheet.xlsx";
      const chartPart = "ppt/charts/chartEx1.xml";
      const before = unzipSync(fs.readFileSync(fixture));
      await chart.click();
      const style = editor.locator("#chartStyleEditor");
      const styleForm = style.getByRole("button", { name: "应用图表样式" });
      if (!(await styleForm.isVisible()))
        await style.getByText("图表样式", { exact: true }).click();
      await style.getByLabel("图表标题", { exact: true }).fill("管道状态");
      await style.getByLabel("系列填充", { exact: true }).fill("#327C75");
      await style.getByLabel("漏斗阶段", { exact: true }).selectOption("1");
      await style.getByLabel("阶段填充", { exact: true }).fill("#A23C7D");
      await style.getByLabel("显示类别轴标签", { exact: true }).uncheck();
      await style.getByLabel("显示数值标签", { exact: true }).check();
      const initialHeight = (await bars.first().boundingBox()).height;
      await style.getByLabel("阶段间距（%）", { exact: true }).fill("22");
      await styleForm.click();
      await expect(chart.getByText("管道状态", { exact: true })).toBeVisible();
      await expect(bars.nth(0)).toHaveAttribute("fill", /#327c75/i);
      await expect(bars.nth(1)).toHaveAttribute("fill", /#a23c7d/i);
      await expect(categories).toHaveCount(0);
      await expect(chart.getByText("75", { exact: true })).toBeVisible();
      assert.ok((await bars.first().boundingBox()).height < initialHeight);
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const styleSaved = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(before).sort(), Object.keys(styleSaved).sort());
      assert.deepEqual(Object.keys(before).filter(part =>
        !Buffer.from(before[part]).equals(Buffer.from(styleSaved[part]))), [chartPart]);
      const afterStyle = digest();
      await reopenFromTree();
      await expect(bars.nth(1)).toHaveAttribute("fill", /#a23c7d/i);
      await expect(categories).toHaveCount(0);
      await chart.click();
      const data = editor.locator("#chartEditor");
      const field = data.getByLabel("系列 1 · 类别 2", { exact: true });
      await field.fill("63");
      await data.getByRole("button", { name: "应用图表数据" }).click();
      await expect(bars.nth(1)).toHaveAttribute("data-value", "63");
      await editor.locator("#undo").click();
      await expect(bars.nth(1)).toHaveAttribute("data-value", "75");
      await editor.locator("#redo").click();
      await expect(bars.nth(1)).toHaveAttribute("data-value", "63");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame").getByText("63", { exact: true })).toBeVisible();
      await main.keyboard.press("Escape");
      assert.equal(digest(), afterStyle);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const dataSaved = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(styleSaved).sort(), Object.keys(dataSaved).sort());
      assert.deepEqual(Object.keys(styleSaved).filter(part =>
        !Buffer.from(styleSaved[part]).equals(Buffer.from(dataSaved[part]))).sort(), [chartPart, workbook].sort());
      const sheet = strFromU8(unzipSync(dataSaved[workbook])["xl/worksheets/sheet1.xml"]);
      assert.match(sheet, /<c r="B3"[^>]*><v>63<\/v><\/c>/);
      assert.match(sheet, /<c r="B2"[^>]*><v>120<\/v><\/c>/);
      await reopenFromTree();
      await expect(bars.nth(1)).toHaveAttribute("data-value", "63");
      const afterData = digest();
      const edited = path.join(work, "已编辑的漏斗图.pptx");
      fs.copyFileSync(sample, edited);
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      await insertChart("funnel");
      await expect(funnel).toHaveCount(2);
      assert.equal(digest(), afterData);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const inserted = unzipSync(fs.readFileSync(sample));
      const added = Object.keys(inserted).filter(part => !(part in dataSaved));
      assert.equal(added.filter(part => part.endsWith(".xml") &&
        strFromU8(inserted[part]).includes('layoutId="funnel"')).length, 1);
      assert.equal(added.filter(part => part.endsWith(".xlsx")).length, 1);
      assert.deepEqual(Buffer.from(inserted[workbook]), Buffer.from(dataSaved[workbook]));
      await reopenFromTree();
      await expect(funnel).toHaveCount(2);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: edited, inserted: sample, value: 63, workbookUnchangedByStyle: true,
        workbookUpdatedWithData: true, sourceUnchangedUntilSave: true, undoRedo: true,
        slideshow: true, reopened: true, authoredAndReopened: true }));
      return;
    }
    if (mode === "--chart-split-pie") {
      const canvas = editor.locator("#canvas");
      const chart = canvas.locator(".chart-object");
      const split = chart.locator("[data-chart-split-pie]");
      const aggregate = chart.locator("[data-chart-split-aggregate]");
      const detail = chart.locator('[data-chart-split-piece="detail"]');
      const legend = chart.locator("[data-chart-legend-category]");
      const checkDetail = async (expected) => {
        await expect(detail).toHaveCount(expected.length);
        assert.deepEqual(await detail.evaluateAll(nodes => nodes.map(node => Number(node.dataset.category))), expected);
      };
      await expect(split).toHaveAttribute("data-chart-split-pie", "pie");
      await checkDetail([3, 4]);
      await expect(legend).toHaveCount(5);
      await expect(aggregate).toHaveAttribute("data-value", "12");
      await chart.click();
      const styles = editor.locator("#chartStyleEditor");
      const group = styles.locator("summary").filter({ hasText: /^次图设置$/ });
      if (!(await group.isVisible())) await styles.getByText("图表样式", { exact: true }).click();
      await group.click();
      await styles.getByLabel("复合图类型", { exact: true }).selectOption("barOfPie");
      await styles.getByLabel("分组方式", { exact: true }).selectOption("cust");
      const custom = styles.getByRole("group", { name: "移到次图的分类" });
      await custom.getByLabel("East", { exact: true }).check();
      await custom.getByLabel("Other", { exact: true }).uncheck();
      await styles.getByLabel("次图尺寸（%）", { exact: true }).fill("75");
      await styles.getByLabel("主图与次图间距（%）", { exact: true }).fill("90");
      await styles.getByLabel("显示连接线", { exact: true }).check();
      await styles.getByLabel("连接线颜色", { exact: true }).fill("7E30A0");
      await styles.getByLabel("扇区", { exact: true }).selectOption({ label: "汇总扇区" });
      await styles.getByLabel("扇区颜色", { exact: true }).fill("#b83982");
      await styles.locator("summary").filter({ hasText: /^数据标签$/ }).click();
      await styles.getByLabel("显示类别名", { exact: true }).check();
      await styles.locator("summary").filter({ hasText: /^单点标签$/ }).click();
      await styles.getByLabel("标签数据点", { exact: true }).selectOption({ label: "汇总扇区" });
      await styles.getByLabel("单点标签文字", { exact: true }).fill("汇总 39");
      await styles.getByRole("button", { name: "应用图表样式" }).click();
      await expect(split).toHaveAttribute("data-chart-split-pie", "bar");
      await checkDetail([1, 3]);
      await expect(legend).toHaveCount(5);
      await expect(aggregate).toHaveAttribute("data-value", "39");
      await expect(aggregate).toHaveAttribute("fill", /#b83982/i);
      await expect(chart.locator("[data-chart-split-connector]").first()).toHaveAttribute("stroke", /#7e30a0/i);
      await expect(chart.getByText("汇总 39", { exact: true })).toBeVisible();
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame").getByText("汇总 39", { exact: true })).toBeVisible();
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const before = unzipSync(fs.readFileSync(fixture));
      const after = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort());
      assert.deepEqual(Object.keys(before).filter(part =>
        !Buffer.from(before[part]).equals(Buffer.from(after[part]))), ["ppt/charts/chart1.xml"]);
      await reopenFromTree();
      await expect(split).toHaveAttribute("data-chart-split-pie", "bar");
      await checkDetail([1, 3]);
      await expect(chart.getByText("汇总 39", { exact: true })).toBeVisible();
      const savedDigest = digest();
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      for (const [index, kind] of ["pieOfPie", "barOfPie"].entries()) {
        await insertChart(kind);
        await expect(split).toHaveCount(index + 2);
        await expect(split.last()).toHaveAttribute("data-chart-split-pie", index ? "bar" : "pie");
      }
      assert.equal(digest(), savedDigest);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, detail: [1, 3], aggregate: 39, workbookUnchanged: true, sourceUnchangedUntilSave: true, slideshow: true, reopened: true, authored: 2 }));
      return;
    }
    if (mode === "--chart-line-3d") {
      const canvas = editor.locator("#canvas");
      const chart = canvas.locator(".chart-object");
      const layer = chart.locator("[data-chart-line-3d]");
      const ribbon = layer.locator('[data-chart-line-ribbon="0"]').first();
      const marker = layer.locator('[data-series="0"][data-category="3"][data-value="-3"]');
      const guides = chart.locator("[data-chart-drop-line]");
      const labels = chart.locator("[data-chart-series-axis-label]");
      await expect(layer.locator("[data-chart-line-ribbon]")).toHaveCount(6);
      await expect(marker).toBeAttached();
      await expect(labels).toHaveCount(2);
      const initialPoints = await ribbon.getAttribute("points");
      const initialWidth = Number(await ribbon.getAttribute("stroke-width"));
      await chart.click();
      const styles = editor.locator("#chartStyleEditor");
      const view = styles.getByText("三维视图", { exact: true });
      if (!(await view.isVisible())) await styles.getByText("图表样式", { exact: true }).click();
      await view.click();
      await expect(styles.getByLabel("标记形状", { exact: true })).toHaveCount(0);
      await expect(styles.getByLabel("平滑曲线", { exact: true })).toHaveCount(0);
      const angle = styles.getByLabel("旋转（°）", { exact: true });
      await expect(angle).toHaveValue("28");
      await angle.fill("36");
      await styles.getByLabel("反转系列轴", { exact: true }).check();
      await styles.getByLabel("系列 1 颜色", { exact: true }).fill("#2f6090");
      await styles.locator("summary").filter({ hasText: /^系列填充$/ }).click();
      await styles.getByLabel("折线带 1 填充", { exact: true }).fill("3A7742");
      await styles.getByLabel("折线带 1 线宽（pt）", { exact: true }).fill("3.25");
      await styles.getByLabel("折线带 1 图例线型", { exact: true }).selectOption("dash");
      await styles.getByLabel("垂线", { exact: true }).check();
      await styles.getByLabel("垂线描边", { exact: true }).fill("7E30A0:2:dash");
      await styles.getByRole("button", { name: "应用图表样式" }).click();
      await expect.poll(() => ribbon.getAttribute("points")).not.toBe(initialPoints);
      await expect(ribbon).toHaveAttribute("fill", /#3a7742/i);
      await expect(ribbon).toHaveAttribute("stroke", /#2f6090/i);
      assert.equal(await ribbon.getAttribute("stroke-dasharray"), null);
      await expect(chart.locator('[data-chart-legend-line="0"]')).toHaveAttribute("stroke-dasharray", /[0-9]/);
      assert.ok(Number(await ribbon.getAttribute("stroke-width")) > initialWidth);
      await expect(guides).toHaveCount(8);
      const negativeGuide = chart.locator('[data-chart-drop-line="3"][data-chart-line-series="0"]');
      await expect(negativeGuide).toHaveAttribute("stroke", /#7e30a0/i);
      const pointX = Number(await marker.getAttribute("data-point-x"));
      const guideX = Number(await negativeGuide.getAttribute("x1"));
      assert.ok(Math.abs(pointX - guideX) < 0.01);
      const changedPoints = await ribbon.getAttribute("points");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator('#slideshowFrame [data-chart-line-ribbon="0"]').first()).toHaveAttribute("points", changedPoints);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      const sourceParts = unzipSync(fs.readFileSync(fixture));
      const savedParts = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(savedParts).sort(), Object.keys(sourceParts).sort());
      assert.deepEqual(Object.keys(sourceParts).filter(part =>
        !Buffer.from(sourceParts[part]).equals(Buffer.from(savedParts[part]))), ["ppt/charts/chart1.xml"]);
      await reopenFromTree();
      await expect(ribbon).toHaveAttribute("points", changedPoints);
      await expect(guides).toHaveCount(8);
      const savedDigest = digest();
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      await insertChart("line3D");
      await expect(layer).toHaveCount(2);
      await expect(layer.last().locator("[data-chart-line-ribbon]").first()).toBeAttached();
      assert.equal(digest(), savedDigest);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, signedValues: true, dropLines: true, ribbonColor: true, slideshow: true, sourceUnchangedUntilSave: true, workbookUnchanged: true, reopened: true, inserted: true }));
      return;
    }
    if (mode === "--chart-area-3d-lines") {
      const pages = editor.locator("#pages .thumb");
      const chart = editor.locator("#canvas .chart-object");
      const outlines = chart.locator('[data-chart-area-outline][data-chart-area-series="0"]');
      const guides = chart.locator("[data-chart-drop-line]");
      for (const index of [3, 4, 5, 9, 10, 11]) {
        await pages.nth(index).click();
        await expect(outlines.first()).toBeAttached();
        await expect(guides).toHaveCount(index === 3 || index === 9 ? 8 : 4);
        await expect(chart.locator("[data-chart-error-bar]")).toHaveCount(0);
      }
      await pages.nth(9).click();
      await chart.click();
      const styles = editor.locator("#chartStyleEditor");
      const dropStroke = styles.getByLabel("垂线描边", { exact: true });
      if (!(await dropStroke.isVisible())) await styles.getByText("图表样式", { exact: true }).click();
      await dropStroke.fill("7E30A0:2:dash");
      await styles.locator("summary").filter({ hasText: /^面积系列描边$/ }).click();
      await styles.getByLabel("面积系列描边", { exact: true }).fill("2F6090:2:dot");
      await styles.getByRole("button", { name: "应用图表样式" }).click();
      await expect(outlines.first()).toHaveAttribute("stroke", "#2F6090");
      await expect(guides.first()).toHaveAttribute("stroke", "#7E30A0");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame [data-chart-drop-line]").first()).toHaveAttribute("stroke", "#7E30A0");
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await pages.nth(9).click();
      await expect(outlines.first()).toHaveAttribute("stroke", "#2F6090");
      await expect(guides.first()).toHaveAttribute("stroke", "#7E30A0");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, variants: 6, projectedOutlines: true, dropLines: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-area-3d") {
      const pages = editor.locator("#pages .thumb");
      const chart = editor.locator("#canvas .chart-object");
      const layer = chart.locator("[data-chart-area-3d]");
      const face = layer.locator("[data-chart-area-face]").first();
      const depthLabels = chart.locator("[data-chart-series-axis-label]");
      for (const index of [3, 4, 5, 9, 10, 11]) {
        await pages.nth(index).click();
        const separated = index === 3 || index === 9;
        await expect(layer).toHaveAttribute("data-chart-area-depth-series", String(separated));
        await expect(depthLabels).toHaveCount(separated ? 2 : 0);
        for (const series of [0, 1]) {
          await expect(layer.locator(`[data-chart-area-series="${series}"]`).first()).toBeAttached();
        }
      }
      await pages.nth(9).click();
      const before = await face.getAttribute("points");
      await chart.click();
      const styles = editor.locator("#chartStyleEditor");
      const view = styles.getByText("三维视图", { exact: true });
      if (!(await view.isVisible())) await styles.getByText("图表样式", { exact: true }).click();
      await view.click();
      const angle = styles.getByLabel("旋转（°）", { exact: true });
      await expect(angle).toHaveValue("20");
      await angle.fill("36");
      await styles.getByLabel("反转系列轴", { exact: true }).check();
      await styles.getByLabel("显示系列轴标签", { exact: true }).uncheck();
      await styles.getByRole("button", { name: "应用图表样式" }).click();
      await expect.poll(() => face.getAttribute("points")).not.toBe(before);
      await expect(chart.locator("[data-chart-series-axis]")).toBeAttached();
      await expect(depthLabels).toHaveCount(0);
      const points = await face.getAttribute("points");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame [data-chart-area-face]").first()).toHaveAttribute("points", points);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await pages.nth(9).click();
      await expect(face).toHaveAttribute("points", points);
      await expect(chart.locator("[data-chart-series-axis]")).toBeAttached();
      await expect(depthLabels).toHaveCount(0);
      const savedDigest = digest();
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      for (const [index, kind] of ["area3D", "areaStacked3D", "areaPercentStacked3D"].entries()) {
        await insertChart(kind);
        await expect(chart).toHaveCount(index + 2);
        await expect(chart.last().locator("[data-chart-area-3d]")).toHaveAttribute(
          "data-chart-area-depth-series", String(index === 0));
      }
      assert.equal(digest(), savedDigest);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, variants: 6, authored: 3, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-bar-3d-shapes") {
      const pages = editor.locator("#pages .thumb");
      const shape = editor.locator("#canvas .chart-object");
      const locate = (scope, preset, series) =>
        scope.locator(`[data-chart-bar-shape="${preset}"][data-series="${series}"]`);
      await pages.nth(3).click();
      await expect(locate(shape, "coneToMax", 0)).toHaveCount(4);
      await shape.click();
      const styles = editor.locator("#chartStyleEditor");
      const view = styles.getByText("三维视图", { exact: true });
      if (!(await view.isVisible())) await styles.getByText("图表样式", { exact: true }).click();
      await view.click();
      await styles.getByLabel("柱条形状（全部系列）").selectOption("pyramid");
      await styles.getByText("各系列形状", { exact: true }).click();
      await styles.getByLabel(/^系列 2 · .+ 形状$/).selectOption("cylinder");
      await styles.getByRole("button", { name: "应用图表样式" }).click();
      await expect(locate(shape, "pyramid", 0)).toHaveCount(4);
      await expect(locate(shape, "cylinder", 1)).toHaveCount(4);
      await editor.locator("#startSlideshow").click();
      await expect(locate(editor.locator("#slideshowFrame"), "cylinder", 1)).toHaveCount(4);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await pages.nth(3).click();
      await expect(locate(shape, "pyramid", 0)).toHaveCount(4);
      await expect(locate(shape, "cylinder", 1)).toHaveCount(4);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, mixedShapes: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-bar-3d") {
      const pages = editor.locator("#pages .thumb");
      const shape = editor.locator("#canvas .chart-object");
      const face = shape.locator("[data-chart-bar-face]").first();
      const paths = [];
      for (const [index, rotation] of [28, 32].entries()) {
        await pages.nth(index).click();
        await expect(face).toBeAttached();
        const before = await face.getAttribute("points");
        await shape.click();
        const styles = editor.locator("#chartStyleEditor");
        const view = styles.getByText("三维视图", { exact: true });
        if (!(await view.isVisible())) await styles.getByText("图表样式", { exact: true }).click();
        await view.click();
        const angle = styles.getByLabel("旋转（°）", { exact: true });
        await expect(angle).toHaveValue(String(rotation));
        await angle.fill("44");
        await styles.getByRole("button", { name: "应用图表样式" }).click();
        await expect.poll(() => face.getAttribute("points")).not.toBe(before);
        paths.push(await face.getAttribute("points"));
      }
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame [data-chart-bar-face]").first()).toHaveAttribute("points", paths[1]);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      for (const [index, points] of paths.entries()) {
        await pages.nth(index).click();
        await expect(face).toHaveAttribute("points", points);
      }
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ saved: sample, bar3D: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-pie3d") {
      const shape = editor.locator("#canvas .chart-object");
      const surface = shape.locator("[data-chart-pie-surface]").first();
      const pathBefore = await surface.getAttribute("d");
      await expect(shape.locator("[data-chart-pie-wall]").first()).toBeAttached();
      await shape.click();
      const styles = editor.locator("#chartStyleEditor");
      await styles.getByText("图表样式", {exact:true}).click();
      await expect(styles.getByLabel("仰角（°）", {exact:true})).toHaveValue("65");
      await styles.getByLabel("仰角（°）", {exact:true}).fill("35");
      await styles.getByLabel("旋转（°）", {exact:true}).fill("80");
      await styles.getByLabel("扇区描边", {exact:true}).fill("147A60:1.5:dot");
      await styles.getByRole("button", {name:"应用图表样式"}).click();
      await expect.poll(() => surface.getAttribute("d")).not.toBe(pathBefore);
      await expect(surface).toHaveAttribute("stroke","#147A60");
      const path = await surface.getAttribute("d");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame [data-chart-pie-surface]").first()).toHaveAttribute("d",path);
      await expect(editor.locator("#slideshowFrame [data-chart-pie-surface]").first()).toHaveAttribute("stroke","#147A60");
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect(surface).toHaveAttribute("d",path);
      await expect(surface).toHaveAttribute("stroke","#147A60");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({pie3D:true, slideshow:true, sourceUnchangedUntilSave:true, reopened:true}));
      return;
    }
    if (mode === "--chart-axis-crossing") {
      const canvas = editor.locator("#canvas");
      const category = canvas.locator("[data-chart-category-axis]");
      const value = canvas.locator("[data-chart-value-axis]");
      await expect(category).toBeAttached();
      const before = [await category.getAttribute("y1"), await value.getAttribute("x1")];
      await canvas.locator(".chart-object").click();
      const panel = editor.locator("#chartStyleEditor");
      await panel.getByText("图表样式", {exact:true}).click();
      const categoryControl = panel.getByLabel(/^(类别轴|横轴)交点$/);
      const valueControl = panel.getByLabel(/^(数值轴|纵轴)交点$/);
      await expect(categoryControl).toHaveValue("value");
      await expect(valueControl).toHaveValue("max");
      await categoryControl.selectOption("min");
      await valueControl.selectOption("value");
      await panel.getByLabel(/^交点(类别序号|横坐标)$/).fill("1");
      await panel.getByRole("button", {name:"应用图表样式"}).click();
      await expect.poll(() => category.getAttribute("y1")).not.toBe(before[0]);
      await expect.poll(() => value.getAttribute("x1")).not.toBe(before[1]);
      const after = [await category.getAttribute("y1"), await value.getAttribute("x1")];
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame [data-chart-category-axis]")).toHaveAttribute("y1",after[0]);
      await expect(editor.locator("#slideshowFrame [data-chart-value-axis]")).toHaveAttribute("x1",after[1]);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect(category).toHaveAttribute("y1",after[0]);
      await expect(value).toHaveAttribute("x1",after[1]);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({axisCrossing:true, sourceUnchangedUntilSave:true, slideshow:true,reopened:true}));
      return;
    }
    if (mode === "--chart-secondary-label-position") {
      const canvas = editor.locator("#canvas");
      const category = canvas.locator("[data-chart-secondary-category-label]").first();
      const value = canvas.locator("[data-chart-secondary-tick]").first();
      const axis = canvas.locator("[data-chart-secondary-axis]");
      const before = +await category.getAttribute("y");
      await expect(value).toHaveCount(0);
      await expect(axis).toBeAttached();
      await canvas.locator(".chart-object").click();
      const styles = editor.locator("#chartStyleEditor");
      await styles.getByText("图表样式",{exact:true}).click();
      await styles.getByText("次坐标轴",{exact:true}).click();
      await styles.getByLabel("次类别轴标签位置").selectOption("high");
      await styles.getByLabel("次数值轴标签位置").selectOption("nextTo");
      await styles.getByRole("button",{name:"应用图表样式"}).click();
      await expect(value).toBeAttached();
      await expect.poll(async () => +await category.getAttribute("y")).toBeLessThan(before);
      assert.ok(+await value.getAttribute("x") > +await axis.getAttribute("x1"));
      const y = await category.getAttribute("y");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame [data-chart-secondary-category-label]").first()).toHaveAttribute("y",y);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect(category).toHaveAttribute("y",y);
      await expect(value).toBeAttached();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({secondaryAxisLabels:true, slideshow:true, sourceUnchangedUntilSave:true, reopened:true}));
      return;
    }
    if (mode === "--chart-axis-label-position") {
      const canvas = editor.locator("#canvas");
      const category = canvas.locator("[data-chart-category-label]").first();
      const ticks = canvas.locator("[data-chart-value-tick]");
      const high = Number(await category.getAttribute("y"));
      await expect(ticks).toHaveCount(0);
      await expect(canvas.locator("[data-chart-value-axis]")).toBeAttached();
      await canvas.locator(".chart-object").click();
      const panel = editor.locator("#chartStyleEditor");
      await panel.getByText("图表样式", { exact: true }).click();
      const categoryPosition = panel.getByLabel(/^(类别轴|横轴)标签位置$/);
      await expect(categoryPosition).toHaveValue("high");
      await categoryPosition.selectOption("low");
      await panel.getByLabel("数值轴标签位置").selectOption("nextTo");
      await panel.getByRole("button", { name: "应用图表样式" }).click();
      await expect(ticks.first()).toBeAttached();
      await expect.poll(async () => Number(await category.getAttribute("y"))).toBeGreaterThan(high);
      const reopenedY = await category.getAttribute("y");
      const firstTick = await ticks.first().textContent();
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame [data-chart-value-tick]").first()).toHaveText(firstTick);
      await main.keyboard.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect(category).toHaveAttribute("y", reopenedY);
      await expect(ticks.first()).toHaveText(firstTick);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ axisLabelsMoved: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-axis-title-font-edit" || mode === "--chart-secondary-title-font") {
      const secondary = mode === "--chart-secondary-title-font";
      const canvas = editor.locator("#canvas");
      const category = canvas.locator(`[data-chart-axis-title="${secondary ? "secondary-category" : "category"}"]`);
      const value = canvas.locator(`[data-chart-axis-title="${secondary ? "secondary" : "value"}"]`);
      await expect(category).toHaveAttribute("fill", "#783F91");
      await expect(value).toHaveAttribute("fill", "#145C41");
      await canvas.locator(".chart-object").click();
      const panel = editor.locator("#chartStyleEditor");
      await panel.getByText("图表样式", {exact: true}).click();
      if (secondary) await panel.getByText("次坐标轴", {exact: true}).click();
      const title = secondary ? "次轴标题" : "数值轴标题";
      await panel.getByText(title + "样式", {exact: true}).click();
      await panel.getByLabel(title + "颜色", {exact: true}).fill("#372A6B");
      await panel.getByRole("button", {name: "应用图表样式"}).click();
      await expect(value).toHaveAttribute("fill", "#372A6B");
      await expect(category).toHaveAttribute("fill", "#783F91");
      const checkSecondaryTicks = async container => {
        const ticks = container.locator("[data-chart-secondary-tick]");
        await expect(ticks.first()).toHaveAttribute("fill", "#BE2548");
        const maxError = await ticks.evaluateAll(nodes => Math.max(...nodes.map((node, index) => {
          const mark = node.ownerSVGElement.querySelectorAll('[data-chart-axis-tick="secondary-major"]')[index];
          const style = getComputedStyle(node);
          const context = document.createElement("canvas").getContext("2d");
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const { actualBoundingBoxAscent, actualBoundingBoxDescent } = context.measureText(node.textContent);
          const center = Number(node.getAttribute("y")) + (actualBoundingBoxDescent - actualBoundingBoxAscent) / 2;
          return Math.abs(center - Number(mark.getAttribute("y1")));
        })));
        assert.ok(maxError < 0.5, `次轴刻度文字偏离 ${maxError}`);
      };
      if (secondary) {
        await checkSecondaryTicks(canvas);
        await editor.locator("#startSlideshow").click();
        await checkSecondaryTicks(editor.locator("#slideshowFrame"));
        await main.keyboard.press("Escape");
      }
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect(value).toHaveAttribute("fill", "#372A6B");
      await expect(category).toHaveAttribute("fill", "#783F91");
      if (secondary) await checkSecondaryTicks(canvas);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, titleFontEdited: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-axis-title-style" || mode === "--chart-axis-title-rich" || mode === "--chart-axis-title-reflow") {
      const rich = mode === "--chart-axis-title-rich";
      const reflow = mode === "--chart-axis-title-reflow";
      const check = async (container) => {
        const category = container.locator('[data-chart-axis-title="category"]');
        const value = container.locator('[data-chart-axis-title="value"]');
        if (reflow) {
          const lines = category.locator(":scope > tspan");
          await expect(lines).toHaveText(["验", "收阶", "段更新"]);
          const green = category.locator('tspan[fill="#08714F"]');
          await expect(green).toHaveText(["阶", "段更新"]);
          await expect(green.first()).toHaveCSS("font-style", "italic");
          await expect(green.last()).toHaveCSS("text-decoration-line", "underline");
          await expect(container.locator("[data-chart-title-effect-layer]")).toHaveAttribute("filter", /^url\(/);
        } else if (rich) {
          const spans = category.locator(":scope > tspan > tspan");
          await expect(spans).toHaveText(["验收", "阶段更新"]);
          await expect(spans.nth(1)).toHaveAttribute("fill", "#08714F");
          await expect(spans.nth(1)).toHaveCSS("font-style", "italic");
          await expect(spans.nth(1)).toHaveCSS("text-decoration-line", "underline");
          await expect(container.locator("[data-chart-title-effect-layer]")).toHaveAttribute("filter", /^url\(/);
        } else {
          await expect(category.locator("tspan")).toHaveCount(2);
        }
        await expect(category).toHaveAttribute("fill", "#274868");
        await expect(category).toHaveCSS("font-family", /Georgia/);
        await expect(category).toHaveCSS("font-weight", "400");
        await expect(value).toHaveAttribute("fill", "#9D3825");
        await expect(value).toHaveCSS("font-weight", "700");
        assert.ok(Number(await category.getAttribute("font-size")) > Number(await value.getAttribute("font-size")));
      };
      await check(editor.locator("#canvas"));
      await editor.locator("#startSlideshow").click();
      await check(editor.locator("#slideshowFrame"));
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, axisTitleFonts: true, playback: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-axis-title-spacing") {
      const check = async (container) => {
        const title = container.locator('[data-chart-axis-title="category"]');
        await expect(title.locator("tspan")).toHaveCount(2);
        const gaps = await title.evaluate(node => {
          const svg = node.ownerSVGElement;
          const labels = [...svg.querySelectorAll("[data-chart-category-label]")];
          const legend = [...svg.querySelectorAll("[data-chart-legend-series]")];
          const { top, bottom } = node.getBoundingClientRect();
          return [
            top - Math.max(...labels.map(label => label.getBoundingClientRect().bottom)),
            Math.min(...legend.map(entry => entry.getBoundingClientRect().top)) - bottom,
          ];
        });
        assert.ok(gaps.every(gap => gap >= 1), JSON.stringify(gaps));
        return gaps;
      };
      const edit = await check(editor.locator("#canvas"));
      await editor.locator("#startSlideshow").click();
      const playback = await check(editor.locator("#slideshowFrame"));
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, edit, playback, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-bar-category-offset" || mode === "--chart-bar-category-rotation") {
      const rotate = mode === "--chart-bar-category-rotation";
      const canvas = editor.locator("#canvas");
      const gap = container => container.locator("[data-chart-category-label]").first().evaluate(label => {
        const plot = label.ownerSVGElement.querySelector("[data-chart-plot-fill]").getBBox();
        if (label.getAttribute("text-anchor") !== "start") throw Error("反向条形图的标签应在右侧");
        return label.getBBox().x - plot.x - plot.width;
      });
      const open = async () => {
        await canvas.locator(".chart-object").click();
        const styles = editor.locator("#chartStyleEditor");
        const summary = styles.getByText("图表样式", {exact: true});
        if (!await summary.evaluate(node => node.parentElement.open)) await summary.click();
        return styles;
      };
      const renderedAngle = container => container.locator("[data-chart-category-label]").first().evaluate(label => {
        const matrix = label.transform.baseVal.consolidate().matrix;
        return Math.round(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI);
      });
      const measure = rotate ? renderedAngle : gap;
      const before = await measure(canvas);
      const styles = await open();
      const field = "类别标签" + (rotate ? "角度（°）" : "间距（%）");
      const input = styles.getByLabel(field, {exact: true});
      await expect(input).toHaveValue(rotate ? "35" : "250");
      await input.fill(rotate ? "-60" : "500");
      const [response] = await Promise.all([
        main.waitForResponse(res => res.request().postDataJSON()?.op === "set"),
        styles.getByRole("button", {name: "应用图表样式"}).click(),
      ]);
      assert.ok(response.ok(), await response.text());
      if (rotate) await expect.poll(() => measure(canvas)).toBe(-60);
      else await expect.poll(() => measure(canvas)).toBeGreaterThan(before + 5);
      const after = await measure(canvas);
      await editor.locator("#startSlideshow").click();
      const playback = await measure(editor.locator("#slideshowFrame"));
      assert.ok(rotate ? playback === after : playback > 12);
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await expect((await open()).getByLabel(field, {exact: true})).toHaveValue(rotate ? "-60" : "500");
      assert.ok(Math.abs(await measure(canvas) - after) < 1);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({rightPane: true, before, after, sourceUnchangedUntilSave: true, reopened: true}));
      return;
    }
    if (mode === "--chart-axis-font-fit") {
      const check = async (container) => {
        const labels = container.locator('[data-chart-value-tick][fill="#442222"]');
        await expect(labels.first()).toBeVisible();
        return labels.evaluateAll(ticks => Math.min(...ticks.map(tick => tick.getBBox().x)));
      };
      const editorX = await check(editor.locator("#canvas"));
      assert.ok(editorX >= 2, `编辑区标签越界：${editorX}`);
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const playbackX = await check(editor.locator("#slideshowFrame"));
      assert.ok(playbackX >= 2, `放映标签越界：${playbackX}`);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, editorX, playbackX, sourceUnchanged: true }));
      return;
    }
    if (mode === "--rename-group" || mode === "--rename-table") {
      const table = mode === "--rename-table";
      const openObjects = async () => {
        await expect(editor.locator("#pages .thumb").first()).toBeVisible();
        const button = editor.locator("#showObjects");
        if (!(await button.isVisible()))
          await editor.getByRole("button", { name: "对象", exact: true }).click();
        await button.click();
      };
      const objects = editor.locator("#objectList");
      const name = table ? "Desktop 验收表格" : "Desktop 验收组合";
      const checkContents = async () => {
        if (table) {
          const canvas = editor.locator("#canvas");
          for (const text of ["阶段", "状态", "验收", "通过"])
            await expect(canvas.getByText(text, { exact: true })).toBeVisible();
        } else {
          await expect(objects.locator(".object-list-children button")).toHaveCount(2);
        }
      };
      await openObjects();
      await objects.getByRole("button", { name: table ? /^新表格/ : /^新组合/ }).dblclick();
      await editor.getByRole("textbox", { name: "对象名称" }).fill(name);
      await editor.locator("#slideNameForm button[type=submit]").click();
      await expect(objects.getByRole("button", { name, exact: true })).toBeVisible();
      await checkContents();
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openObjects();
      await expect(objects.getByRole("button", { name, exact: true })).toBeVisible();
      await checkContents();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, renamedObject: name, contentsPreserved: true, reopened: true }));
      return;
    }
    if (mode === "--morph-transition") {
      const pages = editor.locator("#pages .thumb");
      const openObjects = async () => {
        const category = editor.getByRole("button", { name: "对象", exact: true });
        if (await category.isVisible()) await category.click();
        const button = editor.locator("#showObjects");
        if (await button.getAttribute("aria-expanded") !== "true") await button.click();
      };
      const name = "!!Desktop-Morph";
      for (const number of [0, 1]) {
        await pages.nth(number).click();
        await openObjects();
        await editor.locator("#objectList").getByRole("button", { name: /^!!Shape/ }).click();
        await editor.locator("#renameObject").click();
        await editor.getByRole("textbox", { name: "对象名称" }).fill(name);
        await editor.locator("#slideNameForm button[type=submit]").click();
        await expect(editor.locator("#objectList").getByRole("button", { name, exact: true })).toBeVisible();
      }
      const openMorph = async () => {
        await pages.nth(3).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openMorph();
      await expect(editor.locator("#transitionEffect")).toHaveValue("morph");
      const option = editor.locator("#transitionMorphOption");
      await expect(option).toHaveValue("byChar");
      await option.selectOption("byWord");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.first().click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const token = editor.locator('#slideshowFrame [data-morph-token="Alpha"]').last();
      await slideshow.press("ArrowRight");
      const outlines = editor.locator("#slideshowFrame [data-morph-outline] > path");
      await expect(outlines).toHaveCount(2);
      await expect(outlines.first()).toHaveCSS("d", /^path\(/);
      await slideshow.press("ArrowRight");
      await expect(outlines).toHaveCount(0);
      await expect(token).toHaveCSS("translate", /^-?[\d.]+px/);
      await slideshow.press("ArrowRight");
      await expect(editor.locator('#slideshowFrame [data-morph-token="🙂"]')).toHaveCount(2);
      await expect(token).toHaveCount(1);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await pages.first().click();
      await openObjects();
      await expect(editor.locator("#objectList").getByRole("button", { name, exact: true })).toBeVisible();
      await openMorph();
      await expect(editor.locator("#transitionEffect")).toHaveValue("morph");
      await expect(option).toHaveValue("byWord");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, morph: "byWord", named: true, tokenMotion: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--depth-transitions") {
      const pages = editor.locator("#pages .thumb");
      const openShred = async () => {
        await pages.nth(4).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openShred();
      await expect(editor.locator("#transitionEffect")).toHaveValue("shred");
      const pattern = editor.locator("#transitionShredPattern");
      await expect(pattern).toHaveValue("strip");
      await pattern.selectOption("rectangle");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.nth(2).click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const frame = editor.locator("#slideshowFrame");
      const sheets = frame.locator(".sheet");
      await slideshow.press("ArrowRight");
      await expect(frame.locator(".show-transition-backdrop")).toHaveCount(2);
      await slideshow.press("ArrowRight");
      await expect(frame.locator(".show-transition-backdrop")).toHaveCount(0);
      await expect(sheets).toHaveCount(6);
      await expect(sheets.last()).toHaveCSS("clip-path", /^polygon\(/);
      await slideshow.press("ArrowLeft");
      await expect(sheets).toHaveCount(2);
      await expect(frame.locator(".show-transition-backdrop")).toHaveCount(2);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openShred();
      await expect(editor.locator("#transitionEffect")).toHaveValue("shred");
      await expect(pattern).toHaveValue("rectangle");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, flythrough: true, shred: "rectangle", sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--pattern-transitions") {
      const pages = editor.locator("#pages .thumb");
      const openGlitter = async () => {
        await pages.nth(4).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openGlitter();
      await expect(editor.locator("#transitionEffect")).toHaveValue("glitter");
      const pattern = editor.locator("#transitionGlitterPattern");
      await expect(pattern).toHaveValue("diamond");
      await pattern.selectOption("hexagon");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.nth(2).click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const frame = editor.locator("#slideshowFrame");
      const current = frame.locator(".sheet").last();
      await slideshow.press("ArrowRight");
      await expect(current).toHaveCSS("clip-path", /^path\(/);
      await slideshow.press("ArrowRight");
      await expect(frame.locator("[data-transition-glitter]")).toHaveCount(1);
      await expect(current).toHaveCSS("clip-path", /^path\(/);
      await slideshow.press("ArrowLeft");
      await expect(frame.locator("[data-transition-glitter]")).toHaveCount(0);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openGlitter();
      await expect(editor.locator("#transitionEffect")).toHaveValue("glitter");
      await expect(pattern).toHaveValue("hexagon");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, glitter: "hexagon", honeycomb: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--spatial-transitions") {
      const pages = editor.locator("#pages .thumb");
      const openPrism = async () => {
        await pages.nth(3).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openPrism();
      await expect(editor.locator("#transitionEffect")).toHaveValue("prism");
      const inverted = editor.locator("#transitionPrismInverted");
      await expect(inverted).toBeChecked();
      await inverted.uncheck();
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.nth(2).click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const frame = editor.locator("#slideshowFrame");
      await slideshow.press("ArrowRight");
      await expect(frame.locator(".show-transition-backdrop")).toHaveCount(2);
      await expect(frame.locator(".sheet").last()).toHaveCSS("transform", /^matrix3d\(/);
      await slideshow.press("ArrowRight");
      await expect(frame.locator(".show-transition-backdrop")).toHaveCount(0);
      await expect(frame.locator(".sheet").last()).toHaveCSS("clip-path", /^path\(/);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openPrism();
      await expect(editor.locator("#transitionEffect")).toHaveValue("prism");
      await expect(editor.locator("#transitionPrismContent")).toBeChecked();
      await expect(inverted).not.toBeChecked();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, prismContent: true, prismInverted: false, vortex: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--hinged-transitions") {
      const pages = editor.locator("#pages .thumb");
      const openWindow = async () => {
        await pages.nth(2).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openWindow();
      await expect(editor.locator("#transitionEffect")).toHaveValue("window");
      const direction = editor.locator("#transitionDirection");
      await expect(direction).toHaveValue("horz");
      await direction.selectOption("vert");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.nth(1).click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const sheets = editor.locator("#slideshowFrame > .sheet");
      await slideshow.press("ArrowRight");
      await expect(sheets).toHaveCount(3);
      await expect(sheets.nth(1)).toHaveCSS("clip-path", "inset(0px 50% 0px 0px)");
      await expect(sheets.nth(1)).toHaveCSS("transform", /^matrix3d\(/);
      await slideshow.press("ArrowRight");
      await expect(sheets).toHaveCount(2);
      await expect(sheets.last()).toHaveCSS("transform", /^matrix3d\(/);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openWindow();
      await expect(editor.locator("#transitionEffect")).toHaveValue("window");
      await expect(direction).toHaveValue("vert");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, window: "vert", flip: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--sliding-transitions") {
      const pages = editor.locator("#pages .thumb");
      const openReveal = async () => {
        await pages.nth(5).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openReveal();
      await expect(editor.locator("#transitionEffect")).toHaveValue("reveal");
      const black = editor.locator("#transitionThroughBlack");
      await expect(black).toBeChecked();
      await black.uncheck();
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.nth(2).click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const frame = editor.locator("#slideshowFrame");
      const current = frame.locator(".sheet").last();
      await slideshow.press("ArrowRight");
      await expect(current).toHaveCSS("transform", /^matrix3d\(/);
      await expect(current).toHaveCSS("-webkit-box-reflect", /^below /);
      await slideshow.press("ArrowRight");
      await expect(current).toHaveCSS("-webkit-box-reflect", "none");
      await expect(current).toHaveCSS("transform", /^matrix\(/);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openReveal();
      await expect(editor.locator("#transitionEffect")).toHaveValue("reveal");
      await expect(black).not.toBeChecked();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, reflection: true, throughBlack: false, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--basic-transitions") {
      const pages = editor.locator("#pages .thumb");
      const openFlash = async () => {
        await pages.nth(2).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openFlash();
      await expect(editor.locator("#transitionEffect")).toHaveValue("flash");
      const duration = editor.locator("#transitionDuration");
      await duration.fill("1800");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.first().click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const frame = editor.locator("#slideshowFrame");
      const current = frame.locator(".sheet").last();
      await slideshow.press("ArrowRight");
      await expect(current).toHaveCSS("clip-path", /^path\(/);
      await slideshow.press("ArrowRight");
      await expect(frame).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await slideshow.press("ArrowRight");
      await expect(frame).toHaveCSS("background-color", "rgb(0, 0, 0)");
      await expect(current).toHaveCSS("transform", /^matrix\(/);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openFlash();
      await expect(editor.locator("#transitionEffect")).toHaveValue("flash");
      await expect(duration).toHaveValue("1800");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, flash: 1800, playback: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--band-transitions") {
      const pages = editor.locator("#pages .thumb");
      const openTransition = async () => {
        await pages.nth(3).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openTransition();
      await expect(editor.locator("#transitionEffect")).toHaveValue("comb");
      const direction = editor.locator("#transitionDirection");
      await expect(direction).toHaveValue("vert");
      await direction.selectOption("horz");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.nth(2).click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      const sheets = editor.locator("#slideshowFrame > .sheet");
      await slideshow.press("ArrowRight");
      await expect(sheets).toHaveCount(4);
      await expect(sheets.last()).toHaveCSS("transform", /^matrix\(1, 0, 0, 1, -[\d.]+, 0\)$/);
      await slideshow.press("ArrowRight");
      await expect(sheets).toHaveCount(2);
      await expect(sheets.last()).toHaveCSS("clip-path", /^polygon\(/);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openTransition();
      await expect(editor.locator("#transitionEffect")).toHaveValue("comb");
      await expect(direction).toHaveValue("horz");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, comb: "horz", playback: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--box-transition") {
      const pages = editor.locator("#pages .thumb");
      const openTransition = async () => {
        await pages.nth(1).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await openTransition();
      await expect(editor.locator("#transitionEffect")).toHaveValue("box");
      const direction = editor.locator("#transitionDirection");
      await expect(direction).toHaveValue("in");
      await direction.selectOption("out");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.first().click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      await slideshow.press("ArrowRight");
      await expect(editor.locator("#slideshowFrame .sheet").first()).toHaveCSS("clip-path", /^inset\(/);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openTransition();
      await expect(editor.locator("#transitionEffect")).toHaveValue("box");
      await expect(direction).toHaveValue("out");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, box: "out", playback: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--wheel-transition") {
      const pages = editor.locator("#pages .thumb");
      const openTransition = async () => {
        await pages.nth(1).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      const spokes = editor.locator("#transitionSpokes");
      await openTransition();
      await expect(editor.locator("#transitionEffect")).toHaveValue("wheelReverse");
      await expect(spokes).toHaveValue("2");
      await spokes.selectOption("4");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.first().click();
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshow");
      await slideshow.press("ArrowRight");
      const slide = editor.locator("#slideshowFrame .sheet").last();
      await expect(slide).toHaveCSS("clip-path", /^polygon\(/);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await openTransition();
      await expect(editor.locator("#transitionEffect")).toHaveValue("wheelReverse");
      await expect(spokes).toHaveValue("4");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, direction: "counterclockwise", spokes: 4, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--shape-transitions") {
      const pages = editor.locator("#pages .thumb");
      const stage = editor.locator("#slideshowFrame");
      const slideshow = editor.locator("#slideshow");
      const current = stage.locator(".sheet").last();
      const openTransition = async () => {
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.locator("#showTransition").click();
      };
      await pages.nth(1).click();
      await openTransition();
      await expect(editor.locator("#transitionEffect")).toHaveValue("circle");
      await editor.locator("#transitionDuration").fill("1600");
      await editor.locator("#applyTransition").click();
      await expect(editor.locator("#transitionDialog")).toBeHidden();
      await pages.first().click();
      await editor.locator("#startSlideshow").click();
      await slideshow.press("ArrowRight");
      await expect.poll(() => current.evaluate((node) => node.getAnimations()[0]?.effect.getTiming().duration)).toBe(1600);
      await expect(current).toHaveCSS("clip-path", /^circle\(/);
      await slideshow.press("ArrowRight");
      await expect(current).toHaveCSS("clip-path", /^polygon\(/);
      await slideshow.press("ArrowRight");
      await expect(current).toHaveCSS("clip-path", /^polygon\(/);
      await slideshow.press("ArrowRight");
      await expect(current).toHaveCSS("clip-path", /^polygon\(/);
      await slideshow.press("ArrowRight");
      await expect(current).toHaveCSS("clip-path", /^inset\(/);
      await slideshow.press("ArrowRight");
      await expect(stage.locator(".sheet").first()).toHaveCSS("clip-path", /^inset\(/);
      await slideshow.press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await pages.nth(1).click();
      await openTransition();
      await expect(editor.locator("#transitionEffect")).toHaveValue("circle");
      await expect(editor.locator("#transitionDuration")).toHaveValue("1600");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ circle: true, diamond: true, wedge: true, plus: true, zoom: true, rightPane: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--picture-luminance") {
      const picture = editor.locator("#canvas .picture-window");
      await picture.click();
      const form = editor.locator("#pictureAppearanceEditor");
      const brightness = form.locator('[name="brightness"]');
      const contrast = form.locator('[name="contrast"]');
      await expect(brightness).toHaveValue("5");
      await expect(contrast).toHaveValue("-50");
      await brightness.fill("-20");
      await form.getByRole("button", { name: "应用图片外观" }).click();
      await expect(picture.locator("feComponentTransfer").first().locator("feFuncR")).toHaveAttribute("slope", "0.8");
      await expect(picture.locator("feComponentTransfer").last().locator("feFuncR")).toHaveAttribute("slope", "0.5");
      await editor.locator("#startSlideshow").click();
      await expect(editor.locator("#slideshowFrame .picture-window feComponentTransfer")).toHaveCount(2);
      await editor.locator("#slideshowFrame").press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      await reopenFromTree();
      await picture.click();
      await expect(brightness).toHaveValue("-20");
      await expect(contrast).toHaveValue("-50");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ brightness: -20, contrast: -50, rightPane: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--picture-duotone") {
      const picture = editor.locator("#canvas .picture-window");
      const verifyColor = async (target, color) => {
        await expect(target.locator("feColorMatrix")).toBeAttached();
        await expect.poll(async () => {
          const png = await target.screenshot();
          return target.evaluate(async (_, base64) => {
            const bytes = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
            const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
            const context = document.createElement("canvas").getContext("2d");
            context.drawImage(image, -(image.width >> 1), -(image.height >> 1));
            image.close();
            return Array.from(context.getImageData(0, 0, 1, 1).data);
          }, png.toString("base64"));
        }).toEqual([...color, 255]);
      };
      await verifyColor(picture, [74, 90, 106]);
      await picture.click();
      const form = editor.locator("#pictureAppearanceEditor");
      await expect(form.locator("#pictureColorMode")).toHaveValue("duotone");
      await form.locator("#pictureLight").fill("#102030");
      await form.getByRole("button", { name: "应用图片外观" }).click();
      await verifyColor(picture, [16, 32, 48]);
      await editor.locator("#startSlideshow").click();
      await verifyColor(editor.locator("#slideshowFrame .picture-window"), [16, 32, 48]);
      await editor.locator("#slideshowFrame").press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      assert.notEqual(digest(), initial);
      await reopenFromTree();
      await verifyColor(picture, [16, 32, 48]);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ pixels: [[74, 90, 106], [16, 32, 48]], rightPane: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--picture-bilevel") {
      const raster = editor.locator("#canvas .picture-filtered-raster");
      const pixel = (target) => target.evaluate((canvas) =>
        Array.from(canvas.getContext("2d")
          .getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data));
      const verifyPixel = async (target, value) =>
        expect.poll(() => pixel(target)).toEqual([value, value, value, 255]);
      await verifyPixel(raster, 0);
      await editor.locator("#canvas .picture-window").click();
      const form = editor.locator("#pictureAppearanceEditor");
      await expect(form.locator("#pictureColorMode")).toHaveValue("bilevel");
      const threshold = form.locator("#pictureThreshold");
      await expect(threshold).toHaveValue("45");
      await threshold.fill("10");
      await form.getByRole("button", { name: "应用图片外观" }).click();
      await verifyPixel(raster, 255);
      await editor.locator("#startSlideshow").click();
      await verifyPixel(editor.locator("#slideshowFrame .picture-filtered-raster"), 255);
      await editor.locator("#slideshowFrame").press("Escape");
      assert.equal(digest(), initial);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      assert.notEqual(digest(), initial);
      await reopenFromTree();
      await verifyPixel(raster, 255);
      await editor.locator("#canvas .picture-window").click();
      await expect(threshold).toHaveValue("10");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ thresholds: [45, 10], pixels: [0, 255], rightPane: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-horizontal-legend-width") {
      const handle = await main.evaluate((path) => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      try {
        const chart = "/slide[1]/chart[1]";
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=bar",
          "--prop", "width=190pt", "--prop", "height=190pt", "--prop", "legend=bottom",
          "--prop", "plotFill=E8EEF4", "--prop", "categories=Jan,Feb",
          "--prop", "series1=WWWWWWWWWWWWWWWWWWWW:4,5",
          "--prop", "series2=Baseline delivery forecast:2,3",
          "--expect-version", String(cli("get").orderVersion));
        const verify = async (scope, position) => {
          const labels = scope.locator("[data-chart-legend-series]");
          await expect(labels).toHaveCount(2);
          await expect(labels.locator("tspan").first()).toBeAttached();
          const measured = await labels.evaluateAll(nodes => {
            const svg = nodes[0].ownerSVGElement;
            const plot = svg.querySelector("[data-chart-plot-fill]").getBBox();
            const labels = nodes.map(node => node.getBBox());
            return {
              inBounds: labels.every(box => box.x >= 0 && box.y >= 0
                && box.x + box.width <= svg.viewBox.baseVal.width
                && box.y + box.height <= svg.viewBox.baseVal.height),
              top: labels.every(box => box.y + box.height <= plot.y),
              bottom: labels.every(box => box.y >= plot.y + plot.height),
              rowGap: labels[1].y - (labels[0].y + labels[0].height),
            };
          });
          assert.ok(measured.inBounds && measured[position] && measured.rowGap >= 0, JSON.stringify(measured));
        };
        await verify(editor.locator("#canvas"), "bottom");
        await editor.locator("#startSlideshow").click();
        await verify(editor.locator("#slideshowFrame"), "bottom");
        await editor.locator("#slideshowFrame").press("Escape");
        const update = cli("set", chart, "--prop", "legend=top",
          "--expect-version", String(cli("get", chart).chart.styleVersion),
          "--order-version", String(cli("get").orderVersion));
        await expect.poll(() => editor.locator("#canvas").evaluate(() => state.rev)).toBe(update.rev);
        await verify(editor.locator("#canvas"), "top");
        assert.equal(digest(), initial);
        assert.deepEqual(runtimeErrors, []);
        console.log(JSON.stringify({ originalUnchanged: true, rightPane: true, slideshow: true, placements: ["bottom", "top"] }));
      } finally {
        await main.evaluate((lease) => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      return;
    }
    if (mode === "--chart-scatter-reference-axes") {
      const verifyAxes = async (scope) => {
        const references = scope.locator("[data-chart-reference-line]");
        await expect(references).toHaveCount(2);
        assert.deepEqual(await references.evaluateAll(lines => lines.map(line =>
          [line.x1.baseVal.value === line.x2.baseVal.value, line.y1.baseVal.value === line.y2.baseVal.value])),
          [[false, true], [true, false]]);
      };
      await verifyAxes(editor.locator("#canvas"));
      await editor.locator("#startSlideshow").click();
      await verifyAxes(editor.getByRole("dialog", { name: "幻灯片放映" }));
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ twoAxes: true, canvas: true, slideshow: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-reference-legend") {
      const verifyLegend = async (scope) => {
        const legend = scope.locator(".chart-object").nth(1);
        await expect(legend.locator("[data-chart-reference-label]")).toBeVisible();
        const keys = await legend.locator("[data-chart-legend-series]").evaluateAll(items =>
          items.map(item => item.previousElementSibling.width.baseVal.value));
        const width = await legend.locator("[data-chart-reference-legend-key]").evaluate(line =>
          line.x2.baseVal.value - line.x1.baseVal.value);
        assert.equal(keys.length, 2);
        assert.ok(keys.every(key => Math.abs(key - width) < 0.01));
      };
      await verifyLegend(editor.locator("#canvas"));
      await editor.locator("#startSlideshow").click();
      await verifyLegend(editor.getByRole("dialog", { name: "幻灯片放映" }));
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ matchingKeys: true, canvas: true, slideshow: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-bar-cluster-order") {
      const readOrder = async (scope) => {
        const bars = scope.locator(".chart-object").nth(1).locator('rect[data-category="0"]');
        await expect(bars).toHaveCount(2);
        return bars.evaluateAll(nodes => nodes
          .sort((first, second) => first.y.baseVal.value - second.y.baseVal.value)
          .map(node => Number(node.dataset.series)));
      };
      assert.deepEqual(await readOrder(editor.locator("#canvas")), [1, 0]);
      await editor.locator("#startSlideshow").click();
      assert.deepEqual(await readOrder(editor.getByRole("dialog", { name: "幻灯片放映" })), [1, 0]);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ barOrder: [1, 0], canvas: true, slideshow: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-color-rule-strokes") {
      const expected = [
        ["x", "none", "#CC2244"], ["plus", "none", "#CC2244"],
        ["circle", "#008650", "#1955AA"], ["dash", "none", "#008650"],
      ];
      const read = async (scope) => {
        const marks = scope.locator('[data-series="1"] [data-marker]');
        await expect(marks).toHaveCount(4);
        const colors = await marks.evaluateAll(nodes => nodes.map(node =>
          ["data-marker", "fill", "stroke"].map(key => node.getAttribute(key))));
        assert.deepEqual(colors, expected);
        assert.ok(await marks.last().getAttribute("stroke-dasharray"));
        assert.equal(Number(await marks.last().getAttribute("stroke-opacity")), 0.6);
      };
      await read(editor.locator("#canvas"));
      await editor.locator("#startSlideshow").click();
      await read(editor.getByRole("dialog", {name:"幻灯片放映"}));
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ markerColors:expected, canvas: true, slideshow: true, sourceUnchanged: true }));
      return;
    }
    if (["--chart-date-long-span", "--chart-date-shared-combo", "--chart-date-independent-combo", "--chart-date-secondary-edit"].includes(mode)) {
      const labels = scope => scope.locator("[data-chart-category-label]");
      const canvas = labels(editor.locator("#canvas"));
      await canvas.first().waitFor();
      const ticks = await canvas.allTextContents();
      assert.ok(ticks.length >= 3 && ticks.every(text => /^\d{4}-01-31$/.test(text)), JSON.stringify(ticks));
      await editor.locator("#startSlideshow").click();
      const show = editor.getByRole("dialog", {name:"幻灯片放映"});
      await expect(labels(show)).toHaveText(ticks);
      if (mode === "--chart-date-shared-combo") {
        for (const scope of [editor.locator("#canvas"), show]) {
          const columns = await scope.locator('rect[data-series="0"][data-category]').evaluateAll(nodes =>
            nodes.map(node => Number(node.getAttribute("x")) + Number(node.getAttribute("width")) / 2));
          const points = await scope.locator('[data-series="1"][data-point-x]').evaluateAll(nodes =>
            nodes.map(node => Number(node.getAttribute("data-point-x"))));
          assert.equal(points.length, 4);
          assert.ok(points.every((x, index) => Math.abs(x - columns[index]) < 0.001), JSON.stringify({points, columns}));
          assert.equal(await scope.locator("[data-chart-secondary-category-label]").count(), 0);
        }
      }
      if (mode === "--chart-date-independent-combo" || mode === "--chart-date-secondary-edit") {
        for (const scope of [editor.locator("#canvas"), show]) {
          await expect(scope.locator("[data-chart-secondary-category-label]")).toHaveText(
            ["2004-01-31", "2104-01-31", "2204-01-31", "2304-01-31"]);
          const points = await scope.locator('[data-series="1"][data-point-x]').evaluateAll(nodes =>
            nodes.map(node => [Number(node.dataset.category), Number(node.getAttribute("data-point-x"))]));
          assert.deepEqual(points.map(([category]) => category), [1, 2, 3]);
          assert.ok(points[0][1] > points[1][1] && points[1][1] > points[2][1]);
          assert.equal(await scope.locator('rect[data-series="0"][data-category]').count(), 4);
        }
      }
      if (mode === "--chart-date-secondary-edit") {
        await show.getByRole("button", {name:"退出放映"}).click();
        const chart = editor.locator("#canvas .chart-object");
        await chart.click();
        const styles = editor.locator("#chartStyleEditor");
        await styles.getByText("图表样式", {exact:true}).click();
        await styles.getByText("次坐标轴", {exact:true}).click();
        await expect(styles.getByLabel("次轴起始日期", {exact:true})).toHaveValue("2004-01-31");
        await styles.getByLabel("次轴起始日期", {exact:true}).fill("2000-01-31");
        await styles.getByLabel("次轴日期主刻度间隔", {exact:true}).fill("50");
        await styles.getByLabel("次轴日期标签格式", {exact:true}).fill("yyyy");
        await styles.getByLabel("次轴日期标签角度（°）", {exact:true}).fill("-20");
        await styles.getByRole("button", {name:"应用图表样式"}).click();
        await expect(chart.locator('[data-series="1"][data-point-x]')).toHaveCount(4);
        await expect(chart.locator('[data-chart-secondary-date-grid="major"]')).toHaveCount(9);
        await expect(canvas).toHaveText(ticks);
        const secondary = scope => scope.locator("[data-chart-secondary-category-label]");
        const expected = Array.from({length:9}, (_, index) => String(2000 + index * 50));
        await expect(secondary(chart)).toHaveText(expected);
        await expect(secondary(chart).first()).toHaveAttribute("transform", /^rotate\(-20 /);
        await editor.locator("#startSlideshow").click();
        await expect(secondary(show)).toHaveText(expected);
        await expect(secondary(show).first()).toHaveAttribute("fill", "#337799");
      }
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ ticks, canvas: true, slideshow: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--show-powerpoint-motion-rotation") {
      const design = editor.getByRole("button", { name: "设计", exact: true });
      const dialog = editor.getByRole("dialog", { name: "本页对象动画" });
      const open = async () => {
        await openEffect();
        const endpoint = dialog.locator('[data-motion-handle="1-0"]');
        if (!await endpoint.isVisible()) await dialog.getByText("路径节点", { exact: true }).click();
        await expect(endpoint).toBeVisible();
        return endpoint;
      };
      const point = handle => handle.evaluate(node => {
        const { width, height } = node.ownerSVGElement.viewBox.baseVal;
        return [node.cx.baseVal.value / width, node.cy.baseVal.value / height, height / width];
      });
      await design.click();
      const endpoint = await open();
      const [x, y, aspect] = await point(endpoint);
      assert.ok(Math.abs(x - (0.5 + 0.2 * aspect)) < 0.001 && Math.abs(y - 0.4) < 0.001);
      const start = await point(dialog.locator('[data-motion-handle="0-0"]'));
      assert.ok(Math.abs(start[0] - (0.5 - 0.1 * aspect)) < 0.001 && Math.abs(start[1] - 0.4) < 0.001);
      const box = await endpoint.boundingBox();
      const panel = await dialog.locator("[data-motion-overlay]").boundingBox();
      await main.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await main.mouse.down();
      await main.mouse.move(box.x + box.width / 2 + panel.height * 0.1, box.y + box.height / 2, { steps: 5 });
      await main.mouse.up();
      const rawY = Number(await dialog.getByLabel("线段 1 终点 Y（%）", { exact: true }).inputValue());
      assert.ok(Math.abs(rawY - 70) <= 0.2, `拖动后的原生 Y 应接近 70，实测 ${rawY}`);
      const expected = await point(endpoint);
      await dialog.getByRole("button", { name: "应用路径" }).click();
      await expect(dialog.getByRole("button", { name: "应用路径" })).toBeDisabled();
      await editor.locator("#closeInspector").click();
      const animated = editor.getByRole("dialog", { name: "幻灯片放映" }).locator('[data-show-object="2"]');
      const showPosition = () => animated.evaluate(node => {
        const slide = node.closest(".sheet").getBoundingClientRect();
        const bounds = node.getBoundingClientRect();
        return {
          center: [(bounds.left + bounds.width / 2 - slide.left) / slide.width,
            (bounds.top + bounds.height / 2 - slide.top) / slide.height],
          finished: node.style.translate !== "",
        };
      });
      const difference = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
      const playTo = async (target) => {
        await editor.locator("#startSlideshow").click();
        const { center: original } = await showPosition();
        await editor.locator("#slideshow").press("ArrowRight");
        await expect.poll(async () => {
          const { center, finished } = await showPosition();
          return finished ? difference(center, target ?? original) : 1;
        }, { timeout: 6000 }).toBeLessThan(0.001).catch(error => {
          throw new Error(runtimeErrors.length ? runtimeErrors.join("\n") : error.message, { cause: error });
        });
        await editor.locator("#slideshow").press("Escape");
        return original;
      };
      const original = await playTo(expected);
      assert.ok(difference(original, start) > 0.05, "闭合用例需要不同的对象原位与路径起点");
      await open();
      const closed = dialog.getByRole("checkbox", { name: "闭合路径" });
      await closed.check();
      const previewEnd = await dialog.locator("[data-motion-overlay] path").evaluate(path => {
        const { width, height } = path.ownerSVGElement.viewBox.baseVal;
        const end = path.getPointAtLength(path.getTotalLength());
        return [end.x / width, end.y / height];
      });
      assert.ok(difference(previewEnd, original) < 0.001);
      await dialog.getByRole("button", { name: "应用路径" }).click();
      await expect(dialog.getByRole("button", { name: "应用路径" })).toBeDisabled();
      await editor.locator("#closeInspector").click();
      await playTo();
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const xml = strFromU8(unzipSync(fs.readFileSync(sample))["ppt/slides/slide1.xml"]);
      assert.match(xml, /<p:animMotion\b[^>]*path="M 0\.5 0\.3 L 0\.5 0\.7 Z E"/);
      assert.match(xml, /rAng="-5400000"/);
      assert.match(xml, /<p:rCtr x="50000" y="40000"\/>/);
      await reopenFromTree();
      await design.click();
      const reopened = await point(await open());
      await expect(closed).toBeChecked();
      reopened.forEach((coordinate, i) => assert.ok(Math.abs(coordinate - expected[i]) < 0.001));
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rawY, expected, slideshow: true, reopened: true, sourceUnchanged: true }));
      return;
    }
    if (["--show-powerpoint-motion-origin", "--show-powerpoint-motion-locked-layout"].includes(mode)) {
      const lockedImport = mode === "--show-powerpoint-motion-locked-layout";
      const fixtureHash = createHash("sha256").update(fs.readFileSync(fixture)).digest("hex");
      const design = editor.getByRole("button", { name: "设计", exact: true });
      const dialog = editor.getByRole("dialog", { name: "本页对象动画" });
      const open = openEffect;
      const origin = dialog.getByLabel("坐标原点", { exact: true });
      const endpoint = dialog.locator('[data-motion-handle="1-0"]');
      const point = () => endpoint.evaluate(node => {
        const { width, height } = node.ownerSVGElement.viewBox.baseVal;
        return [node.cx.baseVal.value / width, node.cy.baseVal.value / height];
      });
      const close = () => editor.locator("#closeInspector").click();
      await design.click();
      await open();
      await dialog.getByText("路径节点", { exact: true }).click();
      await expect(origin).toHaveValue(lockedImport ? "parent" : "layout");
      await expect(origin).toBeEnabled();
      const before = await point();
      assert.ok(before.every(Number.isFinite));
      if (lockedImport) {
        const start = await dialog.locator('[data-motion-handle="0-0"]').evaluate(node => {
          const overlay = node.ownerSVGElement;
          const page = overlay.closest(".sheet");
          const rect = page.getBoundingClientRect();
          const bounds = page.querySelector('[data-show-object="2"]').getBoundingClientRect();
          const { width, height } = overlay.viewBox.baseVal;
          return [
            node.cx.baseVal.value / width - (bounds.left + bounds.width / 2 - rect.left) / rect.width,
            node.cy.baseVal.value / height - (bounds.top + bounds.height / 2 - rect.top) / rect.height,
          ];
        });
        assert.ok(start.every(delta => Math.abs(delta) < 0.001));
      }
      if (!lockedImport) await origin.selectOption("parent");
      await expect(origin).toBeEnabled();
      const fixed = await point();
      fixed.forEach((value, i) => assert.ok(Math.abs(value - before[i]) < 0.001));
      if (!lockedImport) await dialog.getByRole("button", { name: "应用路径" }).click();
      await expect(dialog.getByRole("button", { name: "应用路径" })).toBeDisabled();
      await close();
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const shape = "/slide[1]/shape[1]";
        const before = cli("get", shape);
        const moved = cli("set", shape, "--expect-version", String(before.geometry_versions[0]),
          "--prop", "x=50px");
        await expect.poll(() => editor.locator("#canvas").evaluate(() => state.rev)).toBe(moved.rev);
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await open();
      await expect(origin).toBeEnabled();
      const after = await point();
      after.forEach((value, i) => assert.ok(Math.abs(value - fixed[i]) < 0.001));
      await close();
      if (lockedImport) {
        for (const action of ["undo", "redo"]) {
          await editor.locator(`#${action}`).click();
          await open();
          (await point()).forEach((value, i) => assert.ok(Math.abs(value - fixed[i]) < 0.001));
          await close();
        }
      }
      await editor.locator("#startSlideshow").click();
      const show = editor.getByRole("dialog", { name: "幻灯片放映" });
      const animated = show.locator('[data-show-object="2"]');
      await editor.locator("#slideshow").press("ArrowRight");
      await expect.poll(() => animated.evaluate((node, fixed) => {
        if (!node.style.translate) return 1;
        const slide = node.closest(".sheet").getBoundingClientRect();
        const bounds = node.getBoundingClientRect();
        const x = (bounds.left + bounds.width / 2 - slide.left) / slide.width;
        const y = (bounds.top + bounds.height / 2 - slide.top) / slide.height;
        return Math.max(Math.abs(x - fixed[0]), Math.abs(y - fixed[1]));
      }, fixed)).toBeLessThan(0.001);
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const xml = Buffer.from(unzipSync(fs.readFileSync(sample))["ppt/slides/slide1.xml"]).toString();
      assert.match(xml, /<p:animMotion\b[^>]*origin="parent"[^>]*pathEditMode="fixed"/);
      await reopenFromTree();
      await design.click();
      await open();
      await dialog.getByText("路径节点", { exact: true }).click();
      await expect(origin).toBeEnabled();
      await expect(origin).toHaveValue("parent");
      (await point()).forEach((value, i) => assert.ok(Math.abs(value - fixed[i]) < 0.001));
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), fixtureHash);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ lockedImport, fixed, slideshow: true, reopened: true, sourceUnchanged: true }));
      return;
    }
    if (["--show-powerpoint-motion", "--show-powerpoint-motion-nodes"].includes(mode)) {
      const editNodes = mode === "--show-powerpoint-motion-nodes";
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      const dialog = editor.getByRole("dialog", { name: "本页对象动画" });
      const open = openEffect;
      const duration = dialog.getByLabel("时长（秒）", { exact: true });
      await open();
      await expect(dialog.getByLabel("当前特效", { exact: true })).toHaveValue("motionPath");
      await expect(duration).toHaveValue("2");
      await applySeconds(1.2);
      await editor.locator("#closeInspector").click();
      await expect(dialog).toBeHidden();
      const targetY = editNodes ? 0.4 : 0.25;
      const endPoint = dialog.getByLabel("线段 1 终点 Y（%）", { exact: true });
      const dragNode = async (id, dx, dy) => {
        const overlay = dialog.locator("[data-motion-overlay]");
        const handle = overlay.locator(`[data-motion-handle="${id}"]`);
        await expect(handle).toBeVisible();
        const point = await handle.boundingBox();
        const bounds = await overlay.boundingBox();
        assert.ok(point && bounds);
        const x = point.x + point.width / 2;
        const y = point.y + point.height / 2;
        await main.mouse.move(x, y);
        await main.mouse.down();
        await main.mouse.move(x + bounds.width * dx, y + bounds.height * dy, { steps: 4 });
        await main.mouse.up();
      };
      if (editNodes) {
        await open();
        await dialog.getByText("路径节点", { exact: true }).click();
        await expect(endPoint).toHaveValue("25");
        await dragNode("1-0", 0, 0.15);
        await expect(endPoint).toHaveValue("40");
        await dialog.getByRole("button", { name: "应用路径" }).click();
        await expect(dialog.getByRole("button", { name: "应用路径" })).toBeDisabled();
        await expect(endPoint).toHaveValue("40");
        await editor.locator("#closeInspector").click();
      }
      await editor.locator("#startSlideshow").click();
      const show = editor.getByRole("dialog", { name: "幻灯片放映" });
      const animated = show.locator('[data-show-object="2"]');
      await expect(animated).toBeVisible();
      await editor.locator("#slideshow").press("ArrowRight");
      await expect.poll(() => animated.evaluate(node => node.getAnimations().length),
        { intervals: [20, 30, 50] }).toBe(1);
      const offsets = await animated.evaluate(node => {
        const height = node.closest(".sheet").clientHeight;
        const animation = node.getAnimations()[0];
        return [300, 600, 900].map(time => {
          animation.currentTime = time;
          const [x, y] = getComputedStyle(node).translate.split(" ").map(Number.parseFloat);
          return [x, y / height];
        });
      });
      for (const [offset, y] of [0.125, 0.5, 0.875].entries()) {
        assert.ok(Math.abs(offsets[offset][0]) < 0.01 && Math.abs(offsets[offset][1] - y * targetY) < 0.001,
          JSON.stringify(offsets));
      }
      await expect.poll(() => animated.evaluate(node =>
        Number.parseFloat(node.style.translate.split(" ")[1]) / node.closest(".sheet").clientHeight))
        .toBeCloseTo(targetY, 4);
      await expect(animated).toBeVisible();
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const parts = unzipSync(fs.readFileSync(sample));
      const original = unzipSync(fs.readFileSync(fixture));
      const slide = "ppt/slides/slide1.xml";
      assert.deepEqual(Object.keys(parts).sort(), Object.keys(original).sort());
      assert.deepEqual(Object.keys(parts).filter(part =>
        !Buffer.from(parts[part]).equals(Buffer.from(original[part]))), [slide]);
      const xml = Buffer.from(original[slide]).toString();
      assert.match(xml, /id="6" dur="2000"/);
      const expected = xml.replace('id="6" dur="2000"', 'id="6" dur="1200"');
      assert.equal(Buffer.from(parts[slide]).toString(), editNodes
        ? expected.replace('path="M 0 0 L 0 0.25 E"', 'path="M 0 0 L 0 0.4 E"') : expected);
      await reopenFromTree();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await open();
      await expect(duration).toHaveValue("1.2");
      if (editNodes) {
        await dialog.getByText("路径节点", { exact: true }).click();
        await expect(endPoint).toHaveValue("40");
        await editor.locator("#closeInspector").click();
        const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
        try {
          const cli = (...args) => JSON.parse(execFileSync(handle.executable,
            [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
          const target = "/slide[1]/animations";
          const draft = cli("get", target);
          const set = path => cli("set", target, "--expect-version", String(draft.version),
            "--order-version", String(draft.orderVersion), "--prop", "timingId=5", "--prop", `motionPath=${path}`);
          assert.throws(() => set("M 0 0 C 0.2 0.3 E"), /路径需包含/);
          const change = set("M 0 0 C 0.2 0.3 0.3 0.4 0.4 0.4 E");
          assert.throws(() => set("M 0 0 L 0 0.2 E"), /已更新/);
          const command = () => editor.locator("#canvas").evaluate(() =>
            state.deck.slides[0].show_animations[0].effects[0].motionPath.commands[1].command);
          await expect.poll(command).toBe("C");
          await open();
          const control = dialog.getByLabel("曲线 1 控制点 2 X（%）", { exact: true });
          await expect(control).toHaveValue("30");
          await dragNode("1-1", -0.05, 0);
          await expect(control).toHaveValue("25");
          await editor.locator("#closeInspector").click();
          cli("undo", String(change.rev));
          await expect.poll(command).toBe("L");
          await open();
          await expect(endPoint).toHaveValue("40");
        } finally {
          await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
        }
        const compareBeforeSave = digest();
        const closed = dialog.getByRole("checkbox", { name: "闭合路径" });
        await expect(dialog.getByRole("button", { name: "删除线段 1", exact: true })).toBeDisabled();
        await endPoint.fill("45");
        await dialog.getByRole("button", { name: "添加直线段" }).click();
        await expect(endPoint).toHaveValue("45");
        await dialog.getByRole("button", { name: "添加曲线段" }).click();
        await dialog.getByRole("button", { name: "删除线段 2", exact: true }).click();
        await expect(dialog.getByLabel("曲线 2 控制点 1 X（%）", { exact: true })).toHaveValue("14");
        await closed.check();
        await expect.poll(() => dialog.locator("[data-motion-overlay] path").evaluate(path => {
          const start = path.getPointAtLength(0);
          const end = path.getPointAtLength(path.getTotalLength());
          return Math.hypot(end.x - start.x, end.y - start.y);
        })).toBeLessThan(0.001);
        await dialog.getByRole("button", { name: "应用路径" }).click();
        await expect(dialog.getByRole("button", { name: "应用路径" })).toBeDisabled();
        await expect(closed).toBeChecked();
        await editor.locator("#closeInspector").click();
        await editor.locator("#undo").click();
        await open();
        await expect(closed).not.toBeChecked();
        await expect(endPoint).toHaveValue("40");
        await editor.locator("#closeInspector").click();
        await editor.locator("#redo").click();
        await editor.locator("#startSlideshow").click();
        await editor.locator("#slideshow").press("ArrowRight");
        await expect.poll(() => animated.evaluate(node =>
          !!node.style.translate && node.style.translate.split(" ").every(value => Number.parseFloat(value) === 0)))
          .toBe(true);
        await editor.locator("#slideshow").press("Escape");
        assert.equal(digest(), compareBeforeSave);
        const [structureSaved] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
          editor.locator("#save").click(),
        ]);
        assert.ok(structureSaved.ok(), await structureSaved.text());
        const output = unzipSync(fs.readFileSync(sample));
        const updated = Buffer.from(output[slide]).toString();
        const motion = updated.match(/<p:animMotion\b[^>]*>/)?.[0];
        assert.match(motion, /path="M 0 0 L 0 0\.45 C 0\.14 0\.45 0\.16 0\.55 0\.2 0\.55 Z E"/);
        assert.doesNotMatch(motion, /ptsTypes=/);
        await reopenFromTree();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await open();
        await dialog.getByText("路径节点", { exact: true }).click();
        await expect(closed).toBeChecked();
        await expect(endPoint).toHaveValue("45");
      }
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ offsets, heldAtEnd: true, reopened: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--show-powerpoint-split-exit") {
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      const animations = editor.getByRole("dialog", { name: "本页对象动画" });
      const openAnimations = openEffect;
      const duration = animations.getByLabel("时长（秒）", { exact: true });
      const verifyControls = async expected => {
        await expect(animations.getByLabel("当前特效", { exact: true })).toHaveValue("splitOut");
        await expect(animations.getByLabel("特效方向", { exact: true })).toHaveValue("inwardVertical");
        await expect(animations.getByLabel("触发方式", { exact: true })).toHaveValue("slideClick");
        await expect(duration).toHaveValue(String(Number(expected)/1000));
      };
      await openAnimations();
      await verifyControls("500");
      await applySeconds(0.9);
      await editor.locator("#closeInspector").click();
      await expect(animations).toBeHidden();
      await editor.locator("#startSlideshow").click();
      const show = editor.getByRole("dialog", { name: "幻灯片放映" });
      const animated = show.locator('[data-show-object="2"]');
      await expect(animated).toBeVisible();
      await editor.locator("#slideshow").press("ArrowRight");
      await expect.poll(() => animated.evaluate(node => {
        const animation = node.getAnimations()[0];
        if (!animation) return "";
        animation.currentTime = 450;
        return getComputedStyle(node).clipPath;
      }), { intervals: [20, 30, 50] }).toMatch(/^polygon\(25% 0%, 25% 100%, 75% 100%/);
      await expect(animated).toBeHidden();
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const parts = unzipSync(fs.readFileSync(sample));
      const original = unzipSync(fs.readFileSync(fixture));
      assert.deepEqual(Object.keys(parts).sort(), Object.keys(original).sort());
      const slide = "ppt/slides/slide1.xml";
      assert.deepEqual(Object.keys(parts).filter(part =>
        !Buffer.from(parts[part]).equals(Buffer.from(original[part]))), [slide]);
      const nativeBefore = Buffer.from(original[slide]).toString();
      const nativeAfter = Buffer.from(parts[slide]).toString();
      assert.match(nativeBefore, /<p:cTn id="6" dur="500"/);
      assert.match(nativeBefore, /<p:cond delay="499"/);
      assert.equal(nativeAfter, nativeBefore.replace('id="6" dur="500"', 'id="6" dur="900"')
        .replace('delay="499"', 'delay="899"'));
      await reopenFromTree();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await openAnimations();
      await verifyControls("900");
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ from: 500, to: 900, hideDelay: 899, afterReopen: true, sourceUnchanged: true }));
      return;
    }
    const reveal = {
      "--show-box-direction": { kind: "box", preset: 4, cutout: "25% 25%, 75% 25%" },
      "--show-circle-direction": { kind: "circle", preset: 6, cutout: "85.5% 50%" },
      "--show-diamond-direction": { kind: "diamond", preset: 8, cutout: "50% 0%, 100% 50%" },
      "--show-blinds-direction": {
        kind: "blinds", preset: 3, initial: "horizontal", direction: "vertical",
        subtype: 5, filter: "blinds(vertical)", clip: "polygon(0% 0%, 0% 100%, 12.5% 100%",
      },
      "--show-split-direction": {
        kind: "split", preset: 16, initial: "inwardVertical", direction: "outwardHorizontal",
        subtype: 42, filter: "barn(outHorizontal)", clip: "polygon(0% 25%, 100% 25%, 100% 75%",
      },
    }[mode];
    if (reveal) {
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      const animations = editor.getByRole("dialog", { name: "本页对象动画" });
      const openAnimations = () => editor.locator("#editAnimations").click();
      await openAnimations();
      const target = await editor.locator("#canvas").evaluate(() => {
        const shape = state.deck.slides[page].shapes.find(s=>!s.cell);
        select(shape);
        return objectNumber(shape.id);
      });
      await animations.locator("#addAnimation").click();
      await animations.locator('[data-animation-effect="'+reveal.kind+'In"]').click();
      await pickEffect();
      const direction = animations.getByLabel("特效方向", { exact: true });
      const chosenDirection = reveal.direction ?? "inward";
      await expect(direction).toHaveValue(reveal.initial ?? "outward");
      await direction.selectOption(chosenDirection);
      await expect(animations.locator("#setAnimationDirection")).toBeDisabled();
      await expect(direction).toHaveValue(chosenDirection);
      await editor.locator("#closeInspector").click();
      await editor.locator("#startSlideshow").click();
      const show = editor.getByRole("dialog", { name: "幻灯片放映" });
      const animated = show.locator(`[data-show-object="${target}"]`);
      await expect(animated).toBeHidden();
      await editor.locator("#slideshow").press("ArrowRight");
      await expect.poll(async () => {
        const clip = await animated.evaluate(node => {
          const animation = node.getAnimations()[0];
          if (!animation) return "";
          animation.currentTime = 250;
          return getComputedStyle(node).clipPath;
        });
        return clip.startsWith(reveal.clip ?? "polygon(evenodd,") ? clip : "";
      }, { intervals: [20, 30, 50] }).toContain(reveal.cutout ?? reveal.clip);
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const parts = unzipSync(fs.readFileSync(sample));
      const slide = Object.keys(parts).find(part => /^ppt\/slides\/slide\d+\.xml$/.test(part)
        && Buffer.from(parts[part]).includes(`filter="${reveal.filter ?? `${reveal.kind}(in)`}"`));
      assert.ok(slide);
      assert.ok(Buffer.from(parts[slide]).includes(`presetID="${reveal.preset}" presetClass="entr" presetSubtype="${reveal.subtype ?? 16}"`));
      await reopenFromTree();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await openEffect();
      await expect(direction).toHaveValue(chosenDirection);
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ direction: chosenDirection, slideshow: true, reopened: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-radar-axis-stroke") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const check = async (scope, color) => {
        const spokes = scope.locator("[data-radar-axis]");
        await expect(spokes).toHaveCount(4);
        await expect(spokes.first()).toHaveAttribute("stroke", color);
        assert.ok(await spokes.evaluateAll((nodes, expected) => nodes.every(node => node.getAttribute("stroke") === expected), color));
        await expect(scope.locator("[data-radar-grid]")).toHaveCount(2);
        await expect(scope.locator('[data-chart-radar-value-tick="4"]')).toHaveText("4");
        if (color === "#295781") {
          await expect(spokes.first()).toHaveAttribute("stroke-width", "4");
          await expect(spokes.first()).toHaveAttribute("stroke-dasharray", /\d+ \d+/);
        }
      };
      try {
        const target = "/slide[1]/chart[1]";
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=radarMarker",
          "--prop", "categories=Quality,Speed,Scope,Experience", "--prop", "series1=Scores:2,3,6,7",
          "--prop", "gridlines=true", "--prop", "axisMin=0", "--prop", "axisMax=8", "--prop", "majorUnit=4",
          "--prop", "valueAxisLine=295781:3:dash", "--expect-version", String(cli("get").orderVersion));
        const data = cli("get", target).chart.data;
        await check(canvas, "#295781");
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await panel.getByText("图表样式", { exact: true }).click();
        await panel.getByLabel("辐射轴描边", { exact: true }).fill("none");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await check(canvas, "none");
        cli("set", target, "--prop", "valueAxisLine=auto",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await check(canvas, "#A4A6AA");
        await expect(canvas.locator("[data-radar-axis]").first()).toHaveAttribute("stroke-opacity", "0.55");
        await editor.locator("#undo").click();
        await check(canvas, "none");
        await editor.locator("#undo").click();
        await check(canvas, "#295781");
        await editor.locator("#redo").click();
        await check(canvas, "none");
        await editor.locator("#undo").click();
        await check(canvas, "#295781");
        await check(editor.locator("#pages .thumb").first(), "#295781");
        await editor.locator("#startSlideshow").click();
        await check(editor.locator("#slideshowFrame"), "#295781");
        await editor.locator("#slideshowFrame").press("Escape");
        assert.deepEqual(cli("get", target).chart.data, data);
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await check(canvas, "#295781");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, radarAxisStrokes: true, ringsAndLabelsPreserved: true, thumbnail: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-radar-series-fill") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const target = "/slide[1]/chart[1]";
      const patternColors = ["221,187,119,255", "34,68,102,255"];
      const outlineGradient = ["#274D69", "#C68456"];
      const checkOutline = async (scope, color, width) => {
        for (const selector of [
          '[data-radar-series="0"]', '[data-radar-legend-fill="0"], [data-chart-legend-line="0"]',
        ]) {
          const node = scope.locator(selector);
          if (Array.isArray(color)) await expect.poll(() => gradientColors(node, "stroke")).toEqual(color);
          else await expect(node).toHaveAttribute("stroke", color);
          if (width !== undefined) {
            await expect(node).toHaveAttribute("stroke-width", String(width));
            await expect(node).toHaveAttribute("stroke-dasharray", /\d/);
          }
        }
      };
      const gradientColors = (node, attribute = "fill") => node.evaluate((element, attribute) => {
        const id = /^url\(#(.+)\)$/.exec(element.getAttribute(attribute))?.[1];
        if (!id) return [];
        const svg = element.ownerSVGElement;
        const paint = svg.querySelector("#" + id);
        const source = paint?.getAttribute("href");
        const stops = [...(source ? svg.querySelector(source) : paint).querySelectorAll("stop")];
        if (stops.length < 2) return [];
        return [stops[0], stops.at(-1)].map(stop => {
          const color = stop.getAttribute("stop-color");
          if (color.startsWith("#")) return color.toUpperCase();
          return "#" + color.match(/\d+/g).map(channel =>
            Number(channel).toString(16).padStart(2, "0")).join("").toUpperCase();
        });
      }, attribute);
      const check = async (scope, gradient, secondFill) => {
        const first = scope.locator('[data-radar-series="0"]');
        const key = scope.locator('[data-radar-legend-fill="0"]');
        for (const node of [first, key]) {
          await expect.poll(() => gradientColors(node)).toEqual(gradient);
        }
        for (const selector of ['[data-radar-series="1"]', '[data-radar-legend-fill="1"]']) {
          const node = scope.locator(selector);
          if (!Array.isArray(secondFill)) {
            await expect(node).toHaveAttribute("fill", secondFill);
            continue;
          }
          await expect.poll(() => node.evaluate(async element => {
            const id = /^url\(#(.+)\)$/.exec(element.getAttribute("fill"))?.[1];
            const tile = id && element.ownerSVGElement.querySelector("#" + id);
            const url = tile?.querySelector("image")?.getAttribute("href");
            if (!url) return [];
            const image = new Image();
            image.src = url;
            await image.decode();
            const canvas = new OffscreenCanvas(image.width, image.height);
            const context = canvas.getContext("2d");
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(0, 0, image.width, image.height);
            const colors = new Set();
            for (let offset = 0; offset < data.length; offset += 4) {
              colors.add([...data.slice(offset, offset + 4)].join(","));
            }
            return [...colors].sort();
          })).toEqual(secondFill);
        }
      };
      try {
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=radarFilled",
          "--prop", "width=500pt", "--prop", "height=380pt", "--prop", "legend=right",
          "--prop", "categories=Quality,Speed,Scope,Experience", "--prop", "series1=Scores:2,3,6,7",
          "--prop", "series2=Previous:1,4,2,4", "--prop", "series1.fill=0F294B-74C5DD:45",
          "--prop", "series2.fill=none", "--expect-version", String(cli("get").orderVersion));
        const original = cli("get", target).chart;
        await check(canvas, ["#0F294B", "#74C5DD"], "none");
        await checkOutline(canvas, "none");
        cli("set", target + "/series[1]", "--prop", "lineColor=376AB0",
          "--prop", "lineWidth=3pt", "--prop", "lineDash=dash",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await check(canvas, ["#0F294B", "#74C5DD"], "none");
        await checkOutline(canvas, "#376AB0", 4);
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await panel.getByText("图表样式", { exact: true }).click();
        await expect(panel.getByText("单点填充", { exact: true })).toHaveCount(0);
        await expect(panel.getByText("柱条边框", { exact: true })).toHaveCount(0);
        await panel.getByText("系列填充", { exact: true }).click();
        const outlineColor = panel.getByLabel("雷达图系列 1 描边颜色", { exact: true });
        await expect(outlineColor).toHaveValue("#376AB0");
        await outlineColor.fill("274D69-C68456:45");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await checkOutline(canvas, outlineGradient, 4);
        await check(canvas, ["#0F294B", "#74C5DD"], "none");
        await editor.locator("#undo").click();
        await checkOutline(canvas, "#376AB0", 4);
        await editor.locator("#redo").click();
        await checkOutline(canvas, outlineGradient, 4);
        cli("set", target + "/series[1]", "--prop", "lineColor=none",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await checkOutline(canvas, "none");
        await editor.locator("#undo").click();
        await checkOutline(canvas, outlineGradient, 4);
        if (!(await panel.getByText("系列填充", { exact: true }).isVisible())) {
          await panel.getByText("图表样式", { exact: true }).click();
        }
        const fill = panel.getByLabel("雷达图系列 1 填充", { exact: true });
        if (!(await fill.isVisible())) await panel.getByText("系列填充", { exact: true }).click();
        await fill.fill("A35940-EEBC36:90");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await check(canvas, ["#A35940", "#EEBC36"], "none");
        await checkOutline(canvas, outlineGradient, 4);
        cli("set", target, "--prop", "series2.fill=467991",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await check(canvas, ["#A35940", "#EEBC36"], "#467991");
        if (!(await panel.getByText("系列填充", { exact: true }).isVisible())) {
          await panel.getByText("图表样式", { exact: true }).click();
        }
        const pattern = panel.getByLabel("雷达图系列 2 图案", { exact: true });
        if (!(await pattern.isVisible())) await panel.getByText("系列填充", { exact: true }).click();
        await pattern.selectOption("pct50");
        await panel.getByLabel("雷达图系列 2 图案前景色", { exact: true }).fill("#224466");
        await panel.getByLabel("雷达图系列 2 图案背景色", { exact: true }).fill("#ddbb77");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await check(canvas, ["#A35940", "#EEBC36"], patternColors);
        await editor.locator("#undo").click();
        await check(canvas, ["#A35940", "#EEBC36"], "#467991");
        await editor.locator("#redo").click();
        await check(canvas, ["#A35940", "#EEBC36"], patternColors);
        cli("set", target + "/series[2]", "--prop", "fill=pattern:pct25;112233;DDEEFF",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await check(canvas, ["#A35940", "#EEBC36"], ["17,34,51,255", "221,238,255,255"]);
        await editor.locator("#undo").click();
        await check(canvas, ["#A35940", "#EEBC36"], patternColors);
        const thumbnail = editor.locator("#pages .thumb").first();
        await check(thumbnail, ["#A35940", "#EEBC36"], patternColors);
        await checkOutline(thumbnail, outlineGradient, 4);
        await editor.locator("#startSlideshow").click();
        const slideshow = editor.locator("#slideshowFrame");
        await check(slideshow, ["#A35940", "#EEBC36"], patternColors);
        await checkOutline(slideshow, outlineGradient, 4);
        await editor.locator("#slideshowFrame").press("Escape");
        cli("set", target, "--prop", "chartType=radarMarker",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await checkOutline(canvas, outlineGradient, 4);
        if (!(await panel.isVisible())) await canvas.locator(".chart-object").click();
        await expect(panel.getByText("系列描边", { exact: true })).toBeAttached();
        if (!(await panel.locator("details").first().evaluate(details => details.open))) {
          await panel.getByText("图表样式", { exact: true }).click();
        }
        await panel.getByText("系列描边", { exact: true }).click();
        const markerOutline = panel.getByLabel("雷达图系列 1 描边颜色", { exact: true });
        await markerOutline.fill("114477-9D7733:35");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await checkOutline(canvas, ["#114477", "#9D7733"], 4);
        cli("set", target, "--prop", "chartType=radar",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await checkOutline(canvas, ["#114477", "#9D7733"], 4);
        cli("set", target + "/series[1]", "--prop", "lineColor=274D69-C68456:45",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await checkOutline(canvas, outlineGradient, 4);
        cli("set", target, "--prop", "chartType=radarFilled",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await checkOutline(canvas, outlineGradient, 4);
        await check(canvas, ["#A35940", "#EEBC36"], patternColors);
        assert.deepEqual(cli("get", target).chart.data, original.data);
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await check(canvas, ["#A35940", "#EEBC36"], patternColors);
      await checkOutline(canvas, outlineGradient, 4);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, radarSeriesFill: true, threeRadarOutlines: true, patternTileColors: true, legend: true, thumbnail: true,
        slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-radar-axis-title") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const longSeries = "W".repeat(36);
      const check = async (scope, categoryRows, placement) => {
        const category = scope.locator('[data-chart-axis-title="category"]');
        const value = scope.locator('[data-chart-axis-title="value"]');
        const plot = scope.locator("[data-chart-plot-fill]");
        const legend = scope.locator('[data-chart-legend-series="0"]');
        const otherLegend = scope.locator('[data-chart-legend-series="1"]');
        await expect(legend.locator("tspan")).not.toHaveCount(0);
        assert.equal(await legend.textContent(), longSeries);
        const side = ["left", "right", "topRight"].includes(placement);
        if (side) await expect(otherLegend).toHaveAttribute("aria-label", "Previous results");
        else await expect(otherLegend).toHaveText("Previous results");
        await expect(category.locator("tspan")).toHaveText(categoryRows);
        await expect(value.locator("tspan")).toHaveText(["Scoring", "Index"]);
        await expect(category).toHaveAttribute("fill", "#983D61");
        await expect(value).toHaveAttribute("fill", "#217762");
        assert.match(await category.evaluate(node => node.style.fontFamily), /Georgia/);
        assert.match(await value.evaluate(node => node.style.fontFamily), /Verdana/);
        await expect.poll(async () => {
          const heading = scope.locator("[data-chart-title]");
          const svg = scope.locator(".chart-object svg").first();
          const bounds = await Promise.all([category, value, plot, legend, otherLegend, heading, svg]
            .map(node => node.boundingBox()));
          const [cat, val, area, key, nextKey, title, frame] = bounds;
          if (bounds.some(bound => !bound)) return bounds;
          const clearPlot = val.y + val.height <= area.y + 1 && cat.y >= area.y + area.height - 1;
          const clearLegend = {
            bottom: cat.y + cat.height <= key.y + 1,
            top: nextKey.y + nextKey.height <= val.y + 1,
            left: Math.max(key.x + key.width, nextKey.x + nextKey.width) <= area.x + 1,
            right: Math.min(key.x, nextKey.x) >= area.x + area.width - 1,
            topRight: Math.min(key.x, nextKey.x) >= area.x + area.width - 1 && key.y < area.y,
          }[placement];
          const clearHeading = title.y + title.height <= Math.min(val.y, key.y) + 1;
          const keysFit = [key, nextKey].every(box => box.x >= frame.x - 1
            && box.x + box.width <= frame.x + frame.width + 1
            && box.y >= frame.y - 1 && box.y + box.height <= frame.y + frame.height + 1);
          const separateRows = key.y + key.height <= nextKey.y + 1;
          return clearPlot && clearLegend && clearHeading && keysFit && separateRows ? [] : bounds;
        }).toEqual([]);
      };
      try {
        const target = "/slide[1]/chart[1]";
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=radarMarker",
          "--prop", "width=500pt", "--prop", "height=380pt", "--prop", "legend=bottom",
          "--prop", "legend.font=22pt", "--prop", "title=Radar review", "--prop", "plotFill=EFF4F8",
          "--prop", "categories=Quality,Speed,Scope,Experience", "--prop", `series1=${longSeries}:2,3,6,7`,
          "--prop", "series2=Previous results:3,2,5,4", "--prop", "hTitle=Regional score\nCoverage", "--prop", "vTitle=Scoring\nIndex",
          "--prop", "categoryTitleFont=22:983D61:Georgia:false", "--prop", "valueTitleFont=20:217762:Verdana:true",
          "--expect-version", String(cli("get").orderVersion));
        await check(canvas, ["Regional score", "Coverage"], "bottom");
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await panel.getByText("图表样式", { exact: true }).click();
        await panel.getByLabel("类别轴标题", { exact: true }).fill("Regional score\nEvidence");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await check(canvas, ["Regional score", "Evidence"], "bottom");
        for (const placement of ["left", "right", "topRight", "bottom"]) {
          cli("set", target, "--prop", "legend=" + placement,
            "--expect-version", String(cli("get", target).chart.styleVersion));
          await check(canvas, ["Regional score", "Evidence"], placement);
        }
        cli("set", target, "--prop", "legend=top",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await check(canvas, ["Regional score", "Evidence"], "top");
        await check(editor.locator("#pages .thumb").first(), ["Regional score", "Evidence"], "top");
        await editor.locator("#undo").click();
        await check(canvas, ["Regional score", "Evidence"], "bottom");
        await editor.locator("#redo").click();
        await check(canvas, ["Regional score", "Evidence"], "top");
        await editor.locator("#startSlideshow").click();
        await check(editor.locator("#slideshowFrame"), ["Regional score", "Evidence"], "top");
        await editor.locator("#slideshowFrame").press("Escape");
        cli("set", target, "--prop", "legend=topRight",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await check(editor.locator("#pages .thumb").first(), ["Regional score", "Evidence"], "topRight");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await check(canvas, ["Regional score", "Evidence"], "topRight");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, radarAxisTitles: true, allDockedLegendPositions: true, legendClearance: true, thumbnail: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-radar-axis-font") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const check = async (scope, categorySize) => {
        const category = scope.locator('[data-chart-category-label="1"]');
        await expect(category).toHaveText("WWWWW");
        await expect(category).toHaveAttribute("font-size", String(categorySize));
        await expect(category).toHaveAttribute("fill", "#983D61");
        assert.match(await category.evaluate(node => node.style.fontFamily), /Arial Black/);
        const value = scope.locator('[data-chart-radar-value-tick="4"]');
        await expect(value).toHaveAttribute("font-size", "32");
        await expect(value).toHaveAttribute("fill", "#217762");
        assert.match(await value.evaluate(node => node.style.fontFamily), /Georgia/);
        const limits = () => category.evaluate(node => {
          const nodes = [...node.ownerSVGElement.querySelectorAll("[data-chart-category-label]")];
          const area = node.ownerSVGElement.viewBox.baseVal;
          return nodes.map(text => {
            const { x, y, width, height } = text.getBBox();
            return { x, y, right: x + width, bottom: y + height, width: area.width, height: area.height };
          });
        });
        await expect.poll(async () => (await limits()).filter(box =>
          box.x < -0.01 || box.y < -0.01 || box.right > box.width + 0.01 ||
          box.bottom > box.height + 0.01)).toEqual([]);
      };
      try {
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=radarMarker",
          "--prop", "width=500pt", "--prop", "height=360pt", "--prop", "legend=none",
          "--prop", "categories=Top,WWWWW,Bottom,Short", "--prop", "series1=Scores:2,3,6,7",
          "--prop", "axisMin=0", "--prop", "axisMax=8", "--prop", "majorUnit=4",
          "--prop", "categoryAxisFont=36:983D61:Arial Black", "--prop", "valueAxisFont=24:217762:Georgia",
          "--expect-version", String(cli("get").orderVersion));
        await check(canvas, 48);
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await panel.getByText("图表样式", { exact: true }).click();
        const font = panel.getByLabel("类别轴刻度字号（pt）", { exact: true });
        await expect(font).toHaveValue("36");
        await font.fill("30");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await check(canvas, 40);
        await check(editor.locator("#pages .thumb").first(), 40);
        await editor.locator("#undo").click();
        await check(canvas, 48);
        await editor.locator("#redo").click();
        await check(canvas, 40);
        await editor.locator("#startSlideshow").click();
        await check(editor.locator("#slideshowFrame"), 40);
        await editor.locator("#slideshowFrame").press("Escape");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await check(canvas, 40);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, radarAxisFonts: true, boundedLabels: true, thumbnail: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-radar-marker-border") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const marker = (scope, series) => scope.locator(
        '[data-series="' + series + '"][data-category="0"] path[data-marker]',
      );
      const verify = async (scope, style) => {
        const first = marker(scope, 0);
        await expect(first).toHaveAttribute("stroke", style);
        await expect(first).toHaveAttribute("fill", "#155833");
        assert.ok(Number(await first.getAttribute("stroke-width")) > 0);
        assert.ok(await first.getAttribute("stroke-dasharray"));
      };
      try {
        const target = "/slide[1]/chart[1]";
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=radarMarker",
          "--prop", "categories=质量,速度,覆盖,体验",
          "--prop", "series1=实测:5,6,8,4", "--prop", "series2=目标:4,5,6,7",
          "--prop", "marker=circle:8:155833", "--prop", "markerBorder=AB3344:2.5:dash",
          "--expect-version", String(cli("get").orderVersion));
        const data = cli("get", target).chart.data;
        await verify(canvas, "#AB3344");
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await panel.getByText("图表样式", { exact: true }).click();
        const border = panel.getByLabel("标记描边", { exact: true });
        await expect(border).toHaveValue("#AB3344:2.5:dash");
        await border.fill("A23366:3:dash");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await verify(canvas, "#A23366");
        await expect(marker(canvas, 1)).toHaveAttribute("stroke", "#AB3344");
        cli("set", target + "/series[2]", "--prop", "markerBorder=none",
          "--expect-version", String(cli("get", target).chart.styleVersion));
        await expect(marker(canvas, 1)).toHaveAttribute("stroke", "none");
        await editor.locator("#undo").click();
        await expect(marker(canvas, 1)).toHaveAttribute("stroke", "#AB3344");
        await editor.locator("#redo").click();
        await expect(marker(canvas, 1)).toHaveAttribute("stroke", "none");
        await verify(editor.locator("#pages .thumb").first(), "#A23366");
        await editor.locator("#startSlideshow").click();
        await verify(editor.locator("#slideshowFrame"), "#A23366");
        await editor.locator("#slideshowFrame").press("Escape");
        assert.deepEqual(cli("get", target).chart.data, data);
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await verify(canvas, "#A23366");
      await expect(marker(canvas, 1)).toHaveAttribute("stroke", "none");

      // 用原生 DrawingML 描边验证导入与保存，不从编辑器预览状态造样。
      let chartPath;
      const gradient = '<a:gradFill xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:gsLst><a:gs pos="0"><a:srgbClr val="315A87"><a:alpha val="40000"/></a:srgbClr></a:gs><a:gs pos="100000"><a:srgbClr val="E68B42"/></a:gs></a:gsLst><a:lin ang="0" scaled="1"/></a:gradFill>';
      await reopenFromTree(() => {
        const parts = unzipSync(fs.readFileSync(sample));
        chartPath = Object.keys(parts).find(part => /^ppt\/charts\/chart[^/]*\.xml$/.test(part));
        assert.ok(chartPath);
        let changed = false;
        const xml = strFromU8(parts[chartPath]).replace(/<c:marker\b[^>]*>[\s\S]*?<\/c:marker>/, node => {
          const solid = /<a:solidFill\b[^>]*><a:srgbClr val="A23366"(?:\s*\/>|>[\s\S]*?<\/a:srgbClr>)<\/a:solidFill>/;
          assert.match(node, solid);
          changed = true;
          return node.replace(solid, gradient);
        });
        assert.ok(changed);
        parts[chartPath] = strToU8(xml);
        fs.writeFileSync(sample, zipSync(parts));
        const drafts = path.join(work, "local", "AAW-Presentation-Lab", "drafts");
        const checkpoints = fs.readdirSync(drafts).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
        assert.equal(checkpoints.length, 1);
        fs.renameSync(path.join(drafts, checkpoints[0]), path.join(drafts, "before-gradient-import.bak"));
      });
      const imported = digest();
      const verifyGradient = async (scope) => {
        const first = marker(scope, 0);
        await expect(first).toHaveAttribute("stroke", /^url\(#/);
        await expect(first).toHaveAttribute("fill", "#155833");
        const style = await first.evaluate(node => {
          const ref = node.getAttribute("stroke").slice(4, -1);
          const paint = node.ownerSVGElement.querySelector(ref);
          const series = node.ownerSVGElement.querySelectorAll('[data-series="0"] path[data-marker]');
          return {
            type: paint.localName.toLowerCase(),
            stops: [...paint.querySelectorAll("stop")].map(stop => [
              getComputedStyle(stop).stopColor.match(/\d+/g).map(Number),
              Number(stop.getAttribute("stop-opacity") ?? 1),
            ]),
            shared: [...series].every(point => point.getAttribute("stroke") === node.getAttribute("stroke")),
          };
        });
        assert.equal(style.type, "lineargradient");
        assert.ok(style.shared && style.stops.length >= 2);
        assert.deepEqual(style.stops[0], [[49, 90, 135], 0.4]);
        assert.deepEqual(style.stops.at(-1), [[230, 139, 66], 1]);
      };
      await verifyGradient(canvas);
      await verifyGradient(editor.locator("#pages .thumb").first());
      await editor.locator("#startSlideshow").click();
      await verifyGradient(editor.locator("#slideshowFrame"));
      await editor.locator("#slideshowFrame").press("Escape");
      await canvas.locator(".chart-object").click();
      const importPanel = editor.locator("#chartStyleEditor");
      const oldSize = await marker(canvas, 0).getAttribute("transform");
      await importPanel.getByText("图表样式", { exact: true }).click();
      await importPanel.getByLabel("标记大小（pt）", { exact: true }).fill("12");
      await importPanel.getByRole("button", { name: "应用图表样式" }).click();
      await expect(marker(canvas, 0)).not.toHaveAttribute("transform", oldSize);
      await verifyGradient(canvas);
      assert.equal(digest(), imported);
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toHaveText("已保存");
      assert.ok(strFromU8(unzipSync(fs.readFileSync(sample))[chartPath]).includes(gradient));
      await reopenFromTree();
      await verifyGradient(canvas);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, radarMarkerBorder: true, importedGradient: true, thumbnail: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-radar-automatic-plot" || mode === "--chart-radar-narrow-plot") {
      const narrow = mode === "--chart-radar-narrow-plot";
      const reference = JSON.parse(fs.readFileSync(path.join(path.dirname(fixture), "automatic-plot.json"), "utf8")
        .replace(/^\uFEFF/, ""));
      const thumbnails = editor.locator("#pages .thumb");
      const canvas = editor.locator("#canvas");
      await expect(thumbnails).toHaveCount(reference.length);
      const verify = async (scope, expected) => {
        const grid = scope.locator('[data-radar-grid="9"]');
        await expect(grid).toHaveCount(1);
        const [x, y, diameter] = await grid.evaluate((node, { width, height }) => {
          const view = node.ownerSVGElement.viewBox.baseVal;
          const first = node.points.getItem(0);
          const second = node.points.getItem(1);
          const radius = (second.x - first.x) / Math.sin(2 * Math.PI / node.points.numberOfItems);
          return [first.x / view.width * width, (first.y + radius) / view.height * height,
            radius * 2 / view.height * height];
        }, expected);
        const delta = Math.max(Math.abs(x - expected.x), Math.abs(y - expected.y),
          Math.abs(diameter - expected.diameter));
        assert.ok(delta < (narrow ? 5 : 2), JSON.stringify({ expected, x, y, diameter, delta }));
        if (narrow) {
          const labels = scope.locator("[data-chart-category-label]");
          if (expected.hidden) {
            await expect(labels).toHaveCount(0);
          } else {
            const wrapped = labels.filter({ has: editor.locator("tspan") });
            assert.equal((await wrapped.count()) > 0, expected.wrapped);
            const bounds = await labels.evaluateAll(nodes => nodes.map(node => {
              const box = node.getBBox();
              return [box.x, box.y, box.x + box.width, box.y + box.height,
                node.ownerSVGElement.viewBox.baseVal.width, node.ownerSVGElement.viewBox.baseVal.height];
            }));
            for (const [left, top, right, bottom, width, height] of bounds) {
              assert.ok(left >= -1 && top >= -1 && right <= width + 1 && bottom <= height + 1,
                JSON.stringify({ left, top, right, bottom, width, height }));
            }
          }
        }
        return delta;
      };
      const deltas = [];
      for (const [index, expected] of reference.entries()) {
        await thumbnails.nth(index).click();
        deltas.push(await verify(canvas, expected), await verify(thumbnails.nth(index), expected));
      }
      await editor.locator("#startSlideshow").click();
      deltas.push(await verify(editor.getByRole("dialog", { name: "幻灯片放映" }), reference.at(-1)));
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ samples: reference.length, maxDeltaPt: Math.max(...deltas), sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-radar-manual-plot") {
      const canvas = editor.locator("#canvas");
      const thumbnails = editor.locator("#pages .thumb");
      const ring = scope => scope.locator('[data-radar-grid="9"]');
      const verify = async (scope, bounds) => {
        await expect(ring(scope)).toHaveCount(1);
        const measure = () => ring(scope).evaluate(node => {
          const svg = node.ownerSVGElement.viewBox.baseVal;
          const top = node.points.getItem(0);
          const second = node.points.getItem(1);
          const angle = 2 * Math.PI / node.points.numberOfItems;
          return [top.x / svg.width, top.y / svg.height, (second.x - top.x) / Math.sin(angle) / svg.height];
        });
        const [left, top, width, height] = bounds;
        const radius = Math.min(width * 620, height * 380) / 2 / 380;
        const expected = [left + width / 2, top + height / 2 - radius, radius];
        await expect.poll(async () => (
          await measure()
        ).map((value, index) => Math.abs(value - expected[index]))).toEqual(
          expected.map(() => expect.closeTo(0, 3)),
        );
      };
      for (const [index, width] of [[1, .55], [2, .32]]) {
        const bounds = [.15, .1, width, .6];
        await thumbnails.nth(index).click();
        await verify(canvas, bounds);
        await verify(thumbnails.nth(index), bounds);
      }
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const edited = [.18, .14, .5, .45];
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const target = "/slide[3]/chart[1]";
        const version = cli("get", target).chart.styleVersion;
        cli("set", target, "--expect-version", String(version), "--prop", "plotLayout=" + edited.join(","));
        await expect.poll(() => cli("get", target).chart.plotLayout.bounds).toEqual(edited);
        await verify(canvas, edited);
        await editor.locator("#startSlideshow").click();
        await verify(editor.getByRole("dialog", { name: "幻灯片放映" }), edited);
        await editor.locator("#slideshow").press("Escape");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await thumbnails.nth(2).click();
      await verify(canvas, edited);
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ innerRadar: true, narrowerAxisControlsRadius: true, cover: ["canvas", "thumbnail", "slideshow", "save", "reopen"] }));
      return;
    }
    if (mode === "--chart-radar-clipping") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      try {
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=radarMarker",
          "--prop", "categories=质量,速度,覆盖,体验",
          "--prop", "series1=实测:11,6,9,4", "--prop", "series2=目标:4,5,6,7",
          "--prop", "axisMin=0", "--prop", "axisMax=7", "--prop", "majorUnit=1",
          "--prop", "gridlines=true", "--expect-version", String(cli("get").orderVersion));
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const verify = async scope => {
        const series = scope.locator('[data-radar-series="0"]');
        await expect(series).toHaveAttribute("clip-path", /^url\(#chart-radar-plot-/);
        const [point, boundary] = await series.evaluate(node => {
          const selector = node.getAttribute("clip-path").slice(4, -1);
          const rect = node.ownerSVGElement.querySelector(selector + " rect");
          return [Number(node.getAttribute("d").split(/\s+/)[2]), rect.y.baseVal.value];
        });
        assert.ok(point < boundary, "超量程数据点应保留其实际坐标");
        await expect(scope.locator("[data-radar-grid]")).toHaveCount(7);
      };
      const canvas = editor.locator("#canvas");
      const thumbnail = editor.locator("#pages .thumb").first();
      await verify(canvas);
      await verify(thumbnail);
      await editor.locator("#startSlideshow").click();
      await verify(editor.getByRole("dialog", { name: "幻灯片放映" }));
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const parts = unzipSync(fs.readFileSync(sample));
      const chart = Object.keys(parts).find(part => /^ppt\/charts\/[^/]+\.xml$/.test(part)
        && Buffer.from(parts[part]).includes("<c:radarChart>"));
      assert.ok(chart);
      const xml = Buffer.from(parts[chart]).toString();
      assert.match(xml, /<c:max val="7"\/>/);
      assert.match(xml, /<c:pt\b[^>]*\bidx="0"><c:v>11<\/c:v><\/c:pt>/);
      await reopenFromTree();
      await verify(canvas);
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ canvas: true, thumbnail: true, slideshow: true, reopened: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--auto-date-regional") {
      const reference = JSON.parse(fs.readFileSync(path.join(path.dirname(fixture), "regional-dates.json"), "utf8"));
      const canvas = editor.locator("#canvas");
      const format = reference.language === "fa-IR" ? 16 : 4;
      const expected = reference.native[format - 1];
      await editor.locator("#pages .thumb").nth(format < 15 ? format - 1 : format + 2).click();
      await expect(canvas.getByText(expected, { exact: true })).toBeVisible();
      await editor.locator("#pages .thumb").nth(14).click();
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      await editor.getByRole("combobox", { name: "插入占位符" }).selectOption({ label: "日期" });
      const dialog = editor.getByRole("dialog", { name: "插入日期和时间" });
      await dialog.getByLabel("格式语言").selectOption(reference.language);
      await dialog.getByLabel("格式", { exact: true }).selectOption(String(format));
      await dialog.getByRole("button", { name: "插入", exact: true }).click();
      await expect(canvas.getByText(expected, { exact: true })).toBeVisible();
      assert.equal(digest(), initial);
      if (reference.language === "fa-IR") {
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        const parts = unzipSync(fs.readFileSync(sample));
        assert.match(strFromU8(parts["ppt/slides/slide15.xml"]), /<a:fld\b[^>]+type="uaqdatetime2"/);
        await reopenFromTree();
        await editor.locator("#pages .thumb").nth(14).click();
        await expect(canvas.getByText(expected, { exact: true })).toBeVisible();
      }
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ language: reference.language, format, nativeDate: expected }));
      return;
    }
    if (mode === "--chart-bubble-shading") {
      const canvas = editor.locator("#canvas");
      const pages = editor.locator("#pages .thumb");
      const shape = (scope = canvas) => scope.locator('[data-chart-bubble-size][data-category="0"]');
      await expect(shape()).toHaveAttribute("data-chart-bubble-3d", "false");
      await pages.nth(1).click();
      await expect(shape()).toHaveAttribute("data-chart-bubble-3d", "true");
      await expect(canvas.locator('radialGradient[id^="chart-bubble-shade-"]')).toBeAttached();
      const surface = shape().locator("xpath=preceding-sibling::*[1]");
      await expect(surface).toHaveAttribute("opacity", "0.5");
      await expect(surface.locator("circle")).toHaveCount(2);
      await expect(shape(pages.nth(1))).toHaveAttribute("data-chart-bubble-3d", "true");
      await canvas.locator(".chart-object").click();
      const panel = editor.locator("#chartStyleEditor");
      const series = panel.getByLabel("所有气泡系列", { exact: true });
      if (!await series.isVisible()) await panel.getByText("图表样式", { exact: true }).click();
      await series.selectOption("false");
      await panel.getByRole("button", { name: "应用图表样式" }).click();
      const inherited = canvas.locator('[data-chart-bubble-size][data-category="1"]');
      await expect(inherited).toHaveAttribute("data-chart-bubble-3d", "false");
      await expect(shape()).toHaveAttribute("data-chart-bubble-3d", "true");
      await editor.locator("#undo").click();
      await expect(inherited).toHaveAttribute("data-chart-bubble-3d", "true");
      await pages.first().click();
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const target = "/slide[1]/chart[1]";
        cli("set", target, "--expect-version", String(cli("get", target).chart.styleVersion),
          "--prop", "bubbleSeries1.threeD=true", "--prop", "bubblePoint1.1.threeD=false");
        await expect(shape()).toHaveAttribute("data-chart-bubble-3d", "false");
        await expect(canvas.locator('[data-chart-bubble-size][data-category="1"]')).toHaveAttribute("data-chart-bubble-3d", "true");
        await editor.locator("#startSlideshow").click();
        const show = editor.locator("#slideshowFrame");
        await expect(shape(show)).toHaveAttribute("data-chart-bubble-3d", "false");
        await expect(show.locator('[data-chart-bubble-size][data-category="1"]')).toHaveAttribute("data-chart-bubble-3d", "true");
        await show.press("Escape");
        assert.equal(digest(), initial);
        const [saved] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
          editor.locator("#save").click(),
        ]);
        assert.ok(saved.ok(), await saved.text());
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await expect(shape()).toHaveAttribute("data-chart-bubble-3d", "false");
      await expect(canvas.locator('[data-chart-bubble-size][data-category="1"]')).toHaveAttribute("data-chart-bubble-3d", "true");
      const before = unzipSync(fs.readFileSync(fixture));
      const after = unzipSync(fs.readFileSync(sample));
      const preserved = Object.keys(before).filter(part => part.startsWith("ppt/embeddings/")
        || part === "ppt/charts/chart2.xml");
      assert.ok(preserved.length > 1);
      for (const part of preserved) assert.deepEqual(after[part], before[part]);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ nativeBubble3D: true, override: true, reopened: true }));
      return;
    }
    if (mode === "--chart-bubble-x-grid") {
      const handle = await main.evaluate((path) => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      try {
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=bubble",
          "--prop", "series1=Observations:2000000,6000000,4000000",
          "--prop", "axisMin=0", "--prop", "axisMax=8000000", "--prop", "majorUnit=2000000",
          "--prop", "valueAxisFont=18pt",
          "--prop", "x1=1,3,5", "--prop", "size1=4,9,16",
          "--prop", "xAxisMin=0", "--prop", "xAxisMax=12", "--prop", "xMajorUnit=4", "--prop", "xMinorUnit=2",
            "--prop", "categoryMinorTickMark=out",
          "--prop", "xGridlines=true", "--prop", "xMinorGridlines=true", "--prop", "xMinorGridlineColor=184677",
          "--expect-version", String(cli("get").orderVersion));
      } finally {
        await main.evaluate((lease) => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const canvas = editor.locator("#canvas");
      const readLines = (scope, level) => scope.locator(`[data-chart-x-${level}-grid]`);
      const checkLabelClearance = async scope => {
        const axis = scope.locator("[data-chart-category-axis]");
        await expect(axis).toBeAttached();
        const clearance = await axis.evaluate(line => {
          const svg = line.ownerSVGElement;
          const ticks = [...svg.querySelectorAll('[data-chart-axis-tick^="category-"]')];
          const bottom = Math.max(line.y1.baseVal.value, ...ticks.map(tick => tick.getBBox().y + tick.getBBox().height));
          return [...svg.querySelectorAll("[data-chart-category-label]")].map(label => label.getBBox().y - bottom);
        });
        assert.ok(clearance.length === 4 && clearance.every(gap => gap > 0), JSON.stringify(clearance));
        const valueBounds = await scope.locator("[data-chart-value-tick]").evaluateAll(labels => labels.map(label => {
          const { x, width } = label.getBBox();
          const svg = label.ownerSVGElement;
          const axis = svg.querySelector("[data-chart-value-axis]");
          const marks = [...svg.querySelectorAll('[data-chart-axis-tick^="value-"]')];
          const left = Math.min(axis.x1.baseVal.value, ...marks.map(mark => mark.getBBox().x));
          return { x, gap: left - (x + width), text: label.textContent };
        }));
        assert.ok(valueBounds.some(label => label.text === "8000000"));
        assert.ok(valueBounds.every(label => label.x >= 0 && label.gap > 0), JSON.stringify(valueBounds));
      };
      await expect(canvas.locator("[data-chart-bubble-size]")).toHaveCount(3);
      await checkLabelClearance(canvas);
      await expect(readLines(canvas, "minor")).toHaveCount(3);
      await canvas.locator(".chart-object").click();
      const style = editor.locator("#chartStyleEditor");
      const minorToggle = style.getByLabel("横轴次网格线", { exact: true });
      const showStyle = async () => {
        if (!await minorToggle.isVisible()) await style.getByText("图表样式", { exact: true }).click();
      };
      const apply = () => style.getByRole("button", { name: "应用图表样式" }).click();
      await showStyle();
      await style.getByText("网格线外观", { exact: true }).click();
      const color = style.getByLabel("横轴次网格线颜色", { exact: true });
      await expect(color).toHaveValue("#184677");
      await color.fill("#7C3455");
      await style.getByLabel("横轴标签角度（°）", { exact: true }).fill("50");
      await apply();
      await expect(readLines(canvas, "minor").first()).toHaveAttribute("stroke", "#7C3455");
      const checkRotation = scope => expect(scope.locator("[data-chart-category-label]").first())
        .toHaveAttribute("transform", /^rotate\(50 /);
      await checkRotation(canvas);
      await showStyle();
      await minorToggle.uncheck();
      await apply();
      await expect(readLines(canvas, "minor")).toHaveCount(0);
      await expect(readLines(canvas, "major")).toHaveCount(4);
      await editor.locator("#undo").click();
      await expect(readLines(canvas, "minor").first()).toHaveAttribute("stroke", "#7C3455");
      await editor.locator("#startSlideshow").click();
      const show = editor.getByRole("dialog", { name: "幻灯片放映" });
      await expect(readLines(show, "minor")).toHaveCount(3);
      await checkLabelClearance(show);
      await checkRotation(show);
      await expect(readLines(show, "minor").first()).toHaveAttribute("stroke", "#7C3455");
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      await reopenFromTree();
      await checkRotation(canvas);
      await expect(readLines(canvas, "minor")).toHaveCount(3);
      await expect(readLines(canvas, "minor").first()).toHaveAttribute("stroke", "#7C3455");
      await expect(canvas.locator("[data-chart-bubble-size]")).toHaveCount(3);
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, bubblePoints: 3, independentMajorGrid: true, slideshow: true, reopened: true }));
      return;
    }
    if (mode === "--chart-label-font") {
      await editor.getByRole("button", { name: "插入", exact: true }).click();
      await insertChart("column");
      await editor.locator("#canvas .chart-object").click();
      const style = editor.locator("#chartStyleEditor");
      await style.getByText("图表样式", { exact: true }).click();
      await style.getByText("数据标签", { exact: true }).click();
      await style.getByLabel("显示数值", { exact: true }).check();
      await style.getByLabel("标签字体", { exact: true }).fill("Courier New");
      await style.getByRole("button", { name: "应用图表样式" }).click();
      const label = scope => scope.locator("[data-label-series='0'][data-label-category='0']");
      const face = /Courier New/;
      await expect(label(editor.locator("#canvas"))).toHaveCSS("font-family", face);
      await editor.locator("#startSlideshow").click();
      await expect(label(editor.getByRole("dialog", { name: "幻灯片放映" }))).toHaveCSS("font-family", face);
      await editor.locator("#slideshow").press("Escape");
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const output = unzipSync(fs.readFileSync(sample));
      const parts = Object.keys(output).filter(name => /^ppt\/charts\/[^/]+\.xml$/.test(name));
      assert.equal(parts.length, 1);
      const chartXml = Buffer.from(output[parts[0]]).toString();
      for (const script of ["latin", "ea", "cs"])
        assert.match(chartXml, new RegExp(`<a:${script}[^>]*typeface="Courier New"`));
      await reopenFromTree();
      await expect(label(editor.locator("#canvas"))).toHaveCSS("font-family", face);
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ face: "Courier New", rightPane: true, slideshow: true, saved: true, reopened: true }));
      return;
    }
    if (mode === "--chart-label-native-anchor") {
      const canvas = editor.locator("#canvas");
      const thumbs = editor.locator("#pages .thumb");
      const read = async scope => {
        const label = scope.locator('foreignObject[data-label-series="0"][data-label-category="0"]');
        await expect(label).toBeVisible();
        return await label.evaluate(node =>
          ["x", "y", "width"].map(key => Number(node.getAttribute(key)) * 0.75));
      };
      await thumbs.first().click();
      const first = await read(canvas);
      await thumbs.nth(1).click();
      const second = await read(canvas);
      const reference = JSON.parse(fs.readFileSync(fixture + ".json", "utf8"));
      for (const [index, [x, y]] of [first, second].entries()) {
        assert.ok(Math.abs(x - reference[index].x) < 0.05, JSON.stringify({ first, second, reference }));
        assert.ok(Math.abs(y - reference[index].y) < 0.05, JSON.stringify({ first, second, reference }));
      }
      assert.ok(Math.abs(second[0] - first[0] - 24.8) < 0.05, JSON.stringify({ first, second }));
      assert.ok(Math.abs(second[1] - first[1]) < 0.05, JSON.stringify({ first, second }));
      assert.equal(first[2], 145);
      assert.equal(second[2], 145);
      for (const [index, expected] of [first, second].entries()) {
        const measured = await read(thumbs.nth(index));
        assert.ok(Math.abs(measured[0] - expected[0]) < 0.05, JSON.stringify({ measured, expected }));
      }
      await editor.locator("#startSlideshow").click();
      const projected = await read(editor.locator("#slideshowFrame"));
      assert.ok(Math.abs(projected[0] - second[0]) < 0.05, JSON.stringify({ projected, second }));
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ first, second, shift: second[0] - first[0] }));
      return;
    }
    if (mode === "--chart-label-native-fonts") {
      const canvas = editor.locator("#canvas");
      const thumbnails = editor.locator("#pages .thumb");
      const fonts = [["Arial", 10], ["Arial", 20], ["Times New Roman", 16], ["Microsoft YaHei", 14]];
      const reference = JSON.parse(fs.readFileSync(fixture + ".json", "utf8"));
      let maxTopError = 0;
      let maxLeftError = 0;
      const verify = async (scope, face, size, expected, width = 145) => {
        const label = scope.locator('foreignObject[data-label-series="0"][data-label-category="0"]');
        await expect(label.locator("span").first()).toBeVisible();
        const metrics = await label.evaluate(node => {
          const text = node.querySelector("span");
          const rect = node.parentElement.querySelector('[data-label-key-series="0"][data-label-key-category="0"] rect');
          const style = getComputedStyle(text);
          const frame = node.firstElementChild;
          const row = frame.firstElementChild.getBoundingClientRect();
          const bounds = frame.getBoundingClientRect();
          const scale = bounds.width / Number(node.getAttribute("width"));
          return {
            face: style.fontFamily, size: parseFloat(style.fontSize),
            x: Number(node.getAttribute("x")) * 0.75,
            y: Number(node.getAttribute("y")) * 0.75,
            width: Number(node.getAttribute("width")) * 0.75,
            keyWidth: rect ? Number(rect.getAttribute("width")) * 0.75 : 0,
            leftInset: ((rect ?? text).getBoundingClientRect().left - bounds.left) / scale,
            rowTop: (row.top - bounds.top) / scale,
            frameHeight: bounds.height / scale,
            rowHeight: row.height / scale,
            keyViewportHeight: rect ? rect.ownerSVGElement.getBoundingClientRect().height / scale : 0,
          };
        });
        assert.ok(metrics.face.includes(face), JSON.stringify(metrics));
        assert.ok(Math.abs(metrics.size * 0.75 - size) < 0.01, JSON.stringify(metrics));
        assert.ok(Math.abs(metrics.width - width) < 0.01, JSON.stringify(metrics));
        const hasKey = expected.legendKey !== false;
        assert.ok(Math.abs(metrics.keyWidth - (hasKey ? size * 0.5 : 0)) < 0.01, JSON.stringify(metrics));
        assert.ok(Math.abs(metrics.leftInset - 4) < 0.1, JSON.stringify(metrics));
        const expectedRowTop = Math.max(2, (metrics.frameHeight - metrics.rowHeight) / 2);
        assert.ok(Math.abs(metrics.rowTop - expectedRowTop) < 0.1, JSON.stringify(metrics));
        assert.ok(Math.abs(metrics.keyViewportHeight - (hasKey ? size * 1.2 / 0.75 : 0)) < 0.1, JSON.stringify(metrics));
        let expectedTop = expected.top;
        if (expected.tip != null) {
          const bar = scope.locator('rect[data-series="0"][data-category="0"]');
          const tip = await bar.evaluate((node, upward) =>
            (Number(node.getAttribute("y")) + (upward ? 0 : Number(node.getAttribute("height")))) * 0.75,
          expected.upward);
          expectedTop += tip - expected.tip;
        }
        if (expected.tipX != null) {
          const bar = scope.locator('rect[data-series="0"][data-category="0"]');
          const { tip, center } = await bar.evaluate((node, rightward) => ({
            tip: (Number(node.getAttribute("x")) + (rightward ? Number(node.getAttribute("width")) : 0)) * 0.75,
            center: (Number(node.getAttribute("y")) + Number(node.getAttribute("height")) / 2) * 0.75,
          }), expected.rightward);
          expectedTop += center - expected.centerY;
          const expectedLeft = expected.left + tip - expected.tipX;
          // 保存的宽度变更会以朝左柱的右边界为锚点。
          const leftError = Math.abs(metrics.x - expectedLeft + (expected.rightward ? 0 : width - 145));
          assert.ok(leftError < (hasKey ? 1.4 : 0.15), JSON.stringify({ ...metrics, expectedLeft }));
          maxLeftError = Math.max(maxLeftError, leftError);
        }
        const topError = Math.abs(metrics.y - expectedTop);
        assert.ok(topError < 0.15, JSON.stringify({ ...metrics, expectedTop }));
        maxTopError = Math.max(maxTopError, topError);
        return label;
      };
      for (const [index, [face, size]] of fonts.entries()) {
        await thumbnails.nth(index).click();
        await verify(canvas, face, size, reference[index]);
        await verify(thumbnails.nth(index), face, size, reference[index]);
      }
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const target = "/slide[1]/chart[1]";
        await thumbnails.first().click();
        cli("set", target, "--expect-version", String(cli("get", target).chart.styleVersion),
          "--prop", "series1.dataLabel1.w=" + 160 / 620,
          "--prop", "series1.dataLabel1.text=Ready");
        await expect(canvas.locator('foreignObject[data-label-series="0"][data-label-category="0"]')).toHaveText("Ready");
        await verify(canvas, "Arial", 10, reference[0], 160);
        await editor.locator("#startSlideshow").click();
        await verify(editor.locator("#slideshowFrame"), "Arial", 10, reference[0], 160);
        await editor.locator("#slideshowFrame").press("Escape");
        assert.equal(digest(), initial);
        const [save] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
          editor.locator("#save").click(),
        ]);
        assert.ok(save.ok(), await save.text());
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await expect(await verify(canvas, "Arial", 10, reference[0], 160)).toHaveText("Ready");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ fonts, maxTopError, maxLeftError, manualWidth: 160, officeLayoutExtension: true, reopened: true }));
      return;
    }
    if (mode === "--chart-label-legend-key") {
      const canvas = editor.locator("#canvas");
      const thumbnails = editor.locator("#pages .thumb");
      const key = (scope, point) => scope.locator(`[data-label-key-series="0"][data-label-key-category="${point}"]`);
      for (const [index, glyph] of ["rect", "line", "rect"].entries()) {
        await thumbnails.nth(index).click();
        await expect(key(canvas, 0).locator(glyph)).toHaveCount(1);
        await expect(key(thumbnails.nth(index), 0)).toHaveCount(1);
        await expect(key(canvas, 1)).toHaveCount(0);
        await expect(canvas.locator('[data-label-series="0"][data-label-category="1"]')).not.toHaveText("");
      }
      assert.equal(await key(canvas, 0).locator("rect").getAttribute("fill"),
        await canvas.locator('path[data-series="0"][data-category="0"]').getAttribute("fill"));
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        await thumbnails.first().click();
        const target = "/slide[1]/chart[1]";
        cli("set", target, "--expect-version", String(cli("get", target).chart.styleVersion),
          "--prop", "series1.dataLabel2.legendKey=true");
        await expect(key(canvas, 1).locator("rect")).toHaveCount(1);
        await editor.locator("#undo").click();
        await expect(key(canvas, 1)).toHaveCount(0);
        await editor.locator("#redo").click();
        await expect(key(canvas, 1).locator("rect")).toHaveCount(1);
        await editor.locator("#startSlideshow").click();
        await expect(key(editor.locator("#slideshowFrame"), 1)).toHaveCount(1);
        await editor.locator("#slideshowFrame").press("Escape");
        cli("add", "/slide[3]", "--expect-version", String(cli("get").orderVersion));
        cli("add", "/slide[4]", "--type", "chart", "--prop", "chartType=column",
          "--prop", "categories=Alpha,Beta", "--prop", "series1=Delivery:1,2",
          "--prop", "dataLabels=value", "--expect-version", String(cli("get").orderVersion));
        await thumbnails.nth(3).click();
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await panel.getByText("图表样式", { exact: true }).click();
        await panel.getByText("数据标签", { exact: true }).click();
        await panel.getByLabel("显示图例项标示", { exact: true }).check();
        await panel.getByText("系列标签格式", { exact: true }).click();
        await panel.getByLabel("系列标签图例项标示", { exact: true }).selectOption("false");
        await panel.getByText("单点标签", { exact: true }).click();
        await panel.getByLabel("标签数据点", { exact: true }).selectOption("1");
        await panel.getByLabel("单点标签图例项标示", { exact: true }).selectOption("true");
        await panel.getByLabel("单点标签文字", { exact: true }).fill("QA 2");
        await panel.getByLabel("标签横向（%）", { exact: true }).fill("30");
        await panel.getByLabel("标签纵向（%）", { exact: true }).fill("20");
        await panel.getByLabel("标签宽度（%）", { exact: true }).fill("18");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await expect(key(canvas, 0)).toHaveCount(0);
        await expect(key(canvas, 1).locator("rect")).toHaveCount(1);
        const manual = canvas.locator('foreignObject[data-label-series="0"][data-label-category="1"]');
        await expect(manual).toHaveText("QA 2");
        assert.ok(await manual.evaluate(node => {
          const key = node.parentElement.querySelector('[data-label-key-category="1"]');
          const bounds = key.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(node.firstElementChild);
          const textBounds = text.getBoundingClientRect();
          return bounds.width > 0 && bounds.right < textBounds.left;
        }), "手动定位标签的标示应在文字左侧");
        const authored = "/slide[4]/chart[1]";
        cli("set", authored + "/series[1]", "--expect-version", String(cli("get", authored).chart.styleVersion),
          "--order-version", String(cli("get").orderVersion), "--prop", "dataLabels.legendKey=inherit");
        await expect(key(canvas, 0)).toHaveCount(1);
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await thumbnails.first().click();
      await expect(key(canvas, 1)).toHaveCount(1);
      await thumbnails.nth(3).click();
      await expect(key(canvas, 1)).toHaveCount(1);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ nativeGlyphs: ["column", "line", "pie"], pointOverride: true, interfaceEditing: true, reopened: true }));
      return;
    }
    if (mode === "--chart-label-separators") {
      const handle = await main.evaluate((path) => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const verify = async (scope, first, second) => {
        await expect(scope.locator('[data-label-series="0"]')).toHaveText(first);
        await expect(scope.locator('[data-label-series="1"]')).toHaveText(second);
      };
      try {
        const target = "/slide[1]/chart[1]";
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=column",
          "--prop", "categories=Alpha,Beta", "--prop", "series1=Delivery:1,2",
          "--prop", "series2=Quality:3,4", "--prop", "dataLabels=value,category",
          "--prop", "dataLabels.separator= · ", "--expect-version", String(cli("get").orderVersion));
        await verify(canvas, ["Alpha · 1", "Beta · 2"], ["Alpha · 3", "Beta · 4"]);
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await panel.getByText("图表样式", { exact: true }).click();
        await panel.getByText("数据标签", { exact: true }).click();
        await panel.getByText("系列标签格式", { exact: true }).click();
        await panel.getByLabel("系列标签自定义分隔符", { exact: true }).check();
        await expect(panel.getByLabel("系列标签分隔符", { exact: true })).toHaveValue("");
        await panel.getByText("单点标签", { exact: true }).click();
        await panel.getByLabel("标签数据点", { exact: true }).selectOption("0");
        await panel.getByLabel("单点标签自定义分隔符", { exact: true }).check();
        await panel.getByLabel("单点标签分隔符", { exact: true }).fill(" / ");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await verify(canvas, ["Alpha / 1", "Beta2"], ["Alpha · 3", "Beta · 4"]);
        const set = (path, prop) => cli("set", path, "--prop", prop,
          "--expect-version", String(cli("get", target).chart.styleVersion));
        set(target, "dataLabels.separator= + ");
        await verify(canvas, ["Alpha / 1", "Beta2"], ["Alpha + 3", "Beta + 4"]);
        set(target + "/series[1]", "dataLabels.separatorMode=inherit");
        await verify(canvas, ["Alpha / 1", "Beta + 2"], ["Alpha + 3", "Beta + 4"]);
        await editor.locator("#undo").click();
        await verify(canvas, ["Alpha / 1", "Beta2"], ["Alpha + 3", "Beta + 4"]);
        await editor.locator("#redo").click();
        await verify(canvas, ["Alpha / 1", "Beta + 2"], ["Alpha + 3", "Beta + 4"]);
        const mark = (scope) => scope.locator('text[data-label-series="0"][data-label-category="0"]');
        const width = (scope) => mark(scope).evaluate((node) => node.getComputedTextLength());
        const originalWidth = await width(canvas);
        const thumbnail = editor.locator("#pages .thumb").first();
        const thumbnailWidth = await width(thumbnail);
        set(target, "dataLabel1.separator=    /    ");
        const verifySpaces = async (scope, baseline = originalWidth) => {
          await expect.poll(() => mark(scope).textContent()).toBe("Alpha    /    1");
          const spacedWidth = await width(scope);
          assert.ok(spacedWidth > baseline + 8, JSON.stringify({ baseline, spacedWidth }));
          return spacedWidth;
        };
        const spacedWidth = await verifySpaces(canvas);
        await verifySpaces(thumbnail, thumbnailWidth);
        set(target, "dataLabel1.separator=\n\n");
        const verifyBlankLine = async (scope) => {
          await expect(mark(scope).locator("tspan")).toHaveText(["Alpha", "", "1"]);
          const metrics = await mark(scope).evaluate((node) => {
            const first = node.firstElementChild.getStartPositionOfChar(0).y;
            const last = node.lastElementChild.getStartPositionOfChar(0).y;
            return { distance: last - first, lineHeight: Number(node.getAttribute("font-size")) };
          });
          assert.ok(Math.abs(metrics.distance - 2 * metrics.lineHeight) < 0.2, JSON.stringify(metrics));
          return metrics;
        };
        const lineMetrics = await verifyBlankLine(canvas);
        await verifyBlankLine(thumbnail);
        await editor.locator("#startSlideshow").click();
        await verifyBlankLine(editor.locator("#slideshowFrame"));
        await editor.locator("#slideshowFrame").press("Escape");
        console.log(JSON.stringify({ originalWidth, spacedWidth, ...lineMetrics }));
        await editor.locator("#undo").click();
        await verifySpaces(canvas);
        await editor.locator("#startSlideshow").click();
        await verifySpaces(editor.locator("#slideshowFrame"));
        await editor.locator("#slideshowFrame").press("Escape");
        assert.equal(digest(), initial);
        const [save] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
          editor.locator("#save").click(),
        ]);
        assert.ok(save.ok(), await save.text());
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate((lease) => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await verify(canvas, ["Alpha / 1", "Beta + 2"], ["Alpha + 3", "Beta + 4"]);
      assert.equal(await canvas.locator('text[data-label-series="0"][data-label-category="0"]').textContent(), "Alpha    /    1");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, layeredSeparators: true, separatorWhitespace: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-series-label-format") {
      const handle = await main.evaluate((path) => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const verify = async (scope, first, second) => {
        await expect(scope.locator('[data-label-series="0"]')).toHaveText(first);
        await expect(scope.locator('[data-label-series="1"]')).toHaveText(second);
      };
      const open = async (summary) => {
        if (!(await summary.evaluate(node => node.parentElement.open))) await summary.click();
      };
      try {
        const target = "/slide[1]/chart[1]";
        const seeded = cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=column",
          "--prop", "categories=Alpha,Beta", "--prop", "series1=Delivery:0.125,0.75",
          "--prop", "series2=Quality:0.25,0.5", "--prop", "dataLabels=value",
          "--prop", "dataLabels.numFmt=0.00", "--prop", "dataLabel1.numFmt=0.0%",
          "--expect-version", String(cli("get").orderVersion));
        await expect.poll(() => canvas.evaluate(() => state.rev)).toBe(seeded.rev);
        await expect(canvas.locator(".chart-object")).toHaveCount(1);
        assert.deepEqual(runtimeErrors, []);
        await verify(canvas, ["12.5%", "0.75"], ["0.25", "0.50"]);
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await open(panel.getByText("图表样式", { exact: true }));
        await open(panel.getByText("数据标签", { exact: true }));
        await open(panel.getByText("系列标签格式", { exact: true }));
        const index = panel.getByLabel("格式所属系列", { exact: true });
        const mode = panel.getByLabel("系列标签数字格式", { exact: true });
        const code = panel.getByLabel("系列标签格式代码", { exact: true });
        await expect(mode).toHaveValue("inherit");
        await mode.selectOption("custom");
        await code.fill("0.000");
        await index.selectOption("1");
        await mode.selectOption("source");
        await index.selectOption("0");
        await expect(code).toHaveValue("0.000");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await verify(canvas, ["12.5%", "0.750"], ["0.25", "0.5"]);
        const revision = () => String(cli("get", target).chart.styleVersion);
        cli("set", target, "--prop", "dataLabels.numFmt=0.0", "--expect-version", revision());
        await verify(canvas, ["12.5%", "0.750"], ["0.25", "0.5"]);
        cli("set", target + "/series[2]", "--prop", "dataLabels.numFmt=inherit", "--expect-version", revision());
        await verify(canvas, ["12.5%", "0.750"], ["0.3", "0.5"]);
        await editor.locator("#undo").click();
        await verify(canvas, ["12.5%", "0.750"], ["0.25", "0.5"]);
        await editor.locator("#redo").click();
        await verify(canvas, ["12.5%", "0.750"], ["0.3", "0.5"]);
        await editor.locator("#startSlideshow").click();
        await verify(editor.locator("#slideshowFrame"), ["12.5%", "0.750"], ["0.3", "0.5"]);
        await editor.locator("#slideshowFrame").press("Escape");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate((lease) => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await verify(canvas, ["12.5%", "0.750"], ["0.3", "0.5"]);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, seriesNumberFormats: true, pointOverride: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-point-label-format") {
      const handle = await main.evaluate((path) => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const verify = async (scope, texts) => {
        const labels = scope.locator('[data-label-series="0"]');
        await expect(labels).toHaveText(texts);
      };
      const canvas = editor.locator("#canvas");
      const target = "/slide[1]/chart[1]";
      try {
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=column",
          "--prop", "categories=Alpha,Beta", "--prop", "series1=Completion:0.125,0.75",
          "--prop", "dataLabels=value", "--prop", "dataLabels.numFmt=0.00",
          "--expect-version", String(cli("get").orderVersion));
        await verify(canvas, ["0.13", "0.75"]);
        await canvas.locator(".chart-object").click();
        const panel = editor.locator("#chartStyleEditor");
        await panel.getByText("图表样式", { exact: true }).click();
        await panel.getByText("数据标签", { exact: true }).click();
        await panel.getByText("单点标签", { exact: true }).click();
        const category = panel.getByLabel("标签数据点", { exact: true });
        const format = panel.getByLabel("单点标签数字格式", { exact: true });
        const code = panel.getByLabel("单点标签格式代码", { exact: true });
        await category.selectOption("0");
        await expect(format).toHaveValue("inherit");
        await format.selectOption("custom");
        await code.fill("0.0%");
        await category.selectOption("1");
        await expect(format).toHaveValue("inherit");
        await format.selectOption("custom");
        await code.fill("0.000");
        await category.selectOption("0");
        await expect(code).toHaveValue("0.0%");
        await panel.getByRole("button", { name: "应用图表样式" }).click();
        await verify(canvas, ["12.5%", "0.750"]);
        const set = (property) => cli("set", target, "--prop", property,
          "--expect-version", String(cli("get", target).chart.styleVersion),
          "--order-version", String(cli("get").orderVersion));
        set("dataLabel2.numFmt=source");
        await verify(canvas, ["12.5%", "0.75"]);
        set("dataLabel1.numFmt=inherit");
        await verify(canvas, ["0.13", "0.75"]);
        await editor.locator("#undo").click();
        await verify(canvas, ["12.5%", "0.75"]);
        await editor.locator("#redo").click();
        await verify(canvas, ["0.13", "0.75"]);
        await editor.locator("#undo").click();
        await verify(canvas, ["12.5%", "0.75"]);
        await editor.locator("#startSlideshow").click();
        await verify(editor.locator("#slideshowFrame"), ["12.5%", "0.75"]);
        await editor.locator("#slideshowFrame").press("Escape");
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate((lease) => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const parts = unzipSync(fs.readFileSync(sample));
      const chart = Object.keys(parts).find(part => /^ppt\/charts\/chart[^/]*\.xml$/.test(part));
      assert.ok(chart);
      const xml = strFromU8(parts[chart]);
      assert.match(xml, /<c:idx val="0"\/><c:numFmt[^>]*formatCode="0\.0%" sourceLinked="0"/);
      assert.match(xml, /<c:idx val="1"\/><c:numFmt[^>]*formatCode="General" sourceLinked="1"/);
      await reopenFromTree();
      await verify(canvas, ["12.5%", "0.75"]);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, pointNumberFormat: true, slideshow: true, undoRedo: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-label-auto-size-edges") {
      const handle = await main.evaluate((path) => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const canvas = editor.locator("#canvas");
      const measure = async (scope) => {
        const marks = scope.locator('foreignObject[data-label-series="0"]');
        await expect(marks).toHaveText(["Right edge", "Bottom edge"]);
        return marks.evaluateAll(nodes => nodes.map(node => {
          const box = node.ownerSVGElement.viewBox.baseVal;
          const background = node.parentElement.querySelector(
            '[data-label-box-series="0"][data-label-box-category="' +
              node.getAttribute("data-label-category") + '"]',
          );
          return {
            x: node.x.baseVal.value, y: node.y.baseVal.value,
            width: node.width.baseVal.value, height: node.height.baseVal.value,
            contentHeight: node.firstElementChild.offsetHeight,
            chartWidth: box.width, chartHeight: box.height,
            backgroundHeight: background?.height.baseVal.value,
          };
        }));
      };
      const check = async (scope) => {
        await expect.poll(async () => (await measure(scope))[1].backgroundHeight ?? 0).toBeGreaterThan(0);
        const bounds = await measure(scope);
        assert.ok(bounds.every(b => b.width > 25 && b.height >= b.contentHeight &&
          b.x >= 0 && b.x + b.width <= b.chartWidth + 1e-6 &&
          b.y >= 0 && b.y + b.height <= b.chartHeight + 1e-6), JSON.stringify(bounds));
        assert.equal(bounds[1].backgroundHeight, bounds[1].height);
        return bounds;
      };
      try {
        const chart = "/slide[1]/chart[1]";
        cli("add", "/slide[1]", "--type", "chart", "--prop", "chartType=column",
          "--prop", "categories=Alpha,Beta", "--prop", "series1=Delivery:1,2",
          "--prop", "labelFill=EAF5DB", "--expect-version", String(cli("get").orderVersion));
        await expect(canvas.locator(".chart-object")).toHaveCount(1);
        cli("set", chart, "--expect-version", String(cli("get", chart).chart.styleVersion),
          "--prop", "dataLabel1.text=Right edge", "--prop", "dataLabel1.x=1",
          "--prop", "dataLabel1.y=0.1", "--prop", "dataLabel1.h=0.18",
          "--prop", "dataLabel2.text=Bottom edge", "--prop", "dataLabel2.x=0.18",
          "--prop", "dataLabel2.y=1", "--prop", "dataLabel2.w=0.24");
        console.log(JSON.stringify({ initialEdges: await measure(canvas) }));
        const bounds = await check(canvas);
        await check(editor.locator("#pages .thumb").first());
        await editor.locator("#startSlideshow").click();
        assert.deepEqual(await check(editor.locator("#slideshowFrame")), bounds);
        await editor.locator("#slideshowFrame").press("Escape");
        const layout = cli("get", chart).chart.dataLabels.series["0"].points;
        assert.deepEqual(layout["0"].layout.bounds, [1, 0.1, null, 0.18]);
        assert.deepEqual(layout["1"].layout.bounds, [0.18, 1, 0.24, null]);
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate((lease) => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await check(canvas);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rightPane: true, boundedAutomaticSize: true, thumbnail: true, slideshow: true, sourceUnchangedUntilSave: true, reopened: true }));
      return;
    }
    if (mode === "--chart-label-auto-width" || mode === "--chart-label-auto-height") {
      const read = async (scope) => {
        const dimensions = [];
        for (const [category, name, alignment] of [[0, "Ready", "right"], [1, "In progress", "center"]]) {
          const mark = scope.locator(`foreignObject[data-label-series="0"][data-label-category="${category}"]`);
          await expect(mark).toHaveText(name);
          const bounds = await mark.evaluate(node => ({
            x: Number(node.getAttribute("x")), width: Number(node.getAttribute("width")),
            chartWidth: node.ownerSVGElement.viewBox.baseVal.width,
            alignment: node.firstElementChild.style.textAlign,
          }));
          assert.ok(bounds.x >= 0 && bounds.width > 0 && bounds.width < 120 &&
            bounds.x + bounds.width <= bounds.chartWidth, JSON.stringify(bounds));
          assert.equal(bounds.alignment, alignment);
          dimensions.push(bounds);
        }
        if (mode === "--chart-label-auto-height") {
          const mark = scope.locator('foreignObject[data-label-series="0"][data-label-category="2"]');
          const background = scope.locator('[data-label-box-series="0"][data-label-box-category="2"]');
          await expect(background).toBeAttached();
          const bounds = await mark.evaluate(node => ({
            height: Number(node.getAttribute("height")), contentHeight: node.firstElementChild.offsetHeight,
          }));
          assert.equal(bounds.height, bounds.contentHeight);
          assert.ok(bounds.height > 25 && bounds.height < 100, JSON.stringify(bounds));
          assert.equal(Number(await background.getAttribute("height")), bounds.height);
          dimensions.push(bounds);
        }
        return dimensions;
      };
      const canvas = await read(editor.locator("#canvas"));
      await editor.locator("#startSlideshow").click();
      const slideshow = await read(editor.getByRole("dialog", {name:"幻灯片放映"}));
      assert.deepEqual(slideshow, canvas);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ canvas, slideshow, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-title-rich-wrap") {
      const rows = scope => scope.locator("[data-chart-title] > tspan");
      const expected = ["Lead", "international", "growth"];
      await expect(rows(editor.locator("#canvas"))).toHaveText(expected);
      await editor.locator("#startSlideshow").click();
      const show = editor.getByRole("dialog", {name:"幻灯片放映"});
      await expect(rows(show)).toHaveText(expected);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ rows: expected, canvas: true, slideshow: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--show-object-zoom-variants") {
      const pages = editor.locator("#pages .thumb");
      const start = editor.locator("#startSlideshow");
      const frame = editor.locator("#slideshowFrame");
      const object = frame.locator("[data-show-object]").first();
      const cases = [
        [1, 0.5], [2, 2.5], [3, 5 / 6], [4, 0.5, 85, 20], [5, 7 / 6], [6, 4.5, 85, 355],
        [7, 2.5], [8, 0.5], [9, 7 / 6], [10, 4.5, 0, 355], [11, 5 / 6], [12, 0.5, 85, 20],
      ];
      const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.015,
        `${message}: ${actual} != ${expected}`);
      for (const [number, scale, x = 0, y = 0] of cases) {
        await pages.nth(number - 1).click();
        await start.click();
        if (number <= 6) await expect(object).toBeHidden();
        else await expect(object).toBeVisible();
        await main.keyboard.press("Space");
        await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(1);
        const pose = await object.evaluate(node => {
          const [animation] = node.getAnimations();
          animation.pause();
          animation.currentTime = animation.effect.getTiming().duration / 2;
          const style = getComputedStyle(node);
          const [x = 0, y = 0] = style.translate === "none" ? [] : style.translate.split(" ").map(parseFloat);
          const sheet = node.closest(".sheet");
          return { scale: Number(style.scale), x: x / sheet.clientWidth, y: y / sheet.clientHeight };
        });
        near(pose.scale, scale, `第 ${number} 页缩放`);
        near(pose.x, x / 960, `第 ${number} 页横向位移`);
        near(pose.y, y / 540, `第 ${number} 页纵向位移`);
        await main.keyboard.press("Escape");
        await expect(frame).toBeHidden();
      }
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const set = (number, property) => {
          const path = `/slide[${number}]`;
          const slide = cli("get", path);
          const effect = slide.show_animations[0].effects[0];
          cli("set", path + "/animations", "--expect-version", String(slide.animation_version),
            "--order-version", String(cli("get").orderVersion), "--prop", "timingId=" + effect.timingId,
            "--prop", property);
          return cli("get", path).show_animations[0].effects[0];
        };
        await pages.nth(3).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.getByRole("button", { name: "动画", exact: true }).click();
        const dialog = editor.getByRole("dialog", { name: "本页对象动画" });
        await pickEffect();
        const direction = dialog.locator("#animationEffectDirection");
        await expect(direction).toHaveValue("zoomCenter");
        const [changed] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "setAnimationDirection"),
          direction.selectOption("zoomBottom"),
        ]);
        assert.ok(changed.ok(), await changed.text());
        await expect(direction).toHaveValue("zoomBottom");
        await expect(dialog.locator("#setAnimationDirection")).toBeDisabled();
        await editor.locator("#closeInspector").click();
        for (const [number, duration] of [[4, 1100], [10, 900]]) {
          assert.equal(set(number, "durationMs=" + duration).durationMs, duration);
        }
        assert.deepEqual(set(6, "direction=zoomOutSlightly").zoom, { scale: 4 / 3, anchor: null });
        assert.deepEqual(set(10, "direction=zoomCenter").zoom, { scale: 0, anchor: "center" });
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        const saved = unzipSync(fs.readFileSync(sample));
        const bottom = strFromU8(saved["ppt/slides/slide4.xml"]);
        const slight = strFromU8(saved["ppt/slides/slide6.xml"]);
        const center = strFromU8(saved["ppt/slides/slide10.xml"]);
        assert.match(bottom, /presetSubtype="36"/);
        assert.match(slight, /presetSubtype="288"/);
        assert.doesNotMatch(slight, /<p:attrName>ppt_[xy]/);
        assert.match(center, /presetSubtype="544"/);
        assert.equal((bottom.match(/dur="1100"/g) ?? []).length, 4);
        assert.equal((center.match(/dur="900"/g) ?? []).length, 4);
        assert.match(center, /delay="899"/);
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ zoomVariants: cases.length, midpointScaleAndTranslation: true,
        retimedCenterAndBottom: true, directionChangesFromUiAndCli: true, sourceUnchangedUntilSave: true }));
      return;
    }
    if (mode === "--show-band-effects") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const effects = number => cli("get", `/slide[${number}]`).show_animations.flatMap(step => step.effects);
        const families = ["dissolve", "randomBars", "randomBars", "strips", "strips", "strips", "strips",
          "plus", "wedge", "wheel"];
        for (const [offset, suffix] of [[0, "In"], [families.length, "Out"]]) {
          const imported = families.map((_, index) => effects(offset + index + 1)[0]);
          assert.deepEqual(imported.map(effect => effect.kind), families.map(kind => kind + suffix));
          assert.deepEqual(imported.slice(1, 3).map(effect => effect.revealVertical), [false, true]);
          assert.deepEqual(imported.slice(3, 7).map(effect => effect.stripEdge.join(",")).sort(),
            ["-1,-1", "-1,1", "1,-1", "1,1"]);
          assert.equal(imported.at(-1).wheelSpokes, 1);
        }
        const pages = editor.locator("#pages .thumb");
        const view = editor.locator("#slideshowFrame");
        for (const number of [1, 3, 8, 9, 10, 14]) {
          const entering = number <= families.length;
          await pages.nth(number - 1).click();
          await editor.locator("#startSlideshow").click();
          const object = view.locator("[data-show-object]").first();
          await expect(object).toHaveCSS("visibility", entering ? "hidden" : "visible");
          await main.keyboard.press("Space");
          await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(1);
          await expect(object).toHaveCSS("visibility", entering ? "visible" : "hidden");
          await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(0);
          await main.keyboard.press("Escape");
          await expect(view).toBeHidden();
        }
        await pages.nth(1).click();
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.getByRole("button", { name: "动画", exact: true }).click();
        const dialog = editor.getByRole("dialog", { name: "本页对象动画" });
        await pickEffect();
        const picker = dialog.locator("#animationEffectDirection");
        await expect(picker).toHaveValue("horizontal");
        await picker.selectOption("vertical");
        await expect.poll(() => effects(2)[0].revealVertical).toBe(true);
        await editor.locator("#closeInspector").click();
        cli("add", "/slide[2]/animations", "--expect-version", String(cli("get", "/slide[2]").animation_version),
          "--order-version", String(cli("get").orderVersion), "--prop", "target=" + effects(2)[0].target,
          "--prop", "effect=stripsOut");
        assert.equal(effects(2).at(-1).kind, "stripsOut");
        const wheel = effects(10)[0];
        cli("set", "/slide[10]/animations", "--expect-version", String(cli("get", "/slide[10]").animation_version),
          "--order-version", String(cli("get").orderVersion), "--prop", "timingId=" + wheel.timingId,
          "--prop", "direction=wheel4");
        assert.equal(effects(10)[0].wheelSpokes, 4);
        assert.equal(digest(), initial);
        const [saved] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
          editor.locator("#save").click(),
        ]);
        assert.ok(saved.ok(), await saved.text());
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ importedVariants: 20, playbackSmoke: 6, reopened: true }));
      return;
    }
    if (mode === "--show-checker") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const slides = editor.locator("#pages .thumb");
        const frame = editor.locator("#slideshowFrame");
        for (const [index, [kind, vertical]] of [
          ["checkerIn", false], ["checkerIn", true], ["checkerOut", false], ["checkerOut", true],
        ].entries()) {
          const effect = cli("get", `/slide[${index + 1}]`).show_animations[0].effects[0];
          assert.equal(effect.kind, kind);
          assert.equal(effect.revealVertical, vertical);
          const entering = kind === "checkerIn";
          await slides.nth(index).click();
          await editor.locator("#startSlideshow").click();
          const object = frame.locator("[data-show-object]").first();
          await expect(object).toHaveCSS("visibility", entering ? "hidden" : "visible");
          await main.keyboard.press("Space");
          await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(1);
          const coverage = await object.evaluate((node, { time, vertical }) => {
            const [animation] = node.getAnimations();
            animation.pause();
            animation.currentTime = time;
            const matches = getComputedStyle(node).clipPath.matchAll(/(-?[\d.]+)% (-?[\d.]+)%/g);
            const points = Array.from(matches, ([, x, y]) => [Number(x), Number(y)]);
            function contains(a, b) {
              const [x, y] = (vertical ? [b, a] : [a, b]).map(v => v * 100 / 12);
              let inside = false;
              for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
                const [ax, ay] = points[i], [bx, by] = points[j];
                if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
              }
              return inside;
            }
            return Array.from({ length: 12 }, (_, row) =>
              Array.from({ length: 12 }, (_, column) =>
                [contains(column + 0.25, row + 0.5), contains(column + 0.75, row + 0.5)]));
          }, { time: effect.durationMs * (entering ? 0.25 : 0.75), vertical });
          for (const [row, cells] of coverage.entries()) {
            for (const [column, values] of cells.entries()) {
              assert.deepEqual(values, [(row + column) % 2 === 0, false]);
            }
          }
          await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(0);
          await expect(object).toHaveCSS("visibility", entering ? "visible" : "hidden");
          await main.keyboard.press("Escape");
          await expect(frame).toBeHidden();
        }
        await slides.first().click();
        await main.emulateMedia({ reducedMotion: "reduce" });
        await editor.locator("#startSlideshow").click();
        await main.keyboard.press("Space");
        const reduced = frame.locator("[data-show-object]").first();
        await expect(reduced).toHaveCSS("visibility", "visible");
        assert.equal(await reduced.evaluate(node => node.getAnimations().length), 0);
        await main.keyboard.press("Escape");
        await main.emulateMedia({ reducedMotion: "no-preference" });
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.getByRole("button", { name: "动画", exact: true }).click();
        const dialog = editor.getByRole("dialog", { name: "本页对象动画" });
        await pickEffect();
        const direction = dialog.locator("#animationEffectDirection");
        await expect(direction).toHaveValue("horizontal");
        await direction.selectOption("vertical");
        const effects = () => cli("get", "/slide[1]").show_animations.flatMap(step => step.effects);
        await expect.poll(() => effects()[0].revealVertical).toBe(true);
        await applySeconds(0.9);
        await expect.poll(() => effects()[0].durationMs).toBe(900);
        if (await dialog.isVisible()) await editor.locator("#closeInspector").click();
        cli("add", "/slide[1]/animations", "--expect-version", String(cli("get", "/slide[1]").animation_version),
          "--order-version", String(cli("get").orderVersion), "--prop", "target=" + effects()[0].target,
          "--prop", "effect=checkerOut");
        assert.equal(effects().at(-1).kind, "checkerOut");
        assert.equal(digest(), initial);
        const [saved] = await Promise.all([
          main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
          editor.locator("#save").click(),
        ]);
        assert.ok(saved.ok(), await saved.text());
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "动画", exact: true }).click();
      const dialog = editor.getByRole("dialog", { name: "本页对象动画" });
      await expect(dialog.locator("#animationPick option")).toHaveCount(2);
      await pickEffect();
      await expect(dialog.locator("#animationEffectDirection")).toHaveValue("vertical");
      await expect(dialog.locator("#animationDuration")).toHaveValue("0.9");
      assert.deepEqual(runtimeErrors, []);
      const native = JSON.parse(execFileSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", `
        $ErrorActionPreference = 'Stop'
        $app = New-Object -ComObject PowerPoint.Application
        $deck = $app.Presentations.Open($env:AAW_CHECKER_SAVED_PPTX, -1, 0, 0)
        try {
          $effects = foreach ($page in 1..4) {
            $sequence = $deck.Slides.Item($page).TimeLine.MainSequence
            for ($i=1; $i -le $sequence.Count; $i++) {
              $effect = $sequence.Item($i)
              [ordered]@{ page=$page; kind=$effect.EffectType; exit=$effect.Exit;
                direction=$effect.EffectParameters.Direction; ms=[int]($effect.Timing.Duration * 1000) }
            }
          }
          $effects | ConvertTo-Json -AsArray -Compress
        } finally { $deck.Close() }
      `], { encoding: "utf8", windowsHide: true, env: { ...process.env, AAW_CHECKER_SAVED_PPTX: sample } }));
      assert.deepEqual(native.map(({page, kind, exit, direction, ms}) => [page, kind, exit, direction, ms]), [
        [1, 5, 0, 17, 900], [1, 5, -1, 16, 500], [2, 5, 0, 17, 1500],
        [3, 5, -1, 16, 1500], [4, 5, -1, 17, 1500],
      ]);
      const before = unzipSync(fs.readFileSync(fixture));
      const after = unzipSync(fs.readFileSync(sample));
      for (const page of [2, 3, 4]) {
        const part = `ppt/slides/slide${page}.xml`;
        assert.deepEqual(after[part], before[part]);
      }
      console.log(JSON.stringify({ checker: true, grid: "12×12", reducedMotion: true, reopened: true, powerPointEffects: native.length }));
      return;
    }
    if (mode === "--show-spin") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const slide = () => cli("get", "/slide[1]");
        const effects = () => slide().show_animations.flatMap(step => step.effects);
        assert.deepEqual(effects().map(({ kind, spin }) => [kind, spin]), [
          ["spin", { degrees: -90, hold: true, autoReverse: false }],
          ["spin", { degrees: 180, hold: true, autoReverse: true }],
        ]);
        const object = editor.getByRole("dialog", { name: "幻灯片放映" }).locator("[data-show-object]").first();
        const rotation = () => object.evaluate(node => node.style.rotate);
        await editor.locator("#startSlideshow").click();
        await expect(object).toBeVisible();
        const at = async (ms, degrees) => {
          await main.keyboard.press("Space");
          await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(1);
          const frame = await object.evaluate((node, ms) => {
            const [animation] = node.getAnimations();
            animation.pause();
            animation.currentTime = ms;
            const style = getComputedStyle(node);
            return { degrees: parseFloat(style.rotate), rotation: style.transform };
          }, ms);
          assert.ok(Math.abs(frame.degrees - degrees) < 0.01, JSON.stringify(frame));
          assert.match(frame.rotation, /^matrix\(0\.866/);
          await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(0);
        };
        await at(500, -45);
        assert.equal(await rotation(), "-90deg");
        await at(1000, 90);
        assert.equal(await rotation(), "-90deg");
        await main.keyboard.press("Escape");
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.getByRole("button", { name: "动画", exact: true }).click();
        const animations = editor.getByRole("dialog", { name: "本页对象动画" });
        await pickEffect();
        await expect(animations.locator("#animationSpinDegrees")).toHaveValue("-90");
        await animations.locator("#animationSpinDegrees").fill("45.25");
        await animations.locator("#animationSpinDegrees").press("Tab");
        await expect.poll(() => effects()[0].spin.degrees).toBe(45.25);
        await pickEffect(1);
        await applySeconds(0.75);
        await expect.poll(() => effects()[1].durationMs).toBe(750);
        const edit = (operation, ...props) => cli(operation, "/slide[1]/animations",
          "--expect-version", String(slide().animation_version), "--order-version", String(cli("get").orderVersion),
          ...props.flatMap(value => ["--prop", value]));
        edit("add", "target=" + effects()[0].target, "effect=spin");
        assert.equal(effects().at(-1).spin.degrees, 360);
        edit("set", "timingId=" + effects().at(-1).timingId, "spinDegrees=-540", "spinAutoReverse=true");
        assert.deepEqual(effects().at(-1).spin, { degrees: -540, hold: true, autoReverse: true });
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "动画", exact: true }).click();
      await expect(editor.locator("#animationPick option")).toHaveCount(3);
      await pickEffect();
        await expect(editor.locator("#animationSpinDegrees")).toHaveValue("45.25");
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ spin: true, counterclockwiseHalfAngle: -45, autoReversePeak: 90, reopened: true }));
      return;
    }
    if (mode === "--show-grow-shrink") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const slide = () => cli("get", "/slide[1]");
        const effects = () => slide().show_animations.flatMap(step => step.effects);
        assert.deepEqual(effects().map(({ kind, scaleEmphasis }) => [kind, scaleEmphasis]), [
          ["growShrink", { factor: [1.5, 1.5], hold: true, autoReverse: false }],
          ["growShrink", { factor: [1.5, 1.5], hold: true, autoReverse: true }],
        ]);
        const object = editor.getByRole("dialog", { name: "幻灯片放映" }).locator("[data-show-object]").first();
        const scale = () => object.evaluate(node => node.style.scale);
        await editor.locator("#startSlideshow").click();
        await expect(object).toBeVisible();
        await main.keyboard.press("Space");
        await expect.poll(scale).toBe("1.5");
        await main.keyboard.press("Space");
        await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(1);
        const midpoint = await object.evaluate(node => {
          const [animation] = node.getAnimations();
          animation.pause();
          animation.currentTime = 1000;
          return { scale: Number(getComputedStyle(node).scale), transform: getComputedStyle(node).transform };
        });
        assert.ok(Math.abs(midpoint.scale - 2.25) < 0.01, JSON.stringify(midpoint));
        assert.match(midpoint.transform, /^matrix\(0\.866/);
        await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(0);
        assert.equal(await scale(), "1.5");
        await main.keyboard.press("Escape");
        await main.emulateMedia({ reducedMotion: "reduce" });
        await editor.locator("#startSlideshow").click();
        assert.equal(await scale(), "");
        await main.keyboard.press("Space");
        await expect.poll(scale).toBe("1.5");
        assert.equal(await object.evaluate(node => node.getAnimations().length), 0);
        await main.keyboard.press("Escape");
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.getByRole("button", { name: "动画", exact: true }).click();
        const animations = editor.getByRole("dialog", { name: "本页对象动画" });
        await expect(animations.locator("#animationPick")).toContainText("放大／缩小");
        await pickEffect();
        await expect(animations.locator("#animationScaleWidth")).toHaveValue("150");
        await animations.locator("#animationScaleWidth").fill("125");
        await animations.locator("#animationScaleHeight").fill("75.5");
        await animations.locator("#animationScaleReverse").check();
        await expect(animations.locator("#setAnimationScaleEmphasis")).toBeHidden();
        const edited = { factor: [1.25, 0.755], hold: true, autoReverse: true };
        await expect.poll(() => effects()[0].scaleEmphasis).toEqual(edited);
        await expect(animations.locator("#animationScaleHeight")).toHaveValue("75.5");
        await editor.locator("#closeInspector").click();
        await editor.locator("#undo").click();
        await expect.poll(() => effects()[0].scaleEmphasis.factor).toEqual([1.5, 1.5]);
        await editor.locator("#redo").click();
        await expect.poll(() => effects()[0].scaleEmphasis).toEqual(edited);
        await main.emulateMedia({ reducedMotion: "no-preference" });
        await editor.locator("#startSlideshow").click();
        await expect(object).toBeVisible();
        const before = await object.evaluate(node => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        });
        await main.keyboard.press("Space");
        await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(1);
        const peak = await object.evaluate(node => {
          const [animation] = node.getAnimations();
          animation.pause();
          animation.currentTime = 1000;
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        });
        assert.ok(Math.abs(peak.width / before.width - 1.25) < 0.01, JSON.stringify({ before, peak }));
        assert.ok(Math.abs(peak.height / before.height - 0.755) < 0.01, JSON.stringify({ before, peak }));
        assert.ok(Math.abs(peak.x + peak.width / 2 - before.x - before.width / 2) < 1,
          JSON.stringify({ before, peak }));
        assert.ok(Math.abs(peak.y + peak.height / 2 - before.y - before.height / 2) < 1,
          JSON.stringify({ before, peak }));
        await main.keyboard.press("Escape");
        await editor.getByRole("button", { name: "动画", exact: true }).click();
        await pickEffect(1);
        await applySeconds(0.75);
        await expect.poll(() => effects()[1].durationMs).toBe(750);
        cli("add", "/slide[1]/animations", "--expect-version", String(slide().animation_version),
          "--order-version", String(cli("get").orderVersion), "--prop", "target=" + effects()[0].target,
          "--prop", "effect=growShrink");
        cli("set", "/slide[1]/animations", "--expect-version", String(slide().animation_version),
          "--order-version", String(cli("get").orderVersion), "--prop", "timingId=" + effects().at(-1).timingId,
          "--prop", "widthPercent=175", "--prop", "autoReverse=false");
        assert.deepEqual(effects().at(-1).scaleEmphasis, { factor: [1.75, 1.5], hold: true, autoReverse: false });
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        const xml = strFromU8(unzipSync(fs.readFileSync(sample))["ppt/slides/slide1.xml"]);
        assert.match(xml, /<p:by x="125000" y="75500"\s*\/>/);
        assert.match(xml, /<p:by x="175000" y="150000"\s*\/>/);
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "动画", exact: true }).click();
      await expect(editor.locator("#animationPick option")).toHaveCount(3);
      await pickEffect();
        await expect(editor.locator("#animationScaleWidth")).toHaveValue("125");
      await expect(editor.locator("#animationScaleHeight")).toHaveValue("75.5");
      await expect(editor.locator("#animationScaleReverse")).toBeChecked();
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ growShrink: true, hold: 1.5, reversePeak: 2.25,
        rotatedBounds: [1.25, 0.755], reducedMotion: true, reopened: true }));
      return;
    }
    if (mode === "--show-object-zoom") {
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const target = "/slide[1]/animations";
        const effects = () => cli("get", "/slide[1]").show_animations.flatMap(step => step.effects);
        assert.deepEqual(effects().map(({ kind, durationMs }) => [kind, durationMs]),
          [["zoomIn", 1000], ["zoomOut", 600]]);
        await editor.getByRole("button", { name: "设计", exact: true }).click();
        await editor.getByRole("button", { name: "动画", exact: true }).click();
        const animations = editor.getByRole("dialog", { name: "本页对象动画" });
        await expect(animations.locator("#animationPick")).toContainText("缩放退出");
        await editor.locator("#closeInspector").click();
        const show = editor.getByRole("dialog", { name: "幻灯片放映" });
        const object = show.locator("[data-show-object]").first();
        await editor.locator("#startSlideshow").click();
        await expect(object).toBeHidden();
        const halfway = async (duration, expected) => {
          await main.keyboard.press("Space");
          await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(1);
          const value = await object.evaluate((node, duration) => {
            const [animation] = node.getAnimations();
            animation.pause();
            animation.currentTime = duration / 2;
            return { scale: Number(getComputedStyle(node).scale), rotation: getComputedStyle(node).transform };
          }, duration);
          assert.ok(Math.abs(value.scale - expected) < 0.01, JSON.stringify(value));
          assert.match(value.rotation, /^matrix\(0\.866/);
        };
        await halfway(1000, 0.5);
        await expect.poll(() => object.evaluate(node => node.getAnimations().length)).toBe(0);
        await halfway(600, 2.5);
        await expect(object).toBeHidden();
        await main.keyboard.press("Escape");
        await main.emulateMedia({ reducedMotion: "reduce" });
        await editor.locator("#startSlideshow").click();
        await main.keyboard.press("Space");
        await expect(object).toBeVisible();
        assert.equal(await object.evaluate(node => node.getAnimations().length), 0);
        await main.keyboard.press("Escape");
        const version = () => String(cli("get", "/slide[1]").animation_version);
        const order = () => String(cli("get").orderVersion);
        const exit = effects()[1];
        await editor.getByRole("button", { name: "动画", exact: true }).click();
        await pickEffect(1);
        await applySeconds(0.85);
        await expect.poll(() => effects()[1].durationMs).toBe(850);
        await editor.locator("#closeInspector").click();
        await expect(animations).toBeHidden();
        cli("add", target, "--expect-version", version(), "--order-version", order(),
          "--prop", "target=" + exit.target, "--prop", "effect=zoomIn");
        assert.deepEqual(effects().map(({ kind, durationMs }) => [kind, durationMs]),
          [["zoomIn", 1000], ["zoomOut", 850], ["zoomIn", 500]]);
        cli("set", target, "--expect-version", version(), "--order-version", order(),
          "--prop", "timingId=" + effects().at(-1).timingId, "--prop", "direction=zoomCenter");
        assert.deepEqual(effects().at(-1).zoom, { scale: 0, anchor: "center" });
        assert.equal(digest(), initial);
        await editor.locator("#save").click();
        await expect(editor.locator("#info")).toHaveText("已保存");
        const xml = strFromU8(unzipSync(fs.readFileSync(sample))["ppt/slides/slide1.xml"]);
        assert.equal((xml.match(/dur="850"/g) ?? []).length, 2);
        assert.match(xml, /delay="849"/);
        const appended = effects().at(-1);
        const group = new RegExp(`<p:cTn id="${appended.timingId}"[^>]*grpId="([0-9]+)"`).exec(xml)?.[1];
        assert.ok(group);
        assert.match(xml, new RegExp(`<p:bldP[^>]*spid="${appended.target}" grpId="${group}"`));
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      await reopenFromTree();
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "动画", exact: true }).click();
      await expect(editor.locator("#animationPick option")).toHaveCount(3);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ objectZoomIn: true, objectZoomOut: true, midpointScales: [0.5, 2.5], reducedMotion: true,
        durationAndExitKeyframePreserved: true, appendedAndDirectedByCli: true, reopened: true }));
      return;
    }
    if (mode === "--show-playback-return") {
      const start = editor.locator("#startSlideshow");
      const dialog = editor.getByRole("dialog", { name: "幻灯片放映" });
      const stage = dialog.locator("#slideshowStage");
      const shown = dialog.locator("#slideshowFrame > .sheet").last();
      const active = editor.locator('#pages .thumb[aria-current="true"]');
      const thumbnails = editor.locator("#pages .thumb");
      await expect(thumbnails.nth(1)).toHaveAttribute("data-hidden-in-show", "");
      await thumbnails.nth(1).click();
      await start.click();
      await expect(shown).toContainText("没有转场的第二页");
      await expect(stage).toBeFocused();
      await main.keyboard.press("Space");
      await expect(shown).toContainText("黑场淡入");
      await main.keyboard.press("Escape");
      await expect(active).toHaveAttribute("data-page", "2");
      await expect(editor.locator("#canvas")).toContainText("黑场淡入");
      await expect(start).toBeFocused();
      await start.click();
      await expect(shown).toContainText("黑场淡入");
      await main.keyboard.press("Enter");
      await expect(shown).toContainText("往右推进");
      const exit = dialog.getByRole("button", { name: "退出放映" });
      await exit.focus();
      await main.keyboard.press("Enter");
      await expect(active).toHaveAttribute("data-page", "3");
      await expect(editor.locator("#canvas")).toContainText("往右推进");
      await expect(start).toBeFocused();
      await start.click();
      await main.keyboard.press("End");
      await expect(shown).toContainText("直接切换");
      await main.keyboard.press("Home");
      await expect(shown).toContainText("带转场的第一页");
      await main.keyboard.press("Escape");
      await expect(active).toHaveAttribute("data-page", "0");
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ startedOnHiddenSlide: true, spaceAndEnterAdvance: true, returnedOnEscape: 3, returnedOnExitButton: 4,
        focusRestored: true, homeAndEnd: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--stacked-text-directions") {
      const reference = JSON.parse(fs.readFileSync(path.join(path.dirname(fixture), "stacked-characters.json"), "utf8"));
      await editor.locator("#zoomOptions").click();
      await editor.locator('[data-zoom-preset="100"]').click();
      const canvas = await compareStackedText(editor.locator("#canvas"), reference, 2);
      await editor.locator("#startSlideshow").click();
      const slideshow = await compareStackedText(editor.locator("#slideshowFrame"), reference, 2);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ canvas, slideshow, sourceUnchanged: true }));
      return;
    }
    if (mode === "--template-orientation-roundtrip") {
      const title = scope => scope.locator(".shape-text").filter({ hasText: "沿用母版 ABC" });
      const writingMode = scope => title(scope).evaluate(node => getComputedStyle(node).writingMode);
      const stackedColumns = scope => title(scope).evaluate(node => {
        const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        const columns = new Set();
        const range = document.createRange();
        for (let part; (part = text.nextNode());) {
          for (let index = 0; index < part.length; index++) {
            if (/\s/.test(part.data[index])) continue;
            range.setStart(part, index);
            range.setEnd(part, index + 1);
            columns.add(range.getBoundingClientRect().left);
          }
        }
        return columns.size;
      });
      const canvas = editor.locator("#canvas");
      const thumb = editor.locator("#pages .thumb").first();
      const check = async mode => {
        await expect.poll(() => writingMode(canvas)).toBe(mode);
        await expect.poll(() => writingMode(thumb)).toBe(mode);
      };
      await check("vertical-lr");
      await expect.poll(() => stackedColumns(canvas)).toBe(7);
      await expect.poll(() => stackedColumns(thumb)).toBe(7);
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      const openTemplate = editor.getByRole("button", { name: "母版与版式" });
      const dialog = editor.getByRole("dialog", { name: "母版与版式" });
      const orientation = dialog.getByRole("combobox", { name: "模板文字方向", exact: true });
      const changeOrientation = async (before, after) => {
        await openTemplate.click();
        if (!(await orientation.isVisible())) await dialog.getByText("对象编辑", { exact: true }).click();
        await expect(orientation).toHaveValue(before);
        await orientation.selectOption(after);
        await dialog.getByRole("button", { name: "应用", exact: true }).click();
        await expect(dialog).toBeHidden();
      };
      await changeOrientation("inherit", "eaVert");
      await check("vertical-rl");
      await changeOrientation("eaVert", "inherit");
      await check("vertical-lr");
      await editor.locator("#startSlideshow").click();
      const slideshow = editor.locator("#slideshowFrame");
      await expect.poll(() => writingMode(slideshow)).toBe("vertical-lr");
      await expect.poll(() => stackedColumns(slideshow)).toBe(7);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ inheritedWritingMode: "vertical-lr", override: "vertical-rl", stackedColumns: 7,
        canvas: true, thumbnail: true, slideshow: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-pattern-imported-angle") {
      const chart = editor.locator("#canvas .chart-object").first();
      const colors = [[17, 34, 51], [170, 187, 204]];
      const mark = (scope, category) => scope.locator(`rect[data-series="1"][data-category="${category}"]`);
      const paintSamples = async (scope) => {
        const samples = [];
        for (const category of [0, 2]) {
          const sample = await sampleRenderedChartPattern(main, mark(scope, category), colors);
          assert.ok(sample.originalColorFractions.every(fraction => fraction >= 0.2), JSON.stringify(sample));
          samples.push(sample.originalColorFractions);
        }
        return samples;
      };
      const angle = scope => mark(scope, 0).evaluate(node => {
        const { a, b } = node.getScreenCTM();
        return Math.round(Math.atan2(b, a) * 180 / Math.PI);
      });
      await expect.poll(() => angle(chart)).toBe(30);
      await expect.poll(() => angle(editor.locator("#pages .thumb").first())).toBe(30);
      const canvasColors = await paintSamples(chart);
      const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      let slideshowColors;
      try {
        const cli = (...args) => JSON.parse(execFileSync(handle.executable,
          [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
        const id = await chart.getAttribute("data-object-id");
        const prior = cli("get", "--object", id);
        cli("set", "--object", id, "--expect-version", String(prior.rotation_version), "--prop", "rotation=90");
        await expect.poll(() => angle(chart)).toBe(90);
        await editor.locator("#undo").click();
        await expect.poll(() => angle(chart)).toBe(30);
        await editor.locator("#startSlideshow").click();
        const frame = editor.locator("#slideshowFrame");
        await expect.poll(() => angle(frame)).toBe(30);
        slideshowColors = await paintSamples(frame);
        await frame.press("Escape");
        assert.equal(digest(), initial);
      } finally {
        await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ importedAngle: 30, canvasColors, thumbnail: true, undo: true,
        slideshowColors, sourceUnchanged: true }));
      return;
    }
    if (mode === "--chart-pattern" || chartHiDpi || mode === "--chart-pattern-quarter-turn") {
      const colors = [[17, 34, 51], [170, 187, 204]];
      const chart = editor.locator("#canvas .chart-object").first();
      const deviceScaleFactor = await chart.evaluate(node => node.ownerDocument.defaultView.devicePixelRatio);
      if (chartHiDpi) assert.equal(deviceScaleFactor, 1.5);
      const read = async (scope) => {
        const samples = [];
        for (const category of [0, 2]) {
          const mark = scope.locator(`rect[data-series="1"][data-category="${category}"]`);
          await mark.waitFor();
          samples.push(await sampleRenderedChartPattern(main, mark, colors));
        }
        assert.ok(samples.every(({originalColorFractions}) =>
          originalColorFractions.every(fraction => fraction >= 0.2)), JSON.stringify(samples));
        return samples.map(({originalColorFractions}) => originalColorFractions);
      };
      const canvas = await read(chart);
      const rotated = mode === "--chart-pattern-quarter-turn";
      if (rotated) {
        const handle = await main.evaluate(path => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
        try {
          const cli = (...args) => JSON.parse(execFileSync(handle.executable,
            [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
          const id = await chart.getAttribute("data-object-id");
          const prior = cli("get", "--object", id);
          cli("set", "--object", id, "--expect-version", String(prior.rotation_version), "--prop", "rotation=90");
          await expect.poll(() => chart.locator('rect[data-series="1"][data-category="0"]').evaluate(node => {
            const matrix = node.getScreenCTM();
            return Math.abs(matrix.a) < 1e-6 && Math.abs(matrix.b) > 0;
          })).toBe(true);
        } finally {
          await main.evaluate(lease => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
        }
      }
      const rotatedCanvas = rotated ? await read(chart) : undefined;
      await editor.locator("#startSlideshow").click();
      const slideshow = await read(editor.getByRole("dialog", { name: "幻灯片放映" }));
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ canvas, rotatedCanvas, slideshow, deviceScaleFactor, sourceUnchanged: true }));
      return;
    }
    if (mode === "--template-connector-route" || mode === "--template-connector-switch-type") {
      const switching = mode === "--template-connector-switch-type";
      const layer = editor.locator('#canvas [data-template="ppt/slideLayouts/slideLayout1.xml"]');
      const path = layer.locator(".connector-path").first().locator("path").first();
      const before = await path.getAttribute("d");
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "母版与版式" }).click();
      const dialog = editor.getByRole("dialog", { name: "母版与版式" });
      await dialog.locator("#templateTarget").selectOption("ppt/slideLayouts/slideLayout1.xml");
      const frames = dialog.locator("#templateFrames");
      if (!await frames.evaluate(node => node.open)) await frames.locator("summary").click();
      const objects = dialog.getByLabel("对象", { exact: true });
      const connector = await objects.locator("option").filter({hasText:"折线"}).getAttribute("value");
      await objects.selectOption(connector);
      await dialog.getByText("填充与描边（即时应用）", { exact: true }).click();
      const guide = dialog.getByRole("group", { name: "连线调整" }).getByRole("spinbutton").nth(1);
      const types = dialog.getByLabel("更改连线类型");
      if (switching) {
        await expect(types).toHaveValue("curve5");
      } else {
        await expect(guide).toHaveValue("26.5");
        await guide.fill("40");
      }
      const property = switching ? "preset" : "route";
      const [changed] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.appearance?.object_paint?.[property]),
        switching ? types.selectOption("line") : guide.blur(),
      ]);
      assert.ok(changed.ok(), await changed.text());
      await dialog.locator("#cancelTemplate").click();
      if (switching) await expect(layer.locator(".connector-path")).toHaveCount(1);
      await expect.poll(() => path.getAttribute("d")).not.toEqual(before);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ templateConnectorChanged: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--template-object-preset" || mode === "--template-object-adjustments") {
      const adjust = mode === "--template-object-adjustments";
      const graphic = editor.locator('#canvas [data-template="ppt/slideLayouts/slideLayout1.xml"] .shape-geometry');
      const before = await graphic.evaluate(node => node.toDataURL());
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "母版与版式" }).click();
      const dialog = editor.getByRole("dialog", { name: "母版与版式" });
      await dialog.locator("#templateTarget").selectOption("ppt/slideLayouts/slideLayout1.xml");
      const frames = dialog.locator("#templateFrames");
      if (!await frames.evaluate(node => node.open)) await frames.locator("summary").click();
      const objects = dialog.getByLabel("对象", { exact: true });
      const object = await objects.evaluate(select => [...select.options].find(option => option.value.startsWith("shape:")).value);
      await objects.selectOption(object);
      await dialog.getByText("填充与描边（即时应用）", { exact: true }).click();
      const preset = dialog.getByLabel("更改形状");
      await expect(preset).toHaveValue(adjust ? "roundRect" : "ellipse");
      const input = adjust ? dialog.getByRole("group", { name: "形状调整" }).getByRole("spinbutton") : null;
      if (input) {
        await expect(input).toHaveValue("32.5");
        await input.fill("12.5");
      }
      const property = adjust ? "route" : "preset";
      const [changed] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.appearance?.object_paint?.[property]),
        input ? input.blur() : preset.selectOption("rtTriangle"),
      ]);
      assert.ok(changed.ok(), await changed.text());
      await dialog.locator("#cancelTemplate").click();
      await expect.poll(() => graphic.evaluate(node => node.toDataURL())).not.toEqual(before);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ templatePropertyChanged: property, sourceUnchanged: true }));
      return;
    }
    if (mode === "--template-object-flips") {
      const graphic = editor.locator('#canvas [data-template="ppt/slideLayouts/slideLayout1.xml"] .shape-geometry');
      const before = await graphic.evaluate(canvas => canvas.toDataURL());
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      await editor.getByRole("button", { name: "母版与版式" }).click();
      const dialog = editor.getByRole("dialog", { name: "母版与版式" });
      await dialog.locator("#templateTarget").selectOption("ppt/slideLayouts/slideLayout1.xml");
      const frames = dialog.locator("#templateFrames");
      if (!await frames.evaluate(node => node.open)) await frames.locator("summary").click();
      const picker = dialog.getByLabel("对象", { exact: true });
      const object = await picker.evaluate(select =>
        [...select.options].find(option => option.value.startsWith("shape:")).value);
      await picker.selectOption(object);
      const horizontal = dialog.getByLabel("水平翻转", { exact: true });
      await expect(horizontal).toBeChecked();
      await expect(dialog.getByLabel("垂直翻转", { exact: true })).toBeChecked();
      await horizontal.uncheck();
      await dialog.getByRole("button", { name: "应用", exact: true }).click();
      await expect(dialog).toBeHidden();
      assert.notEqual(await graphic.evaluate(canvas => canvas.toDataURL()), before);
      assert.equal(digest(), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ changedTemplateShape: true, sourceUnchanged: true }));
      return;
    }
    if (mode === "--template-table-cell-style") {
      const canvas = editor.locator("#canvas .sheet");
      const layers = canvas.locator(".template-scene");
      const [master, layout] = await canvas.evaluate(() => {
        const layout = state.deck.layouts.find(layout => layout.id === state.deck.slides[0].layout);
        return [layout.master, layout.id];
      });
      await editor.getByRole("button", { name: "设计", exact: true }).click();
      const dialog = editor.getByRole("dialog", { name: "母版与版式" });
      const cases = [
        { part: master, text: "母版纵排", anchor: "b", orientation: "eaVert", margin: 9, wrap: "off", paragraphAlign: "r" },
        { part: layout, text: "版式旋转", anchor: "ctr", orientation: "vert270", margin: 12, wrap: "on", paragraphAlign: "ctr" },
      ];
      for (const cell of cases) {
        await editor.getByRole("button", { name: "母版与版式" }).click();
        await dialog.locator("#templateTarget").selectOption(cell.part);
        await dialog.getByLabel("新增普通对象").selectOption("table");
        await dialog.getByRole("button", { name: "添加到模板" }).click();
        await dialog.getByLabel("单元格内容").fill(cell.text);
        await dialog.getByLabel("单元格纵向对齐").selectOption(cell.anchor);
        await dialog.getByLabel("单元格段落对齐", { exact: true }).selectOption(cell.paragraphAlign);
        await dialog.getByLabel("单元格文字方向").selectOption(cell.orientation);
        const settings = dialog.locator("#templateCellLayout");
        await settings.getByLabel("左边距（pt）", { exact: true }).fill(String(cell.margin));
        await settings.getByLabel("自动换行", { exact: true }).selectOption(cell.wrap);
        await dialog.getByRole("button", { name: "应用", exact: true }).click();
        await expect(dialog).toBeHidden();
      }
      const verify = async () => {
        const masterText = layers.first().locator(".shape-text").filter({ hasText: cases[0].text });
        const layoutText = layers.last().locator(".shape-text").filter({ hasText: cases[1].text });
        await expect(masterText).toHaveCSS("writing-mode", "vertical-rl");
        await expect(masterText).toHaveCSS("justify-content", /^(?:flex|flow)-end$/);
        await expect(layoutText).toHaveCSS("justify-content", "center");
        assert.equal(await layoutText.evaluate(node => node.style.transform), "rotate(-90deg)");
        await expect(masterText.locator(".rich-label")).toHaveCSS("white-space", "pre");
        await expect(layoutText.locator(".rich-label")).toHaveCSS("white-space", "pre-wrap");
        const textAlignment = label => label.evaluate(node => {
          const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode();
          return getComputedStyle(text.parentElement).textAlign;
        });
        assert.equal(await textAlignment(masterText.locator(".rich-label")), "right");
        assert.equal(await textAlignment(layoutText.locator(".rich-label")), "center");
      };
      await verify();
      assert.equal(digest(), initial);
      const [saved] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.op === "save"),
        editor.locator("#save").click(),
      ]);
      assert.ok(saved.ok(), await saved.text());
      const parts = unzipSync(fs.readFileSync(sample));
      const originalParts = unzipSync(fs.readFileSync(fixture));
      assert.deepEqual(Object.keys(parts).sort(), Object.keys(originalParts).sort());
      assert.deepEqual(Object.keys(parts).filter(part =>
        !Buffer.from(parts[part]).equals(Buffer.from(originalParts[part]))).sort(), [master, layout].sort());
      for (const { part, text, anchor, orientation, margin, wrap, paragraphAlign } of cases) {
        const xml = Buffer.from(parts[part]).toString();
        const cell = [...xml.matchAll(/<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g)]
          .map(([node]) => node).find(node => node.includes(text));
        assert.ok(cell, `未写入模板单元格：${text}`);
        assert.match(cell, new RegExp(`<a:pPr[^>]*algn="${paragraphAlign}"`));
        assert.match(cell, new RegExp(`<a:bodyPr[^>]*wrap="${wrap === "on" ? "square" : "none"}"`));
        const properties = cell.match(/<a:tcPr\b[^>]*>/)?.[0];
        assert.ok(properties && properties.includes(`anchor="${anchor}"`)
          && properties.includes(`vert="${orientation}"`) && properties.includes(`marL="${margin * 12700}"`));
      }
      await reopenFromTree();
      await verify();
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ nativeMaster: true, nativeLayout: true, sourceUnchanged: true, reopened: true }));
      return;
    }
    if (mode === "--template-pattern") {
      const canvas = editor.locator("#canvas .sheet");
      const layers = canvas.locator(".template-scene");
      await expect(layers).toHaveCount(2);
      const layoutPart = await layers.last().getAttribute("data-template");
      const shape = layers.last().locator("canvas.shape-geometry").first();
      const readColors = () => shape.evaluate(node => {
        const ctx = node.getContext("2d");
        const data = ctx.getImageData(Math.floor(node.width / 2), Math.floor(node.height / 2), 16, 16).data;
        return [...new Set(Array.from({length:data.length / 4}, (_, i) =>
          Array.from(data.slice(i * 4, i * 4 + 3)).join(",")))].sort();
      });
      const originalColors = await readColors();
      assert.ok(originalColors.length >= 2);
      await editor.getByRole("button", {name:"设计", exact:true}).click();
      await editor.getByRole("button", {name:"母版与版式"}).click();
      const dialog = editor.getByRole("dialog", {name:"母版与版式"});
      await dialog.getByText("对象编辑", {exact:true}).click();
      const objects = dialog.getByLabel("对象", {exact:true});
      const target = await objects.locator("option").filter({hasText:"Layout accent"}).getAttribute("value");
      await objects.selectOption(target);
      await dialog.getByText("填充与描边（即时应用）", {exact:true}).click();
      await expect(dialog.getByLabel("填充类型", {exact:true})).toHaveValue("pattern");
      const [changed] = await Promise.all([
        main.waitForResponse(response => response.request().postDataJSON()?.appearance?.object_paint),
        dialog.getByLabel("填充前景颜色", {exact:true}).fill("#d26634"),
      ]);
      assert.ok(changed.ok(), await changed.text());
      await dialog.locator("#cancelTemplate").click();
      await expect.poll(readColors).not.toEqual(originalColors);
      assert.equal(digest(), initial);
      const before = unzipSync(fs.readFileSync(sample));
      await editor.locator("#save").click();
      await expect(editor.locator("#info")).toContainText("已保存");
      const after = unzipSync(fs.readFileSync(sample));
      const modified = Object.keys(before).filter(part => !Buffer.from(before[part]).equals(Buffer.from(after[part])));
      assert.deepEqual(modified, [layoutPart]);
      assert.equal(Object.keys(after).length, Object.keys(before).length);
      assert.match(Buffer.from(after[layoutPart]).toString(), /<a:srgbClr val="D26634"/);
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ sourceUnchanged:true, modified, patternVisible:true }));
      return;
    }
    if (mode === "--concurrent-text") {
      const canvas = editor.locator("#canvas");
      const text = (value) => canvas.getByText(value, { exact: true });
      const input = canvas.getByRole("textbox", { name: "在幻灯片上编辑文字" });
      const original = "本周交付";
      const own = "本周交付已完成";
      const other = "完整验证了文档预览";
      const competing = "本周交付由 Agent 更新";
      const pending = "我正在编辑的交付标题";
      const final = "确认本周交付";
      const newColor = "#9B2860";
      const handle = await main.evaluate((path) => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      const page = () => cli("get").deck.slides[1];
      const setText = (shape, value) => cli("set", "--object", shape.id, "--expect-version",
        String(shape.version), "--prop", "text=" + value);
      try {
        await editor.locator("#pages .thumb").nth(1).click();
        await text(original).dblclick();
        await input.fill(own);
        await input.evaluate((field) => field.setSelectionRange(2, 4));
        const neighbor = page().shapes.find(({ text }) => text === "完成文档预览，并验证批注联动。");
        const initialTarget = page().shapes.find(({ text }) => text === original);
        assert.ok(neighbor && initialTarget);
        setText(neighbor, other);
        const updated = cli("set", "--object", initialTarget.id, "--expect-version",
          String(initialTarget.color_version), "--prop", "color=" + newColor);
        await main.waitForResponse(async (response) =>
          response.url() === new URL("/cmd", handle.url).href &&
          response.request().postDataJSON()?.op === "get" &&
          (await response.json()).rev >= updated.rev, { timeout: 6000 });
        await expect(input).toBeFocused();
        assert.deepEqual(await input.evaluate((field) => [field.value, field.selectionStart, field.selectionEnd]),
          [own, 2, 4]);
        await input.press("Enter");
        await expect(text(own)).toBeVisible();
        await expect(text(other)).toBeVisible();
        await editor.locator("#undo").click();
        await expect(text(original)).toBeVisible();
        await expect(text(other)).toBeVisible();
        assert.equal(page().shapes.find(({ id }) => id === initialTarget.id).color, newColor);
        await text(original).dblclick();
        await input.fill(pending);
        const target = page().shapes.find(({ text }) => text === original);
        assert.ok(target);
        setText(target, competing);
        const [rejected] = await Promise.all([
          main.waitForResponse((response) =>
            response.url() === new URL("/cmd", handle.url).href &&
            response.request().postDataJSON()?.op === "set"),
          input.press("Enter"),
        ]);
        assert.equal(rejected.status(), 409);
        const conflict = editor.getByRole("group", { name: "待提交文字与当前草稿冲突" });
        await expect(conflict.getByRole("textbox", { name: "我的待提交文字" })).toHaveValue(pending);
        await expect(conflict.getByRole("textbox", { name: "当前草稿文字" })).toHaveValue(competing);
        assert.equal(page().shapes.find(({ id }) => id === target.id).text, competing);
        await conflict.scrollIntoViewIfNeeded();
        await iframe.screenshot({ path: path.join(work, "Desktop 同一文字冲突.png") });
        await conflict.getByRole("button", { name: "采用当前草稿文字" }).click();
        await expect(conflict).toHaveCount(0);
        await text(competing).dblclick();
        await input.fill(final);
        await input.press("Enter");
        await expect(text(final)).toBeVisible();
        assert.equal(page().shapes.find(({ id }) => id === target.id).text, final);
        assert.equal(page().shapes.find(({ id }) => id === neighbor.id).text, other);
        assert.equal(digest(), initial);
        assert.deepEqual(runtimeErrors, []);
        console.log(JSON.stringify({ focusKept: true, independentEdits: true, conflictRecovered: true,
          sha256: initial }));
      } finally {
        await main.evaluate((lease) => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      return;
    }
    if (mode === "--ime") {
      const canvas = editor.locator("#canvas");
      const input = canvas.getByRole("textbox", { name: "在幻灯片上编辑文字" });
      const title = (text) => canvas.getByText(text, { exact: true });
      const original = "本周交付";
      const edited = "本周交付已完成";
      const revision = () => canvas.evaluate(() => state.rev);
      const pendingText = () => canvas.evaluate(() => runInputs.size + inputs.size);
      await editor.locator("#pages .thumb").nth(1).click();
      await title(original).dblclick();
      await expect(input).toBeFocused();
      const before = await revision();
      await input.evaluate((field) => {
        field.dataset.imeTrace = "";
        for (const type of ["compositionstart", "compositionend", "keydown"]) {
          field.addEventListener(type, (event) => {
            if (type !== "keydown" || event.key === "Enter")
              field.dataset.imeTrace += type + (type === "keydown" ? ":" + event.isComposing : "") + ",";
          });
        }
      });
      const inputSession = await main.context().newCDPSession(main);
      try {
        await inputSession.send("Input.imeSetComposition", {
          text: "benzhou", selectionStart: 7, selectionEnd: 7,
          replacementStart: 0, replacementEnd: original.length,
        });
        await expect(input).toHaveValue("benzhou");
        await main.keyboard.press("Enter");
        await expect(input).toBeFocused();
        await expect(input).toHaveAttribute("data-ime-trace", /compositionstart,keydown:true,/);
        assert.equal(await revision(), before);
        await inputSession.send("Input.insertText", { text: edited });
        await expect(input).toHaveValue(edited);
        await expect(input).toHaveAttribute("data-ime-trace", /compositionend,/);
        assert.equal(await revision(), before);
        await input.press("Enter");
        await expect(title(edited)).toBeVisible();
        await expect.poll(revision).toBeGreaterThan(before);
        const committed = await revision();
        await title(edited).dblclick();
        await expect(input).toBeFocused();
        await inputSession.send("Input.imeSetComposition", {
          text: "quxiao", selectionStart: 6, selectionEnd: 6,
          replacementStart: 0, replacementEnd: edited.length,
        });
        await inputSession.send("Input.imeSetComposition", {
          text: "", selectionStart: 0, selectionEnd: 0,
        });
        await input.press("Escape");
        await expect(title(edited)).toBeVisible();
        assert.equal(await revision(), committed);
        assert.equal(await pendingText(), 0);
        const group = editor.getByRole("group", { name: "文字边距与换行" });
        for (const scheme of ["dark", "light"]) {
          await main.evaluate((light) => document.documentElement.classList.toggle("theme-warm", light),
            scheme === "light");
          await expect(editor.locator("html")).toHaveAttribute("data-editor-scheme", scheme);
          const groupStyle = await group.evaluate((element) => {
            const style = getComputedStyle(element);
            const doc = element.ownerDocument;
            const bounds = element.getBoundingClientRect();
            const inspector = element.closest("#inspector").getBoundingClientRect();
            return {
              width: style.borderInlineStartWidth,
              radius: style.borderStartStartRadius,
              matchesTheme: style.borderInlineStartColor ===
                getComputedStyle(doc.querySelector("header")).borderBottomColor,
              fitsInspector: bounds.left >= inspector.left && bounds.right <= inspector.right,
              minWidth: style.minInlineSize,
            };
          });
          assert.deepEqual(groupStyle, {
            width: "1px", radius: "8px", matchesTheme: true, fitsInspector: true, minWidth: "0px",
          });
          await iframe.screenshot({ path: path.join(work, `Desktop 中文原位编辑-${scheme}.png`) });
        }
        await editor.locator("#undo").click();
        await expect(title(original)).toBeVisible();
        assert.equal(digest(), initial);
        assert.deepEqual(runtimeErrors, []);
        console.log(JSON.stringify({ composition: true, cancel: true, undo: true,
          inspectorThemes: ["dark", "light"], sha256: initial }));
      } finally {
        await inputSession.detach();
      }
      return;
    }
    if (mode === "--offline") {
      const probe = "http://192.0.2.1";
      const unreachable = await main.evaluate(async (address) =>
        await fetch(address + "/pptx-offline-probe").then(() => false, () => true), probe);
      assert.equal(unreachable, true);
      assert.ok(blockedRequests.includes(probe), "外部请求须被测试环境拦截");
      const canvas = editor.locator("#canvas");
      const title = (value) => canvas.getByText(value, { exact: true });
      const secondSlide = editor.locator("#pages .thumb").nth(1);
      const header = editor.locator("header");
      const original = "本周交付";
      const edited = "本周交付已在离线模式编辑";
      const savedText = "本周交付已在离线模式编辑并保存";
      await secondSlide.click();
      await title(original).dblclick();
      const input = canvas.getByRole("textbox", { name: "在幻灯片上编辑文字" });
      await input.fill(edited);
      await input.press("Enter");
      await expect(title(edited)).toBeVisible();
      await editor.locator("#undo").click();
      await expect(title(original)).toBeVisible();
      await editor.locator("#redo").click();
      await expect(title(edited)).toBeVisible();
      const openedFromTree = await iframe.getAttribute("src");
      const peer = path.join(__dirname, "verify-presentation-acp-peer.cjs");
      const agentCommand = [process.execPath, peer, filename].map(argument => `"${argument}"`).join(" ");
      const started = await main.evaluate(async ({ command, path }) => {
        const { agents, project } = globalThis.optimizationFixture;
        const name = "PPTX 本地验收";
        const findAgent = () => agents.configuration.getState().agents.find(agent => agent.name === name);
        const existing = findAgent();
        const error = existing ? agents.updateCustomAgent(existing.id, name, command)
          : agents.addCustomAgent(name, command);
        if (error) throw new Error(error);
        await project.sessions.switchAgent(findAgent().id);
        return project.sessions.startNewSession(path);
      }, { command: agentCommand, path: project });
      assert.ok(started.ok, started.reason);
      await main.getByRole("textbox", { name: "消息输入框" }).fill("给我这份演示的相对路径");
      await main.getByRole("button", { name: "发送", exact: true }).click();
      const reply = main.locator('[data-item-kind="assistant"]')
        .getByRole("button", { name: "打开交付复盘", exact: true });
      const tabs = main.getByRole("tablist", { name: "内容标签" });
      await tabs.getByRole("tab", { name: /^文件(?: |$)/ }).click();
      await reply.click().catch(async error => {
        const notices = await main.locator('[data-item-kind]').allTextContents();
        throw new Error(`没有收到可点击的 ACP 文件回复：${notices.join(" | ")}`, { cause: error });
      });
      const chooseEditor = main.getByRole("menuitem", { name: "在演示文稿编辑器打开" });
      await chooseEditor.click();
      const presentationTab = tabs.getByRole("tab", { name: filename });
      await expect(presentationTab).toHaveCount(1);
      await expect(presentationTab).toHaveAttribute("aria-selected", "true");
      await expect(iframe).toHaveAttribute("src", openedFromTree);
      await expect(title(edited)).toBeVisible();
      assert.equal(digest(), initial);
      const handle = await main.evaluate((path) => window.__TAURI__.core.invoke("presentation_open", { path }), sample);
      assert.match(handle.url, /^http:\/\/127\.0\.0\.1:/);
      const cli = (...args) => JSON.parse(execFileSync(handle.executable,
        [...args, "--session", humanFixtureSession(handle)], { encoding: "utf8", windowsHide: true }));
      let editedSlidePart;
      try {
        const shape = cli("get").deck.slides[1].shapes.find(({ text }) => text === edited);
        assert.ok(shape);
        editedSlidePart = shape.id.slice(0, shape.id.lastIndexOf("#"));
        cli("set", "--object", shape.id, "--expect-version", String(shape.version), "--prop", "text=" + savedText);
        await expect(title(savedText)).toBeVisible();
        assert.equal(digest(), initial);
        const [saved] = await Promise.all([
          main.waitForResponse((response) => response.request().postDataJSON()?.op === "save"),
          editor.locator("#save").click(),
        ]);
        assert.ok(saved.ok(), await saved.text());
        await expect(header.locator("#info")).toHaveText("已保存");
        assert.notEqual(digest(), initial);
      } finally {
        await main.evaluate((lease) => window.__TAURI__.core.invoke("presentation_release", { lease }), handle.lease);
      }
      const savedHash = digest();
      const sourceParts = unzipSync(fs.readFileSync(fixture));
      const savedParts = unzipSync(fs.readFileSync(sample));
      assert.deepEqual(Object.keys(savedParts).sort(), Object.keys(sourceParts).sort());
      assert.deepEqual(Object.keys(sourceParts).filter((part) =>
        !Buffer.from(sourceParts[part]).equals(savedParts[part])), [editedSlidePart]);
      const firstSrc = await iframe.getAttribute("src");
      await tabs.getByRole("tab", { name: filename }).getByRole("button", { name: "关闭 " + filename }).click();
      await expect(iframe).toHaveCount(0);
      await expect.poll(async () => (await fetch(new URL(firstSrc).origin,
        { signal: AbortSignal.timeout(1000) }).catch(() => null)) === null).toBe(true);
      await reply.click();
      await chooseEditor.click();
      await secondSlide.click();
      await expect(title(savedText)).toBeVisible();
      assert.notEqual(await iframe.getAttribute("src"), firstSrc);
      assert.equal(digest(), savedHash);
      assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), initial);
      assert.deepEqual(runtimeErrors, []);
      console.log(JSON.stringify({ verified: ["blocked external WebView requests", "native editing", "undo and redo",
        "file tree and ACP reply reused the same draft", "local CLI", "explicit save", "independent ACP reply reopen"],
      initial, savedHash,
      blockedOrigins: [...new Set(blockedRequests)] }));
      return;
    }
    if (mode === "--pptx-skill") {
      const peer = path.join(__dirname, "verify-presentation-acp-peer.cjs");
      const command = [process.execPath, peer, filename, "--pptx-skill"].map((arg) => `"${arg}"`).join(" ");
      const started = await main.evaluate(async ({ command, projectPath }) => {
        const { agents, project } = globalThis.optimizationFixture;
        const name = "PPTX Skill 验收";
        const find = () => agents.configuration.getState().agents.find((item) => item.name === name);
        const existing = find();
        const reason = existing ? agents.updateCustomAgent(existing.id, name, command) : agents.addCustomAgent(name, command);
        if (reason) throw new Error(reason);
        const agent = find();
        await project.sessions.switchAgent(agent.id);
        return project.sessions.startNewSession(projectPath);
      }, { command, projectPath: project });
      assert.ok(started.ok, started.reason);
      const composer = main.getByRole("textbox", { name: "消息输入框" });
      const send = async (text) => {
        await composer.fill(text);
        await main.getByRole("button", { name: "发送", exact: true }).click();
      };
      await send(`为 "${filename}" 的第一页增加一个文本框`);
      const edited = (frame) => frame.locator("#canvas").getByText("PPTX Skill 已编辑", { exact: true });
      await expect(edited(editor)).toBeVisible();
      await expect(main.getByText("PPTX 原件已更新", { exact: true })).toBeVisible();
      await expect(editor.locator("#undo")).toBeDisabled();
      await expect(editor.locator("#save")).toBeDisabled();
      assert.notEqual(digest(), initial);
      await send('/pptx 新建 "新文稿.pptx"');
      const created = main.locator('iframe[aria-label="新文稿.pptx"]').contentFrame();
      await expect(edited(created)).toBeVisible();
      const createdPath = path.join(project, "新文稿.pptx");
      assert.equal(fs.existsSync(createdPath), true);
      console.log(JSON.stringify({ work, existingFileSavedByAgent: true, humanUndoExcluded: true, newFileSavedByAgent: true }));
      return;
    }
    if (mode === "--toolbar-drag" || mode === "--home-ribbon") {
      const homeRibbon = mode === "--home-ribbon";
      await main.setViewportSize({ width: homeRibbon ? 1760 : 1660, height: 790 });
      const divider = main.getByRole("separator", { name: "调整右栏宽度" });
      await expect(divider).toBeVisible();
      await divider.evaluate((node, { project, preferred }) => {
        const width = node.closest("[data-panel-dragging]").getBoundingClientRect().width;
        globalThis.optimizationFixture.workbench.panels.getState().resize(project, preferred / width);
      }, { project, preferred: homeRibbon ? 1060 : 920 });
      const measure = () => editor.locator("main > nav").evaluate((nav) => {
        const box = (node) => node.getBoundingClientRect();
        return {
          width: box(nav).width,
          tabs: box(nav.querySelector(".toolbar-tabs")).left - box(nav).left,
          commands: box(nav.querySelector(".toolbar-row > [data-current-tool-group]")).left - box(nav).left,
          slide: box(document.querySelector("#canvas .sheet")).width,
          height: box(nav).height,
          fontInline: nav.contains(document.getElementById("homeFontFields")),
          overflow: [...document.querySelectorAll("#homeOverflowItems button")].map((node) => node.textContent),
        };
      });
      await expect(editor.locator("#canvas .sheet")).toBeVisible();
      await expect.poll(async () => (await measure()).width).toBeGreaterThan(905);
      const source = await iframe.getAttribute("src");
      const initialGeometry = await measure();
      if (homeRibbon) {
        assert.equal(initialGeometry.fontInline, true);
        await editor.locator("#horizontalRuler [data-ruler-value]").first().evaluate((mark) => {
          globalThis.initialRulerMark = mark;
        });
        await iframe.screenshot({ path: path.join(work, "Desktop 开始宽栏.png") });
      }
      const bounds = await divider.boundingBox();
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      const widths = [initialGeometry.width];
      let previous = initialGeometry;
      await main.mouse.move(x, y);
      await main.mouse.down();
      try {
        const viewport = await editor.locator("html").evaluate(() => innerWidth);
        let previousDx = 0;
        const positions = homeRibbon ? [40, 80, 120, 150, 200, 250, 310, 380, 450, 530, 450, 380, 310, 250, 200, 140, 80, 40] :
          [8, 16, 24, 32, 40, 32, 24, 16];
        for (const dx of positions) {
          await main.mouse.move(x + dx, y);
          await expect.poll(async () => Math.abs((await measure()).width - initialGeometry.width + dx)).toBeLessThan(2);
          assert.equal(await editor.locator("html").evaluate(() => innerWidth), viewport);
          const next = await measure();
          for (const field of ["width", "tabs", "commands", "slide"]) {
            assert.ok(Math.abs(next[field] - previous[field]) <= Math.abs(dx - previousDx) * 1.3 + 2,
              JSON.stringify({ field, previous, next }));
          }
          assert.equal(next.height, initialGeometry.height);
          if (homeRibbon && dx === 530) {
            assert.equal(next.fontInline, false);
            assert.ok(next.overflow.includes("页面设置") && next.overflow.includes("打印"));
            await expect(editor.locator("#canvas")).toHaveAttribute("data-live-resize", "");
            const sameMark = await editor.locator("#horizontalRuler").evaluate(
              (ruler) => ruler.contains(globalThis.initialRulerMark),
            );
            assert.ok(sameMark);
          }
          widths.push(next.width);
          previous = next;
          previousDx = dx;
        }
      } finally {
        await main.mouse.up();
      }
      assert.ok(Math.min(...widths) < 900 && Math.max(...widths) > 900);
      if (homeRibbon) await expect(editor.locator("#canvas")).not.toHaveAttribute("data-live-resize", "");
      await expect.poll(measure).toEqual(previous);
      await expect.poll(async () =>
        Math.abs(await editor.locator("html").evaluate(() => innerWidth) - previous.width),
      ).toBeLessThan(2);
      assert.equal(await iframe.getAttribute("src"), source);
      assert.equal(digest(), initial);
      if (homeRibbon) {
        await divider.evaluate((node, key) => {
          const width = node.closest("[data-panel-dragging]").getBoundingClientRect().width;
          globalThis.optimizationFixture.workbench.panels.getState().resize(key, 530 / width);
        }, project);
        await expect.poll(async () => (await measure()).width).toBeLessThan(535);
        await iframe.screenshot({ path: path.join(work, "Desktop 开始窄栏.png") });
        const categories = editor.getByRole("group", { name: "工具分组" });
        await categories.getByRole("button", { name: "插入", exact: true }).click();
        const insert = editor.locator("#insertTools");
        await expect(insert).toHaveClass(/home-ribbon/);
        await expect(insert.getByRole("button", { name: "文本框", exact: true }).locator("svg")).toBeVisible();
        await insert.getByRole("button", { name: "更多", exact: true }).click();
        await expect(editor.locator("#insertToolsMore")).toBeVisible();
        await categories.getByRole("button", { name: "视图", exact: true }).click();
        const view = editor.locator("#viewTools");
        await expect(view).toHaveClass(/home-ribbon/);
        await expect(view.locator("#toggleRulers svg")).toBeVisible();
        await view.locator("#toggleRulers").click();
        await expect(editor.locator("#horizontalRuler")).toBeHidden();
      }
      console.log(JSON.stringify({ work, widths, initialGeometry, sameEditor: true }));
      return;
    }
    if (mode === "--toolbar") {
      const nav = editor.getByRole("navigation", { name: "幻灯片工具" });
      const view = nav.getByRole("button", { name: "视图", exact: true });
      const layout = () => nav.evaluate((element) => {
        const categories = element.querySelector(".toolbar-categories").getBoundingClientRect();
        const commands = element.querySelector(".toolbar-row:has(> [data-current-tool-group])").getBoundingClientRect();
        const tabs = element.querySelector(".toolbar-tabs").getBoundingClientRect();
        const save = element.querySelector("#save").getBoundingClientRect();
        return { width: element.clientWidth, height: element.getBoundingClientRect().height,
          stacked: commands.top >= categories.bottom,
          fixedSave: save.x >= commands.right && save.right <= categories.right,
          centered: Math.abs(tabs.x + tabs.width / 2 - categories.x - categories.width / 2) <= 1 };
      });
      await editor.locator("#canvas .sheet").waitFor();
      const src = await iframe.getAttribute("src");
      await view.click();
      const narrow = await layout();
      assert.ok(narrow.width < 901 && narrow.stacked && narrow.fixedSave && narrow.height <= 72);
      await iframe.screenshot({ path: path.join(work, "Desktop 窄栏.png") });
      await main.getByRole("button", { name: "进入完整视图" }).click();
      await expect.poll(async () => (await layout()).width).toBeGreaterThanOrEqual(901);
      const wide = await layout();
      assert.ok(wide.height <= 72 && wide.stacked && wide.centered && wide.fixedSave);
      await expect(view).toHaveAttribute("aria-pressed", "true");
      await expect(nav.locator("#toggleRulers")).toBeVisible();
      await iframe.screenshot({ path: path.join(work, "Desktop 完整视图.png") });
      await main.getByRole("button", { name: "退出全屏视图" }).click();
      await expect.poll(async () => (await layout()).width).toBeLessThan(901);
      await expect(view).toHaveAttribute("aria-pressed", "true");
      assert.equal(await iframe.getAttribute("src"), src);
      await view.press("Home");
      await nav.locator('[popovertarget="homeInsertMenu"]').click();
      const paste = editor.locator("#pasteText");
      const clipboardReadable = await main.evaluate(async () => {
        try {
          await window.__TAURI__.core.invoke("plugin:clipboard-manager|read_text");
          return true;
        } catch (error) {
          if (/not allowed|unknown command|not found/i.test(String(error))) throw error;
          return false;
        }
      });
      await paste.evaluate((button) => {
        function receive(event) {
          if (event.source !== parent || event.data?.kind !== "aaw:presentation:clipboard-result") return;
          button.dataset.clipboardCheck = String(event.data.ok);
          event.data.text = "";
          window.removeEventListener("message", receive, true);
        }
        window.addEventListener("message", receive, true);
      });
      await paste.press("Enter");
      await expect(paste).toHaveAttribute("data-clipboard-check", String(clipboardReadable));
      await nav.locator('[data-tools="startTools"]').press("End");
      await nav.locator("#toggleSpeakerNotes").click();
      await editor.locator("#speakerNotes").fill("原生窗口保存状态回归");
      await expect(main.getByRole("img", { name: "未保存", exact: true })).toBeVisible();
      assert.equal(digest(), initial);
      await nav.locator("#save").click();
      await expect(main.getByRole("img", { name: "未保存", exact: true })).toHaveCount(0);
      assert.notEqual(digest(), initial);
      console.log(JSON.stringify({ work, narrow, wide, draftTab: true, saveChangesSample: true }));
      return;
    }
    if (mode === "--zoom" || mode === "--pan") {
      const zoom = editor.getByRole("slider", { name: "缩放百分比" });
      const workspace = editor.locator("#canvases");
      await editor.locator("#canvas .sheet").waitFor();
      await zoom.press("End");
      await expect(zoom).toHaveValue("400");
      await workspace.evaluate((node) => node.scrollTo(180, 135));
      await expect.poll(async () => editor.locator("#horizontalRuler [data-ruler-value]").evaluateAll((marks) =>
        marks.length >= 2 ? Math.round(Math.abs(Number(marks[1].dataset.rulerValue) -
          Number(marks[0].dataset.rulerValue)) * 10) / 10 : null,
      )).toBe(0.2);
      const box = await workspace.boundingBox();
      const offset = [Math.round(box.width / 4), Math.round(box.height / 3)];
      await main.mouse.move(box.x + offset[0], box.y + offset[1]);
      if (mode === "--pan") {
        const scroll = () => workspace.evaluate((node) => [node.scrollLeft, node.scrollTop]);
        const revision = () => workspace.evaluate(() => state.rev);
        const initialRevision = await revision();
        const initialScroll = await scroll();
        await editor.locator("#canvas").evaluate((node) => node.focus({ preventScroll: true }));
        await main.keyboard.down("Space");
        try {
          await expect(workspace).toHaveAttribute("data-pan", "ready");
          await main.mouse.down();
          await expect(workspace).toHaveAttribute("data-pan", "dragging");
          await main.mouse.move(box.x + offset[0] - 48, box.y + offset[1] - 32, { steps: 3 });
          await expect.poll(scroll).toEqual([initialScroll[0] + 48, initialScroll[1] + 32]);
          await main.mouse.up();
          await expect(workspace).toHaveAttribute("data-pan", "ready");
        } finally {
          await main.keyboard.up("Space");
        }
        assert.equal(await workspace.getAttribute("data-pan"), null);
        await main.keyboard.down("Space");
        await main.mouse.down();
        await expect(workspace).toHaveAttribute("data-pan", "dragging");
        await main.keyboard.up("Space");
        assert.equal(await workspace.getAttribute("data-pan"), null);
        const stopped = await scroll();
        await main.mouse.move(box.x + offset[0], box.y + offset[1]);
        await main.mouse.up();
        assert.deepEqual(await scroll(), stopped);
        assert.equal(await revision(), initialRevision);
        const firstObject = editor.locator("#canvas .shape").first();
        await firstObject.click();
        await expect(firstObject).toHaveClass(/\bselected\b/);
        assert.equal(await revision(), initialRevision);
        await editor.getByRole("button", { name: "备注", exact: true }).click();
        const notes = editor.locator("#speakerNotes");
        await notes.fill("文本");
        await notes.press("End");
        await notes.press("Space");
        assert.equal(await notes.inputValue(), "文本 ");
        assert.equal(await workspace.getAttribute("data-pan"), null);
        assert.equal(digest(), initial);
        console.log(JSON.stringify({ verified: ["native WebView2", "Space drag pan", "object selection after release", "text entry keeps spaces", "draft and file unchanged"] }));
        return;
      }
      const focalPosition = () => workspace.evaluate((node, [dx, dy]) => {
        const view = node.getBoundingClientRect();
        const sheet = node.querySelector("#canvas .sheet").getBoundingClientRect();
        return [(view.left + dx - sheet.left) / sheet.width, (view.top + dy - sheet.top) / sheet.height];
      }, offset);
      await main.mouse.wheel(0, 120);
      await expect.poll(() => workspace.evaluate((node) => node.scrollTop)).toBeGreaterThan(135);
      await expect(zoom).toHaveValue("400");
      const before = await focalPosition();
      await main.keyboard.down("Control");
      try {
        await main.mouse.wheel(0, 120);
        await expect(zoom).toHaveValue("390");
      } finally {
        await main.keyboard.up("Control");
      }
      const after = await focalPosition();
      assert.ok(after.every((value, index) => Math.abs(value - before[index]) < 0.001));
      assert.equal(digest(), initial);
      console.log(JSON.stringify({ verified: ["native WebView2", "normal wheel scroll", "pointer-anchored Control-wheel zoom"], focalError: after.map((value, index) => Math.abs(value - before[index])) }));
      return;
    }
    await editor.getByRole("button", { name: "插入", exact: true }).click();
    await editor.getByRole("combobox", { name: "插入图形" }).selectOption("roundRect");
    const shape = editor.locator("#canvas .shape-geometry").last();
    await shape.click();
    const picker = editor.getByRole("combobox", { name: "更改形状" });
    await expect(picker).toHaveValue("roundRect");
    const [changed] = await Promise.all([
      main.waitForResponse((response) =>
        response.request().postDataJSON()?.changes?.[0]?.property === "shapePreset"),
      picker.selectOption("triangle"),
    ]);
    assert.ok(changed.ok(), await changed.text());
    await expect(picker).toHaveValue("triangle");
    const editorUrl = await iframe.getAttribute("src");
    const tabs = main.getByRole("tablist", { name: "内容标签" });
    await tabs.getByRole("tab", { name: /^文件(?: |$)/ }).click();
    await expect(iframe).toBeHidden();
    await tabs.getByRole("tab", { name: filename }).click();
    await expect(picker).toHaveValue("triangle");
    assert.equal(await iframe.getAttribute("src"), editorUrl);
    await editor.locator("#undo").click();
    await expect(picker).toHaveValue("roundRect");
    await editor.locator("#redo").click();
    await expect(picker).toHaveValue("triangle");

    await editor.getByRole("button", { name: "设计", exact: true }).click();
    const animations = editor.getByRole("dialog", { name: "本页对象动画" });
    const animationPicker = animations.locator("#animationPick");
    const openAnimations = () => editor.locator("#editAnimations").click();
    await openAnimations();
    await expect(animationPicker).toBeDisabled();
    const targets = await editor.locator("#canvas").evaluate(() =>
      state.deck.slides[page].shapes.filter(s => !s.cell).slice(0,3).map(s => objectNumber(s.id)));
    assert.equal(targets.length, 3);
    for (const [index,id] of targets.entries()) {
      await editor.locator("#canvas").evaluate((_,id) =>
        select(state.deck.slides[page].shapes.find(s=>objectNumber(s.id)===id)),id);
      await animations.locator("#addAnimation").click();
      await animations.locator('[data-animation-effect="appear"]').click();
      await expect(animations.locator(".animation-row")).toHaveCount(index+1);
    }
    await pickEffect(1);
    const start = animations.getByLabel("触发方式");
    await start.selectOption("withPrevious");
    await expect(animations.locator("#animationReference")).toBeVisible();
    const replacement = animations.getByLabel("当前特效", { exact: true });
    const replaceEffect = async (kind) => {
      await replacement.click();
      await animations.locator('[data-animation-effect="' + kind + '"]').click();
      await expect(replacement).toHaveJSProperty("value", kind);
    };
    await replaceEffect("fadeIn");
    await expect(start).toHaveValue("withPrevious");
    const direction = animations.getByLabel("特效方向", { exact: true });
    await expect(direction).toBeHidden();
    await replaceEffect("flyIn");
    await expect(direction).toHaveValue("left");
    const changeDirection = animations.locator("#setAnimationDirection");
    await direction.selectOption("topRight");
    await expect(changeDirection).toBeDisabled();
    await expect(direction).toHaveValue("topRight");
    const previewStep = animations.getByRole("button", { name: "预览本组" });
    await previewStep.click();
    const preview = editor.getByRole("dialog", { name: "动画预览" });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.locator(
      `[data-show-object="${targets[1]}"]`,
    ).evaluate(node => node.getAnimations().length)).toBe(1);
    await preview.getByRole("button", { name: "关闭" }).click();
    await expect(previewStep).toBeFocused();
    await expect(animationPicker).toHaveValue("1");
    const groupMenu = () => animations.locator(".animation-row[aria-expanded=true] button").first().click({button:"right"});
    await groupMenu();
    const laterStep = animations.getByRole("button", { name: "整步延后" });
    await laterStep.click();
    await expect(animationPicker).toHaveValue("2");
    await expect(start).toHaveValue("withPrevious");
    await groupMenu();
    await expect(laterStep).toBeDisabled();
    await editor.locator("#closeInspector").click();
    await editor.locator("#startSlideshow").click();
    await editor.locator("#slideshow").press("ArrowRight");
    await expect(editor.locator(`#slideshow [data-show-object="${targets[2]}"]`))
      .toHaveCSS("visibility", "visible");
    await expect(editor.locator(`#slideshow [data-show-object="${targets[0]}"]`))
      .toHaveCSS("visibility", "hidden");
    await editor.locator("#slideshow").press("Escape");

    const firstSlide = editor.locator("#pages [data-page='0']");
    const secondSlide = editor.locator("#pages [data-page='1']");
    await secondSlide.click();
    await editor.getByRole("button", { name: "插入", exact: true }).click();
    await insertChart("column");
    await editor.locator("#canvas .chart-object").click();
    const chartStyle = editor.locator("#chartStyleEditor");
    await chartStyle.getByText("图表样式", { exact: true }).click();
    await chartStyle.getByText("数据标签", { exact: true }).click();
    await chartStyle.getByLabel("显示数值", { exact: true }).check();
    await chartStyle.getByLabel("标签字号（pt）", { exact: true }).fill("14");
    await chartStyle.getByLabel("标签填充", { exact: true }).fill("#DEEAF8");
    await chartStyle.getByLabel("标签边框", { exact: true }).fill("31506A:1.5:dash");
    await chartStyle.getByRole("button", { name: "应用图表样式" }).click();
    const labelBox = editor.locator("#canvas [data-label-box-series='0'][data-label-box-category='0']");
    await expect(labelBox).toHaveAttribute("fill", "#DEEAF8");
    await expect(labelBox).toHaveAttribute("stroke", "#31506A");

    await firstSlide.click();
    await editor.getByRole("button", { name: "页面", exact: true }).click();
    const hideInShow = editor.getByRole("button", { name: "放映时隐藏", exact: true });
    await hideInShow.click();
    await expect(hideInShow).toHaveAttribute("aria-pressed", "true");
    await editor.getByRole("button", { name: "重命名本页", exact: true }).click();
    const rename = editor.getByRole("dialog", { name: "重命名幻灯片" });
    await rename.getByRole("textbox", { name: "幻灯片名称" }).fill("项目复盘 & 核对");
    await rename.getByRole("button", { name: "应用", exact: true }).click();
    await expect(rename).toBeHidden();
    const renamedSlide = editor.getByRole("button", {
      name: "幻灯片 1 · 项目复盘 & 核对（放映时隐藏）", exact: true,
    });
    await expect(renamedSlide).toBeVisible();
    await expect(editor.locator("#pageTitle")).toHaveText("项目复盘 & 核对");
    assert.equal(digest(), initial);
    const [saved] = await Promise.all([
      main.waitForResponse((response) => response.request().postDataJSON()?.op === "save"),
      editor.locator("#save").click(),
    ]);
    assert.ok(saved.ok(), await saved.text());
    assert.notEqual(digest(), initial);
    await tabs.getByRole("tab", { name: filename })
      .getByRole("button", { name: "关闭 " + filename }).click();
    await expect(iframe).toHaveCount(0);
    await expect.poll(async () =>
      (await fetch(editorUrl, { signal: AbortSignal.timeout(1000) }).catch(() => null)) === null,
    ).toBe(true);
    await tabs.getByRole("tab", { name: /^文件(?: |$)/ }).click();
    await main.getByRole("treeitem", { name: filename, exact: true }).click();
    await main.getByRole("menuitem", { name: "在演示文稿编辑器打开" }).click();
    await shape.click();
    await expect(picker).toHaveValue("triangle");
    await expect(renamedSlide).toBeVisible();
    await expect(editor.locator("#pageTitle")).toHaveText("项目复盘 & 核对");
    await editor.getByRole("button", { name: "设计", exact: true }).click();
    await openAnimations();
    await pickEffect(2);
    await expect(start).toHaveValue("withPrevious");
    await expect(replacement).toHaveValue("flyIn");
    await expect(direction).toHaveValue("topRight");
    await groupMenu();
    await expect(laterStep).toBeDisabled();
    await editor.locator("#closeInspector").click();
    await secondSlide.click();
    await expect(labelBox).toHaveAttribute("fill", "#DEEAF8");
    await expect(labelBox).toHaveAttribute("stroke", "#31506A");
    assert.notEqual(await iframe.getAttribute("src"), editorUrl);
    console.log(JSON.stringify({ verified: ["native WebView2", "file tree", "shape preset", "tab persistence", "undo and redo", "animation effect and direction", "animation step preview and order", "chart label fill and border", "slide visibility", "slide name", "explicit save", "reopen"] }));
  } finally {
    await browser?.close();
    child.kill();
    await exited.catch(() => {});
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
