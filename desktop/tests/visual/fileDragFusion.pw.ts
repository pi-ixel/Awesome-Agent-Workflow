import { expect, test, type Page } from "@playwright/test";

async function startDrag(page: Page) {
  const row = page.getByRole("treeitem", { name: /sample.ts/ });
  await row.hover();
  await page.mouse.down();
  await page.mouse.move(800, 220);
  const preview = page.locator("[data-file-drag-preview]");
  await expect(preview).toBeVisible();
  const card = (await preview.boundingBox())!;
  const box = page.locator("[data-workspace-file-drop]");
  const rect = (await box.boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = rect.y - card.height / 2 - 10;
  await page.mouse.move(x, y);
  return { x, y, box, preview, card };
}

test.beforeEach(async ({ page }) => {
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?send-morph&file-references&fusion",
  );
});

test("卡片离输入框上沿还有 10px 时松手，真实会话接收一次引用", async ({
  page,
}) => {
  const { box } = await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "", {
    timeout: 1500,
  });
  await page.mouse.up();
  await expect(
    page.getByRole("button", { name: "移除 sample.ts" }),
  ).toBeVisible();
});

for (const edge of ["top", "right"]) {
  test(`吸附后从 ${edge} 拖出不闪蓝框，松手不添加引用`, async ({ page }) => {
    if (edge === "right") {
      await page.locator("[data-workspace-file-drop]").evaluate(el => {el.style.maxWidth = "540px";});
    }
    const { x, y, box, preview, card } = await startDrag(page);
    await expect(box).toHaveAttribute("data-file-drag-over", "");
    await expect(box).toHaveCSS("outline-style", "none", { timeout: 1000 });
    await expect(preview).toContainText("sample.ts");
    expect(await preview.boundingBox()).toMatchObject({
      width: card.width,
      height: card.height,
    });
    await expect(preview).toHaveCSS(
      "background-color",
      await box.evaluate((el) => getComputedStyle(el).backgroundColor),
    );
    const flash = await box.evaluateHandle((el) => {
      const result = { outlined: false };
      const observer = new MutationObserver(() => {
        if (getComputedStyle(el).outlineStyle !== "none") result.outlined = true;
        if (!el.hasAttribute("data-file-drag-over")) observer.disconnect();
      });
      observer.observe(el, { attributes: true });
      return result;
    });
    if (edge === "right") {
      const rect = (await box.boundingBox())!;
      const center = rect.y + rect.height / 2;
      await page.mouse.move(x, center);
      await page.mouse.move(rect.x + rect.width + card.width + 40, center, { steps: 12 });
    } else {
      await page.mouse.move(x, y - 95);
    }
    await expect(box).not.toHaveAttribute("data-file-drag-over");
    expect(await flash.jsonValue()).toEqual({ outlined: false });
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
    await expect(page.getByLabel("文件与目录引用")).toHaveCount(0);
  });
}

test("框外松手后卡片原尺寸滑入并淡出，结束无残留", async ({ page }) => {
  const { box, preview, card } = await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await page.mouse.up();
  expect(await preview.count()).toBe(1);
  expect(await preview.boundingBox()).toMatchObject({
    width: card.width,
    height: card.height,
  });
  await expect(preview).toHaveCount(0);
  await expect(box).not.toHaveAttribute("data-file-drag-over");
});

test("失焦取消吸附并清理预览，不产生引用", async ({ page }) => {
  const { box, preview } = await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(preview).toHaveCount(0, { timeout: 900 });
  await page.mouse.up();
  await expect(box).not.toHaveAttribute("data-file-drag-over");
  await expect(page.getByLabel("文件与目录引用")).toHaveCount(0);
});

test("合并高频指针事件，静止后不重复写入，Esc 清理", async ({ page }) => {
  const { box, preview } = await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  const result = await preview.evaluate(async (node) => {
    const row = document.querySelector('[role="treeitem"]')!;
    const b = node.getBoundingClientRect();
    const frame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    let writes = 0;
    const observer = new MutationObserver(
      (records) => (writes += records.length),
    );
    observer.observe(node, { attributes: true, attributeFilter: ["style"] });
    for (let i = 0; i < 100; i++) {
      row.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          pointerType: "mouse",
          clientX: b.x + b.width / 2 + i,
          clientY: b.y + b.height / 2,
        }),
      );
    }
    await frame();
    await frame();
    const batch = writes;
    await frame();
    await frame();
    observer.disconnect();
    return { batch, idle: writes - batch };
  });
  expect(result).toEqual({ batch: 1, idle: 0 });
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(box).not.toHaveAttribute("data-file-drag-over");
  await page.mouse.up();
});

