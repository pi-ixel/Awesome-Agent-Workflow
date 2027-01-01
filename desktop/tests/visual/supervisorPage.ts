/** Supervisor 几份界面用例共用的：打开页面、找到各块、看有没有撑出去。 */
import type { Page } from "@playwright/test";

/** 设了 SUPERVISOR_SHOTS 时把各状态截图存到这个目录，供人工评审。 */
const shots = process.env.SUPERVISOR_SHOTS;
export const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
};
export const url = (query: string) =>
  `/tests/visual/supervisorFixture.html?${query}`;
export const sidebar = (page: Page) =>
  page.getByRole("region", { name: "Supervisor", exact: true });
/** 应用顶栏：页面的标题和操作都在这里。 */
export const titleBar = (page: Page) => page.getByTestId("workspace-header");
export const inbox = (page: Page) =>
  page.getByRole("region", { name: "汇报箱", exact: true });
export const progress = (page: Page) =>
  page.getByRole("complementary").getByRole("region", { name: "进展" });
export const settingsTabs = (page: Page) =>
  page.getByRole("tablist", { name: "设置分类" });
export const openTab = (page: Page, name: string) =>
  settingsTabs(page).getByRole("tab", { name, exact: true }).click();
/** 正在写的新建 Bot 的稿子。 */
export const planCard = (page: Page) =>
  page.getByRole("region", { name: /的稿子$/ });
export const fits = async (page: Page) =>
  page.evaluate(() => {
    const wide = [
      ...document.querySelectorAll(
        "aside, main, aside li, main li, main header > div, main [role=group], [aria-label=汇报箱]",
      ),
    ]
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .filter((element) => getComputedStyle(element).overflowX !== "auto");
    return {
      page: document.documentElement.scrollWidth - window.innerWidth,
      wide: wide.map((element) => element.textContent?.slice(0, 40)),
    };
  });
/** 汇报箱里写着这些字的一张卡片，收着的先展开。 */
export const openCard = async (page: Page, hasText: string) => {
  const card = inbox(page).locator("article").filter({ hasText });
  const folded = card.locator('[aria-expanded="false"]').first();
  if ((await card.locator("h4").count()) === 0) await folded.click();
  return card;
};
