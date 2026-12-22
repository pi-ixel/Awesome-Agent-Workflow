import { chromium, type FullConfig } from "@playwright/test";

/**
 * 开跑前先让 Vite 编译好引用模块最多的两页，其余页面大多复用它们的模块。
 * 否则最先开始的几个用例同时等首次编译，会超时失败。
 */
export default async function warmup(config: FullConfig) {
  const use = config.projects[0]?.use;
  const browser = await chromium.launch({ channel: use?.channel });
  const page = await browser.newPage({ baseURL: use?.baseURL });
  for (const name of ["fixture.html", "uiScaleFixture.html"])
    // 预热失败不拦测试：真有问题的页面由对应用例报出来。
    await page
      .goto(`/tests/visual/${name}`, { timeout: 60_000 })
      .catch(() => {});
  await browser.close();
}