test("连接松手后沿原色轮廓收拢，减少动态效果时直接结束", async ({ page }) => {
  const { preview, box } = await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await page.screenshot({ path: test.info().outputPath("contact.png") });
  await page.mouse.up();
  expect(await preview.locator("canvas[data-fusion]").count()).toBe(1);
  await expect(preview).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await page.mouse.up();
  expect(await preview.count()).toBe(0);
  await expect(
    page.getByRole("button", { name: "移除 sample.ts" }),
  ).toHaveCount(1);
});

test("浅色主题圆角外不误吸附，目标被遮挡或失效时禁止交付", async ({ page }) => {
  await page.evaluate(() =>
    document.documentElement.classList.add("theme-warm"),
  );
  const { box, card, preview } = await startDrag(page);
  const rect = (await box.boundingBox())!;
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await expect(preview).toHaveCSS(
    "background-color",
    await box.evaluate((e) => getComputedStyle(e).backgroundColor),
  );
  await page.mouse.move(
    rect.x + rect.width + card.width / 2 + 10,
    rect.y - card.height / 2 - 10,
  );
  await expect(box).not.toHaveAttribute("data-file-drag-over");
  await page.mouse.move(rect.x + rect.width / 2, rect.y - card.height / 2 - 10);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "cover";
    document.body.append(dialog);
    dialog.showModal();
  });
  await page.mouse.move(
    rect.x + rect.width / 2 + 2,
    rect.y - card.height / 2 - 10,
  );
  await expect(box).not.toHaveAttribute("data-file-drag-over");
  await page.locator("#cover").evaluate((el) => el.remove());
  await page.mouse.move(rect.x + rect.width / 2, rect.y - card.height / 2 - 10);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await box.evaluate((el) => el.removeAttribute("data-workspace-file-drop"));
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  await expect(page.getByLabel("文件与目录引用")).toHaveCount(0);
});

test("连续拖动帧间隔和资源回收", async ({ page }) => {
  test.setTimeout(60000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const sample = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    return Object.fromEntries(
      metrics
        .filter((m) =>
          [
            "Nodes",
            "JSHeapUsedSize",
            "JSHeapTotalSize",
            "LayoutCount",
            "TaskDuration",
            "JSListenerCount",
          ].includes(m.name),
        )
        .map((m) => [m.name, m.value]),
    );
  };
  const { preview, box } = await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  // 先完成一次真实投递并保留同一条引用，避免把引用和输入框布局的首次初始化计入残留。
  await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await page.mouse.up();
  await expect(
    page.getByRole("button", { name: "移除 sample.ts" }),
  ).toBeVisible();
  await expect(preview).toHaveCount(0);
  const before = await sample();
  const measure = async (drag: boolean) =>
    page.evaluate(async (active) => {
      const source = document.querySelector('[role="treeitem"]')!;
      const box = document
        .querySelector("[data-workspace-file-drop]")!
        .getBoundingClientRect();
      const stamps: number[] = [];
      for (let i = 0; i <= 90; i++) {
        stamps.push(
          await new Promise<number>((resolve) =>
            requestAnimationFrame(resolve),
          ),
        );
        if (active)
          source.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              pointerId: 1,
              pointerType: "mouse",
              clientX: box.x + box.width / 2 + Math.sin(i / 8) * 145,
              clientY: box.y - 26 + Math.cos(i / 7) * 6,
            }),
          );
      }
      const gaps = stamps
        .slice(1)
        .map((v, i) => v - stamps[i]!)
        .sort((a, b) => a - b);
      return {
        median: gaps[45],
        p95: gaps[85],
        over33: gaps.filter((v) => v > 33.5).length,
      };
    }, drag);
  const idle = await measure(false);
  await startDrag(page);
  const moving = await measure(true);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  const during = await sample();
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  for (let i = 0; i < 10; i++) {
    await startDrag(page);
    await expect(box).toHaveAttribute("data-file-drag-over", "");
    await page.keyboard.press("Escape");
    await page.mouse.up();
  }
  await expect(
    page.locator(
      "[data-file-drag-preview],[data-file-fusion],[data-file-drag-over]",
    ),
  ).toHaveCount(0);
  const after = await sample();
  for (let i = 0; i < 10; i++) {
    await startDrag(page);
    await expect(box).toHaveAttribute("data-file-drag-over", "");
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
  }
  const repeated = await sample();
  await expect(
    page.getByRole("button", { name: "移除 sample.ts" }),
  ).toHaveCount(1);
  await expect(
    page.locator("[data-file-fusion],[data-file-drag-over]"),
  ).toHaveCount(0);
  console.log(
    "文件吸附采样",
    JSON.stringify({ idle, moving, before, during, after, repeated }),
  );
  await cdp.detach();
});

