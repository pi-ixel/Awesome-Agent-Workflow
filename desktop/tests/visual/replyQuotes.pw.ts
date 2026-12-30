import { expect, test, type Page } from "@playwright/test";

/** 设了 REPLY_QUOTE_SHOTS 时把各状态截图存到这个目录，供人工评审。 */
const shots = process.env.REPLY_QUOTE_SHOTS;
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const open = (page: Page, query = "") =>
  page.goto(`/tests/visual/replyQuotesFixture.html?${query}`);
const item = (page: Page, id: string) => page.locator(`[data-item-id="${id}"]`);
const cite = (page: Page) => page.getByRole("button", { name: "引用到输入框" });
const editor = (page: Page) => page.getByRole("dialog", { name: "回复引用" });
const chips = (page: Page) => page.getByRole("group", { name: "回复引用" });
const input = (page: Page) => page.getByRole("textbox", { name: "消息输入框" });

/** 真实拖选：从一段文字的开头拖到另一段的结尾，返回松手位置。 */
async function drag(page: Page, id: string, from: string, to: string) {
  const points = await item(page, id).evaluate(
    (root, [first, last]) => {
      const find = (text: string, atEnd: boolean) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          const at = node.data.indexOf(text);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, atEnd ? at + text.length - 1 : at);
          range.setEnd(node, atEnd ? at + text.length : at + 1);
          const box = range.getBoundingClientRect();
          return {
            x: atEnd ? box.right - 1 : box.left + 1,
            y: box.top + box.height / 2,
          };
        }
        throw new Error(`没有找到「${text}」`);
      };
      // 已有选区时按下鼠标会变成拖拽文字。
      window.getSelection()?.removeAllRanges();
      return { start: find(first!, false), end: find(last!, true) };
    },
    [from, to],
  );
  await page.mouse.move(points.start.x, points.start.y);
  await page.mouse.down();
  await page.mouse.move(points.end.x, points.end.y, { steps: 8 });
  await page.mouse.up();
  return points.end;
}
const marked = (page: Page) =>
  page.evaluate(() =>
    [...(CSS.highlights.get("reply-quote") ?? [])]
      .map((range) => (range as Range).toString())
      .join(""),
  );
/** 反复读取直到连续两次相同，返回停稳后的值。 */
async function settled(read: () => Promise<number>) {
  let last = NaN;
  await expect
    .poll(
      async () => {
        const previous = last;
        last = await read();
        return last === previous;
      },
      { intervals: [250] },
    )
    .toBe(true);
  return last;
}
const sent = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.sent ?? "");

test("拖选回复后就近引用，写意见、发送，再从气泡跳回原文", async ({ page }) => {
  await open(page);
  const release = await drag(page, "last", "登录模块", "需要改");
  const box = (await cite(page).boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - release.x)).toBeLessThan(6);
  expect(box.y - release.y).toBeGreaterThan(0);
  expect(box.y - release.y).toBeLessThan(40);
  await shoot(page, "1-选中");

  await cite(page).click();
  await expect(editor(page).getByRole("textbox")).toBeFocused();
  expect(await marked(page)).toBe("登录模块的重试逻辑需要改");
  await page.keyboard.type("具体改成几次？");
  await shoot(page, "2-写意见");
  await page.keyboard.press("Enter");
  await expect(editor(page)).toBeHidden();
  await expect(chips(page)).toContainText("登录模块的重试逻辑需要改");
  await expect(chips(page)).toContainText("具体改成几次？");
  await expect(input(page)).toBeFocused();
  expect(await marked(page)).toBe("");

  await page.keyboard.type("先别动别的模块");
  await shoot(page, "3-输入框");
  await page.keyboard.press("Enter");
  await expect(chips(page)).toBeHidden();
  expect(await sent(page)).toMatch(
    /^先别动别的模块\n\n\[AAW 回复引用：[\s\S]*"quote": "登录模块的重试逻辑需要改"[\s\S]*"comment": "具体改成几次？"/,
  );
  const bubble = page.locator("[data-user-message-bubble]").last();
  await expect(bubble).toContainText("具体改成几次？");
  await expect(bubble).toContainText("先别动别的模块");
  await expect(bubble).not.toContainText("AAW 回复引用");
  await shoot(page, "4-已发送");
  await bubble.getByRole("button", { name: /回到原文/ }).click();
  await expect.poll(() => marked(page)).toBe("登录模块的重试逻辑需要改");
});

