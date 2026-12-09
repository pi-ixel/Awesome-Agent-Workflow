const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/out/reference.js", ["out/reference.js", "text/javascript"]],
  ["/out/reference.css", ["out/reference.css", "text/css"]],
  ["/snapshot.json", ["snapshot.json", "application/json"]],
]);

function serveReference(directory, snapshot) {
  return http.createServer((request, response) => {
    const file = files.get(request.url);
    if (request.method !== "GET" || !file) {
      response.writeHead(404).end();
      return;
    }
    const [name, type] = file;
    response.setHeader("Content-Type", type);
    if (name === "snapshot.json") return response.end(snapshot);
    const input = fs.createReadStream(path.join(directory, name));
    input.on("error", () => response.destroy());
    input.pipe(response);
  });
}

async function loadReferenceSnapshot(source, referenceDir, importerDir) {
  if (!importerDir) {
    return { snapshot: fs.readFileSync(path.join(referenceDir, "snapshot.json")), method: "provided" };
  }
  const requireImporter = createRequire(path.resolve(importerDir, "package.json"));
  const { UniverInstanceType } = requireImporter("@univerjs/core");
  const { ExchangeFormat, importBuffer } = requireImporter("@univerjs-pro/exchange-node");
  const diagnostics = [];
  const imported = await importBuffer(fs.readFileSync(source), {
    type: UniverInstanceType.UNIVER_SLIDE,
    format: ExchangeFormat.PPTX,
    fileName: path.basename(source),
    onDiagnostics: items => diagnostics.push(...items.map(item => item.code)),
  });
  return { snapshot: Buffer.from(JSON.stringify(imported)), method: "pptx-import", diagnostics };
}