test("从右侧靠近时固定卡片大小，平行移动只移动预览，释放时命中最新位置", async ({
  page,
}) => {
  const box = page.locator("[data-workspace-file-drop]");
  await box.evaluate((node) => (node.style.maxWidth = "540px"));
  const { preview, card } = await startDrag(page);
  const rect = (await box.boundingBox())!;
  const x = Math.round(rect.x + rect.width + card.width / 2 + 10);
  const y = Math.round(rect.y + rect.height / 2);
  await page.mouse.move(x, y);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  await expect
    .poll(async () =>
      Math.round((await preview.boundingBox())!.x + card.width / 2),
    )
    .toBe(x);
  await page.mouse.move(rect.x + rect.width + 28, y);
  await expect(preview).toHaveCSS("box-shadow", "none");
  await page.screenshot({ path: test.info().outputPath("side.png") });
  await page.mouse.move(x, y);
  await expect
    .poll(async () =>
      Math.round((await preview.boundingBox())!.x + card.width / 2),
    )
    .toBe(x);
  // 加高输入框，确保平移期间局部画布不会触及上下圆角。
  await box.evaluate((node) => (node.style.minHeight = "240px"));
  const center = (await box.boundingBox())!;
  const midY = Math.round(center.y + center.height / 2);
  await page.mouse.move(x, midY);
  await expect
    .poll(async () =>
      Math.round((await preview.boundingBox())!.y + card.height / 2),
    )
    .toBe(midY);
  const writes = await preview.evaluate(
    async (node, { x, y }) => {
      const row = document.querySelector('[role="treeitem"]')!;
      let count = 0;
      const ctx = node.querySelector("canvas")!.getContext("2d")!;
      const paint = ctx.putImageData.bind(ctx);
      ctx.putImageData = new Proxy(paint, {
        apply(fn, receiver, args) {
          count++;
          Reflect.apply(fn, receiver, args);
        },
      });
      let scans = 0;
      const query = document.querySelectorAll.bind(document);
      document.querySelectorAll = function (selector: string) {
        if (selector.includes("data-workspace-file-drop")) scans++;
        return query(selector);
      };
      for (let i = 1; i <= 6; i++) {
        row.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            pointerId: 1,
            pointerType: "mouse",
            clientX: x,
            clientY: y + i,
          }),
        );
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      Reflect.deleteProperty(ctx, "putImageData");
      Reflect.deleteProperty(document, "querySelectorAll");
      return { count, scans };
    },
    { x, y: midY },
  );
  expect(writes).toEqual({ count: 0, scans: 0 });
  await page.mouse.up();
  await expect(
    page.getByRole("button", { name: "移除 sample.ts" }),
  ).toBeVisible();
});

test("history: first reference keeps the composer bottom fixed and expands smoothly", async ({
  page,
}) => {
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?file-references&fusion&slow-stat",
  );
  const { box } = await startDrag(page);
  await expect(box).toHaveAttribute("data-file-drag-over", "");
  const frames = await box.evaluateHandle((el) => {
    const log = document.querySelector<HTMLElement>("[data-session-messages]")!;
    const text = Array.from(log.querySelectorAll("p"))
      .reverse()
      .find(
        (n) =>
          n.getBoundingClientRect().bottom <=
          log.getBoundingClientRect().bottom,
      )!;
    const samples: number[][] = [];
    const tick = () => {
      const b = el.getBoundingClientRect();
      samples.push([
        b.top,
        b.bottom,
        log.getBoundingClientRect().bottom,
        log.scrollTop,
        text.getBoundingClientRect().top,
        el.querySelector("[data-composer-core]")!.getBoundingClientRect().top,
        document
          .querySelector("[data-file-drag-preview]")
          ?.getBoundingClientRect().top ?? 0,
      ]);
      if (document.querySelector("[data-file-drag-preview]"))
        requestAnimationFrame(tick);
    };
    tick();
    return samples;
  });
  await page.mouse.up();
  await expect(page.locator("[data-file-references]")).toBeVisible();
  await expect(page.locator("[data-file-drag-preview]")).toHaveCount(0);
  const values = await frames.jsonValue();

  const first = values[0]!,
    last = values.at(-1)!;
  expect(first[0]! - last[0]!).toBeGreaterThan(25);
  expect(last[3]! - first[3]!).toBeCloseTo(first[2]! - last[2]!, 0);
  for (const [i, v] of values.entries()) {
    expect(v[1]).toBe(first[1]);
    expect(v[5]).toBe(first[5]);
    if (!i) continue;
    const previous = values[i - 1]!;
    if (v[6]) expect(v[6]).toBeGreaterThanOrEqual(previous[6]!);
    expect(previous[4]! - v[4]!).toBeGreaterThanOrEqual(0);
    expect(previous[4]! - v[4]!).toBeLessThan(18);
    expect(previous[0]! - v[0]!).toBeGreaterThanOrEqual(0);
    expect(previous[0]! - v[0]!).toBeLessThan(18);
    expect(v[3]! - previous[3]!).toBeGreaterThanOrEqual(0);
    expect(v[3]! - previous[3]!).toBeLessThan(18);
  }
});