test("引用很早的回复，重新打开后也能准确跳回，发送后回到底部", async ({
  page,
}) => {
  await open(page, "rounds=100");
  const messages = page.getByRole("log", { name: "消息流" });
  // 用滚轮往上翻到最早的回复。
  await messages.hover();
  await expect(async () => {
    await page.mouse.wheel(0, -20_000);
    await expect(item(page, "plan")).toBeInViewport({ timeout: 200 });
  }).toPass();
  const top = (id: string) =>
    item(page, id).evaluate((node) => node.getBoundingClientRect().top);
  await drag(page, "plan", "秒，超过后", "返回缓存结果");
  const before = await top("plan");
  await cite(page).click();
  await page.keyboard.press("Enter");
  await expect(chips(page)).toBeVisible();
  // 输入框变高不能带走正在看的内容。
  expect(Math.abs((await top("plan")) - before)).toBeLessThan(2);

  // 中间的一条：途中的代码块逐个排版，最终仍要停在原文上。
  await item(page, "reply-9").evaluate((node) =>
    node.scrollIntoView({ block: "start" }),
  );
  await settled(() => top("reply-9"));
  await drag(page, "reply-9", "没有发现", "的依赖");
  await cite(page).click();
  await page.keyboard.press("Enter");

  // 重新打开时只挂载了最近的消息。
  await page.reload();
  await expect(item(page, "last")).toBeInViewport();
  await expect(item(page, "plan")).toHaveCount(0);
  const position = () =>
    messages.evaluate((node) => {
      const [range] = CSS.highlights.get("reply-quote") ?? [];
      if (!range) return -1;
      const view = node.getBoundingClientRect();
      const box = (range as Range).getBoundingClientRect();
      return (box.top - view.top) / view.height;
    });
  for (const [index, text] of [
    [1, "没有发现未使用的依赖"],
    [0, "秒，超过后直接返回缓存结果"],
  ] as const) {
    await chips(page)
      .getByRole("button", { name: /回到原文/ })
      .nth(index)
      .click();
    await expect.poll(() => marked(page)).toBe(text);
    // 滚动途中也会经过正确的位置，停稳再量。
    const last = await settled(position);
    expect(last).toBeGreaterThan(0.2);
    expect(last).toBeLessThan(0.6);
    expect(await marked(page)).toBe(text);
    await shoot(page, `5-跳回原文-${index}`);
  }
  await expect.poll(() => marked(page), { timeout: 6000 }).toBe("");
  // 停在旧回复上发送，回到底部看自己的消息和回答。
  await expect(item(page, "last")).not.toBeInViewport();
  await input(page).click();
  await page.keyboard.press("Enter");
  await expect(
    page.locator("[data-user-message-bubble]").last(),
  ).toBeInViewport();
  await expect(page.getByRole("button", { name: "回到底部" })).toBeHidden();
});

test("跨段选中表格、公式和代码，引用里是可读的文字", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1100 });
  await open(page, "rounds=0");
  await drag(page, "plan", "建议分两步改", "就不要走缓存");
  await cite(page).click();
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("Enter");
  const raw = await sent(page);
  const { quotes } = JSON.parse(raw.slice(raw.indexOf("{"))) as {
    quotes: { quote: string }[];
  };
  expect(quotes[0]!.quote).toBe(
    [
      "建议分两步改：",
      "把 retryCount 从 3 改成 2，并在两次之间等待。",
      "超时上限改成 5 秒，超过后直接返回缓存结果。",
      "等待时间按 $t = 2^n$ 计算，避免同时重试。",
      "参数 | 现在 | 建议",
      "重试次数 | 3 | 2",
      "超时 | 30 秒 | 5 秒",
      "const delay = 2 ** attempt;",
      "await wait(delay);",
      "返回缓存结果会让用户看到最多一分钟前的数据，如果登录状态要求实时，就不要走缓存",
    ].join("\n"),
  );
  await shoot(page, "6-长引用");
});