function settle(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function settleFrame(page, output) {
  await settle(page);
  return page.screenshot({ path: output });
}

async function captureReference(page, origin, output) {
  await page.goto(origin);
  await page.waitForFunction(() => window.reference || window.referenceError);
  const editSlides = await page.evaluate(() => {
    if (window.referenceError) throw Error(window.referenceError);
    return window.reference.deck.getSlides().length;
  });
  await page.locator("canvas").first().waitFor();
  for (let index = 0; index < editSlides; index++) {
    await page.evaluate(async (index) => {
      const { deck } = window.reference;
      await deck.setActiveSlide(deck.getSlides()[index]);
    }, index);
    await settleFrame(page, path.join(output, `univer-editor-${index + 1}.png`));
  }
  if (editSlides) fs.copyFileSync(
    path.join(output, `univer-editor-${Math.min(editSlides, 2)}.png`),
    path.join(output, "univer-editor.png"),
  );
  const { slides, pageSize } = await page.evaluate(async () => {
    if (window.referenceError) throw Error(window.referenceError);
    const { api, deck, snapshot } = window.reference;
    const started = await api.executeCommand("slide.operation.presentation.start", {
      unitId: deck.getId(),
      fromBeginning: true,
    });
    if (started === false) throw Error("Univer 未进入放映");
    return {
      slides: deck.getSlides().map((slide) => slide.getId()),
      pageSize: snapshot.defaultPageSize,
    };
  });
  assert.ok(slides.length, "Univer 快照没有幻灯片");
  const viewport = page.viewportSize();
  const scale = Math.min(viewport.width / pageSize.width, viewport.height / pageSize.height);
  const width = Math.round(pageSize.width * scale);
  const height = Math.round(pageSize.height * scale);
  const clip = {
    x: Math.round((viewport.width - width) / 2),
    y: Math.round((viewport.height - height) / 2),
    width,
    height,
  };
  const images = [];
  for (const [index, slideId] of slides.entries()) {
    if (index) {
      await page.evaluate(async (id) => {
        const changed = await window.reference.api.executeCommand(
          "slide.operation.presentation.go-to-slide",
          { slideId: id },
        );
        if (changed === false) throw Error("Univer 未切换到目标页");
      }, slideId);
    }
    await settle(page);
    images.push(await page.screenshot({ clip, path: path.join(output, "univer-" + (index + 1) + ".png") }));
  }
  return { images, clip };
}

async function captureEditor(page, url, count, clip, output) {
  await page.goto(url);
  const thumbnails = page.locator("#pages .thumb");
  await thumbnails.first().waitFor();
  assert.equal(await thumbnails.count(), count, "同一 PPTX 在两个渲染器中的页数不同");
  await page.getByRole("button", { name: "保存", exact: true }).waitFor();
  await page.getByRole("button", { name: "插入", exact: true }).waitFor();
  const layouts = [];
  for (let index = 0; index < count; index++) {
    await thumbnails.nth(index).click();
    const sheet = page.locator("#canvas .sheet");
    await sheet.waitFor();
    await settleFrame(page, path.join(output, `aaw-editor-${index + 1}.png`));
    const layout = await sheet.evaluate((slide) => {
      const rect = (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      return {
        slide: rect(slide),
        workspace: rect(document.querySelector("#canvasWorkspace")),
        thumbnailPane: rect(document.querySelector("#pages")),
        horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    assert.equal(layout.horizontalOverflow, 0, "编辑器出现页面级横向溢出");
    const { slide, workspace } = layout;
    assert.ok(slide.x >= workspace.x - 1 && slide.y >= workspace.y - 1
      && slide.x + slide.width <= workspace.x + workspace.width + 1
      && slide.y + slide.height <= workspace.y + workspace.height + 1,
    "适合窗口模式没有显示整张幻灯片");
    layouts.push(layout);
  }
  fs.copyFileSync(
    path.join(output, `aaw-editor-${Math.min(count, 2)}.png`),
    path.join(output, "aaw-editor.png"),
  );
  const start = page.locator("#startSlideshow");
  assert.equal(await start.count(), 1, "编辑器缺少放映入口，请通过 AAW_SLIDES_EXE 指向当前构建");
  await page.addStyleTag({ content: "#slideshowControls { display: none !important; }" });
  const picture = page.locator("#slideshowFrame");
  const images = [];
  for (let index = 0; index < count; index++) {
    await thumbnails.nth(index).click();
    await start.click();
    await picture.locator(".sheet").first().waitFor();
    await settle(page);
    const frame = await picture.boundingBox();
    assert.ok(frame && Math.abs(frame.x - clip.x) <= 1 && Math.abs(frame.y - clip.y) <= 1
      && Math.abs(frame.width - clip.width) <= 1 && Math.abs(frame.height - clip.height) <= 1,
    "两端放映画面的定位或缩放不同，不能按同一区域比较");
    images.push(await page.screenshot({ clip, path: path.join(output, "aaw-" + (index + 1) + ".png") }));
    await page.keyboard.press("Escape");
    await picture.locator(".sheet").first().waitFor({ state: "detached" });
  }
  return { images, layouts };
}

async function compare(page, editor, reference, powerpoint) {
  return page.evaluate(async ([editor, reference, powerpoint]) => {
    async function inspect(encoded) {
      const blob = new Blob([Uint8Array.from(atob(encoded), (value) => value.charCodeAt(0))]);
      const bitmap = await createImageBitmap(blob);
      const { width, height } = bitmap;
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const { data } = context.getImageData(0, 0, width, height);
      const background = Array.from(data.slice(0, 3));
      let left = width, right = 0, top = height, bottom = 0, foreground = 0;
      for (let index = 0; index < width * height; index++) {
        const red = Math.abs(data[index * 4] - background[0]);
        const green = Math.abs(data[index * 4 + 1] - background[1]);
        const blue = Math.abs(data[index * 4 + 2] - background[2]);
        if (Math.max(red, green, blue) < 80) continue;
        const x = index % width;
        const y = Math.floor(index / width);
        foreground++;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      return { width, height, data, background, foreground, bounds: foreground ? [left, top, right, bottom] : null };
    }
    function difference(left, right) {
      if (left.width !== right.width || left.height !== right.height) return null;
      const { width, height } = left;
      let pixels = 0;
      let minX = width, minY = height, maxX = 0, maxY = 0;
      for (let offset = 0; offset < left.data.length; offset += 4) {
        const delta = Math.max(
          Math.abs(left.data[offset] - right.data[offset]),
          Math.abs(left.data[offset + 1] - right.data[offset + 1]),
          Math.abs(left.data[offset + 2] - right.data[offset + 2]),
        );
        if (delta < 48) continue;
        const index = offset / 4;
        const x = index % width;
        const y = Math.floor(index / width);
        pixels++;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      return { pixels, bounds: pixels ? [minX, minY, maxX, maxY] : null };
    }
    function attribution(aaw, univer, native) {
      if (![aaw, univer].every(({ width, height }) =>
        width === native.width && height === native.height)) return null;
      const counts = { onlyAawDiffers: 0, onlyUniverDiffers: 0, bothDiffer: 0 };
      const canvas = new OffscreenCanvas(native.width, native.height);
      const context = canvas.getContext("2d");
      const output = context.createImageData(native.width, native.height);
      function differs(value, offset) {
        return Math.max(
          Math.abs(value.data[offset] - native.data[offset]),
          Math.abs(value.data[offset + 1] - native.data[offset + 1]),
          Math.abs(value.data[offset + 2] - native.data[offset + 2]),
        ) >= 48;
      }
      for (let offset = 0; offset < output.data.length; offset += 4) {
        const aawDiffers = differs(aaw, offset);
        const univerDiffers = differs(univer, offset);
        if (aawDiffers && univerDiffers) {
          counts.bothDiffer++;
          output.data.set([117, 64, 167, 255], offset);
        } else if (aawDiffers) {
          counts.onlyAawDiffers++;
          output.data.set([196, 63, 50, 255], offset);
        } else if (univerDiffers) {
          counts.onlyUniverDiffers++;
          output.data.set([0, 115, 165, 255], offset);
        }
      }
      context.putImageData(output, 0, 0);
      return { counts, canvas };
    }
    const [aaw, univer, native] = await Promise.all([
      inspect(editor), inspect(reference), powerpoint ? inspect(powerpoint) : null,
    ]);
    const report = (capture) => Object.fromEntries(Object.entries(capture).filter(([key]) => key !== "data"));
    const referenceDifference = difference(aaw, univer);
    const nativeDifference = native && difference(aaw, native);
    const categories = native && attribution(aaw, univer, native);
    const attributionPng = categories && Array.from(new Uint8Array(
      await (await categories.canvas.convertToBlob()).arrayBuffer(),
    ));
    return {
      aaw: report(aaw),
      univer: report(univer),
      differentPixels: referenceDifference?.pixels ?? null,
      differentBounds: referenceDifference?.bounds ?? null,
      missingReferenceForeground: aaw.foreground > 0 && univer.foreground === 0,
      missingEditorForeground: (native ?? univer).foreground > 0 && aaw.foreground === 0,
      ...(native && {
        powerpoint: report(native),
        differentPixelsFromPowerPoint: nativeDifference?.pixels ?? null,
        differentBoundsFromPowerPoint: nativeDifference?.bounds ?? null,
        ...(categories && { thresholdsAgainstPowerPoint: categories.counts, attributionPng }),
      }),
    };
  }, [editor, reference, powerpoint].map((image) => image?.toString("base64") ?? null));
}

const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

async function main() {
  const [fixture, referenceDir, output, executablePath, dimensions = "1280x720", importerDir, ...extraArgs] = process.argv.slice(2);
  assert(fixture && referenceDir && output,
    "用法：node verify-univer-visual.cjs PPTX 基准目录 输出目录 [Edge] [宽x高] [本机 Univer 转换器目录]");
  assert.equal(extraArgs.length, 0, "通过环境变量 AAW_SLIDES_EXE 指定 AAW 编辑器");
  assert.match(dimensions, /^[1-9]\d*x[1-9]\d*$/, "尺寸格式为宽x高，例如 435x700");
  const [width, height] = dimensions.split("x").map(Number);
  const viewport = { width, height };
  const source = path.resolve(fixture);
  const sourceSha256 = digest(source);
  const exe = process.env.AAW_SLIDES_EXE || path.join(__dirname, "target", "release", "aaw-slides.exe");
  const editorSha256 = digest(exe);
  const referenceSource = path.join(referenceDir, path.basename(source));
  assert.equal(sourceSha256, digest(referenceSource), "基准目录和 AAW 必须使用同一份 PPTX");
  for (const [name] of files.values()) {
    if (name !== "snapshot.json") fs.accessSync(path.join(referenceDir, name), fs.constants.R_OK);
  }
  const { snapshot, method, diagnostics } = await loadReferenceSnapshot(source, referenceDir, importerDir);
  fs.mkdirSync(output);
  const host = serveReference(referenceDir, snapshot);
  const tempRoot = fs.realpathSync(os.tmpdir());
  const work = fs.mkdtempSync(path.join(tempRoot, "aaw-visual-check-"));
  const editableCopy = path.join(work, path.basename(source));
  let browser, child;
  try {
    fs.copyFileSync(source, editableCopy);
    host.listen(0, "127.0.0.1");
    await once(host, "listening");
    const origin = "http://127.0.0.1:" + host.address().port;
    browser = await chromium.launch({ headless: true, executablePath });
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: "reduce" });
    await context.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue() : route.abort());
    const reference = await context.newPage();
    const editor = await context.newPage();
    const errors = [];
    for (const page of [reference, editor]) page.on("pageerror", (error) => errors.push(error.message));
    const { images: referenceImages, clip } = await captureReference(reference, origin, output);
    child = spawn(exe, [
      "serve", editableCopy, "--session", path.join(work, "session.json"),
      "--desktop-origin", origin,
    ], {
      windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, LOCALAPPDATA: path.join(work, "local") },
    });
    const url = await Promise.race([
      once(child.stdout, "data").then(([buffer]) => buffer.toString().trim()),
      once(child, "exit").then(() => { throw Error("AAW 对照服务未启动"); }),
    ]);
    const { images: editorImages, layouts } = await captureEditor(editor, url, referenceImages.length, clip, output);
    const observations = [];
    for (const [index, image] of editorImages.entries()) {
      const baseline = path.join(referenceDir, "powerpoint-" + (index + 1) + ".png");
      const powerpoint = fs.existsSync(baseline) ? fs.readFileSync(baseline) : null;
      const { attributionPng, ...observation } = await compare(
        editor, image, referenceImages[index], powerpoint,
      );
      const differenceImage = attributionPng && "difference-" + (index + 1) + ".png";
      if (differenceImage) {
        fs.writeFileSync(path.join(output, differenceImage), Buffer.from(attributionPng));
        const { onlyAawDiffers, bothDiffer } = observation.thresholdsAgainstPowerPoint;
        assert.equal(onlyAawDiffers + bothDiffer, observation.differentPixelsFromPowerPoint);
      }
      observations.push({
        page: index + 1,
        editorImages: { aaw: `aaw-editor-${index + 1}.png`, univer: `univer-editor-${index + 1}.png` },
        editorLayout: layouts[index],
        ...observation,
        ...(differenceImage && { differenceImage }),
      });
    }
    assert.deepEqual(errors, []);
    assert.equal(digest(source), sourceSha256, "视觉对照修改了原件");
    assert.equal(digest(editableCopy), sourceSha256, "视觉对照修改了编辑副本");
    const report = JSON.stringify({
      sourceSha256,
      editorSha256,
      snapshotSha256: createHash("sha256").update(snapshot).digest("hex"),
      snapshotMethod: method,
      ...(diagnostics && { importDiagnostics: diagnostics }),
      referenceBundleSha256: {
        script: digest(path.join(referenceDir, "out/reference.js")),
        styles: digest(path.join(referenceDir, "out/reference.css")),
      },
      viewport,
      slideshowClip: clip,
      deviceScaleFactor: 1,
      foregroundThreshold: 80,
      differentPixelThreshold: 48,
      observations,
    }, null, 2);
    fs.writeFileSync(path.join(output, "comparison.json"), report + "\n");
    console.log(report);
  } finally {
    if (child && child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await browser?.close();
    host.close();
    if (path.dirname(fs.realpathSync(work)) === tempRoot) {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