for (const mode of ["append", "duplicate", "failure"] as const) {
  test(
    "history: stable references, message and controls during " + mode,
    async ({ page }) => {
      await page.goto(
        "/tests/visual/sessionStatusOverlayFixture.html?file-references&fusion&slow-stat" +
          (mode === "failure" ? "&fail-stat" : ""),
      );
      if (mode !== "append")
        await page.evaluate(() =>
          document.documentElement.classList.add("theme-warm"),
        );
      const input = page.getByRole("textbox", { name: "消息输入框" });
      await input.fill("请看这几个文件");
      const names = [
        "a-very-long-file-name-without-spaces.pdf",
        "src",
        mode === "duplicate" ? "sample.ts" : "project.zip",
      ];
      for (const name of names) {
        await input.evaluate((element, name) => {
          const dataTransfer = new DataTransfer();
          dataTransfer.setData(
            "application/x-aaw-workspace-file",
            JSON.stringify({
              name,
              type: name === "src" ? "directory" : "file",
              path: `D:/status-overlay/${name}`,
            }),
          );
          element.dispatchEvent(
            new DragEvent("drop", {
              dataTransfer,
              bubbles: true,
              cancelable: true,
            }),
          );
        }, name);
        if (name !== names[2])
          await expect(
            page.getByRole("button", { name: `移除 ${name}` }),
          ).toBeVisible();
      }

      await expect(page.getByText("+1", { exact: true })).toBeVisible();
      const { box } = await startDrag(page);
      await expect(box).toHaveAttribute("data-file-drag-over", "");
      const frames = await box.evaluateHandle((el) => {
        const row = el.querySelector("[data-file-references]")!;
        const log = document.querySelector("[data-session-messages]")!;
        const text = Array.from(log.querySelectorAll("p"))
          .reverse()
          .find(
            (n) =>
              n.getBoundingClientRect().bottom <=
              log.getBoundingClientRect().bottom,
          )!;
        const send = el.querySelector<HTMLButtonElement>(
          "button[aria-label='\u53d1\u9001']",
        )!;
        const tracked = [
          el,
          row,
          text,
          ...el.querySelectorAll(
            "[data-composer-core], [data-composer-core] button, textarea",
          ),
        ];
        const samples: {
          disabled: boolean;
          rects: number[][];
          opacity: string;
          outline: string;
        }[] = [];
        const tick = () => {
          samples.push({
            disabled: send.disabled,
            rects: tracked.map((n) => {
              const b = n.getBoundingClientRect();
              return [b.x, b.y, b.width, b.height];
            }),
            opacity: getComputedStyle(send).opacity,
            outline: getComputedStyle(el).outlineStyle,
          });
          if (document.querySelector("[data-file-drag-preview]"))
            requestAnimationFrame(tick);
        };
        tick();
        return samples;
      });
      await page.mouse.up();
      if (mode === "failure")
        await expect(page.locator("body")).toHaveAttribute(
          "data-transfer-warning",
          /unavailable|\u4e0d\u53ef\u8bbf\u95ee/,
        );
      await expect(
        page.getByText(mode === "append" ? "+2" : "+1", { exact: true }),
      ).toBeVisible();
      await expect(page.locator("[data-file-drag-preview]")).toHaveCount(0);
      const values = await frames.jsonValue();
      expect(values.some((v) => v.disabled)).toBeTruthy();
      expect(values.at(-1)!.disabled).toBe(false);
      expect(new Set(values.map((v) => v.opacity))).toEqual(new Set(["1"]));
      expect(new Set(values.map((v) => v.outline))).toEqual(new Set(["none"]));
      expect(
        values.find(
          (v) => JSON.stringify(v.rects) !== JSON.stringify(values[0]!.rects),
        ),
      ).toBeUndefined();
      await expect(input).toHaveValue(/.+/);
    },
  );
}