test("只看结论时，跳回会展开收起的过程", async ({ page }) => {
  await open(page, "rounds=0&conclusion");
  const process = page.getByRole("button", { name: /已工作|已处理/ }).first();
  // 像真人一样滚上去：click 自带的滚动可能被当成排版补偿，展开后又贴回底部。
  await page.mouse.move(640, 200);
  await page.mouse.wheel(0, -20_000);
  await expect(process).toBeInViewport({ ratio: 1 });
  await process.click();
  await drag(page, "note", "旧版在超时后", "重试三次");
  await cite(page).click();
  await page.keyboard.press("Enter");
  await process.click();
  await expect(item(page, "note")).toHaveCount(0);
  await chips(page)
    .getByRole("button", { name: /回到原文/ })
    .click();
  await expect.poll(() => marked(page)).toBe("旧版在超时后会立刻重试三次");
  // 展开后仍能自己收起。
  await process.click();
  await expect(item(page, "note")).toHaveCount(0);
});

test("点到别处就收下，Esc 才放弃；意见可改，引用可去掉", async ({ page }) => {
  await open(page);
  await drag(page, "last", "登录模块", "需要改");
  await cite(page).click();
  await page.keyboard.type("先写到这");
  await input(page).click();
  await expect(chips(page)).toContainText("先写到这");

  await drag(page, "last", "其余模块", "保持不变");
  await cite(page).click();
  await page.keyboard.press("Escape");
  await expect(editor(page)).toBeHidden();
  await expect(chips(page)).not.toContainText("其余模块");

  await chips(page).getByRole("button", { name: "修改意见" }).click();
  await editor(page).getByRole("textbox").fill("改成两次");
  await shoot(page, "7-改意见");
  await page.keyboard.press("Enter");
  await expect(chips(page)).toContainText("改成两次");

  // 草稿跟着会话保存，重新打开还在。
  await page.reload();
  await expect(chips(page)).toContainText("改成两次");
  await chips(page).getByRole("button", { name: "去掉这条引用" }).click();
  await expect(chips(page)).toBeHidden();
});

test("只有回复正文能引用，选区消失后按钮随之消失", async ({ page }) => {
  await open(page, "rounds=0");
  await drag(page, "user-last", "都查完", "了吗");
  await expect(cite(page)).toBeHidden();
  // 横跨两条回复时说不清引用的是哪条。
  await item(page, "plan").evaluate((first) => {
    const last = document.querySelector('[data-item-id="last"]')!;
    window
      .getSelection()!
      .setBaseAndExtent(first, 0, last, last.childNodes.length);
    first.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Shift", bubbles: true }),
    );
  });
  await expect(cite(page)).toBeHidden();

  await drag(page, "last", "登录模块", "需要改");
  await expect(cite(page)).toBeVisible();
  await page.mouse.click(5, 300);
  await expect(cite(page)).toBeHidden();
  // 双击选词没有拖动，放在选区上方。
  await item(page, "last")
    .getByText("都查完了")
    .dblclick({
      position: { x: 20, y: 10 },
    });
  await expect(cite(page)).toBeVisible();
});

test("选区过长时说明上限，不能引用", async ({ page }) => {
  await open(page, "rounds=0&long");
  await item(page, "last").evaluate((root) => {
    window.getSelection()!.selectAllChildren(root);
    root.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Shift", bubbles: true }),
    );
  });
  await expect(
    page.getByRole("button", { name: /选区过长，最多引用 10000 字/ }),
  ).toBeDisabled();
});

for (const [theme, width, size] of [
  ["dark", 1280, 14],
  ["warm", 420, 20],
] as const)
  test(`${theme} ${width}px ${size}px：多条引用不溢出输入框`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, `rounds=1&theme=${theme}`);
    await page.evaluate(
      (value) =>
        document.documentElement.style.setProperty(
          "--ui-font-size",
          `${value}px`,
        ),
      size,
    );
    for (const [from, to, comment] of [
      ["登录模块", "需要改", "具体改成几次，两次之间要等多久才合适？"],
      ["其余模块", "保持不变", ""],
    ] as const) {
      await drag(page, "last", from, to);
      await shoot(page, `8-${theme}-${width}-选中-${from}`);
      await cite(page).click();
      if (comment) await page.keyboard.type(comment);
      await shoot(page, `8-${theme}-${width}-意见-${from}`);
      await page.keyboard.press("Enter");
    }
    await expect(
      chips(page).getByRole("button", { name: /回到原文/ }),
    ).toHaveCount(2);
    expect(
      await chips(page).evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(0);
    await shoot(page, `8-${theme}-${width}-输入框`);
    await input(page).click();
    await page.keyboard.press("Enter");
    await expect(chips(page)).toBeHidden();
    await shoot(page, `8-${theme}-${width}-已发送`);
  });
