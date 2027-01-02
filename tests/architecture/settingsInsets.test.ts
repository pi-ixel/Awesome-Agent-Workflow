import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import {
  agentService,
  renderSettingsPage,
  setupSettingsRuntime,
} from "../helpers/settingsPageFixture.tsx";

// 只看页签内部。弹窗外框的留白、输入框自身的文字内距都不能代替配置行留白。
function fieldsWithInvalidInset(panel: Element) {
  const fields = panel.querySelectorAll<HTMLElement>(
    '[data-setting-row] > :first-child, input:not([type="hidden"]), select, textarea, [role="switch"], [role="combobox"], [role="radio"], [role="radiogroup"], [role="slider"], [aria-pressed]',
  );
  return Array.from(fields).filter((field) => {
    // 列表项（如左侧的 Agent 列表）是导航，不是配置行。
    if (field.closest("li")) return false;
    let insetCount = 0;
    for (
      let parent = field.parentElement;
      parent && parent !== panel;
      parent = parent.parentElement
    ) {
      if (parent.matches(".px-4, .p-4")) insetCount++;
    }
    return insetCount !== 1;
  });
}

it("每个已注册设置页签的配置控件都有与当前版本一致的行内距", async ({
  onTestFinished,
}) => {
  await setupSettingsRuntime(onTestFinished);
  await renderSettingsPage();
  const user = userEvent.setup();
  act(() => agentService.select("codeagent"));
  const tabs = within(
    screen.getByRole("tablist", { name: "设置页签" }),
  ).getAllByRole("tab");
  for (const tab of tabs) {
    await user.click(tab);
    const panel = screen.getByRole("tabpanel", { name: tab.textContent });
    const invalid = fieldsWithInvalidInset(panel).map(
      (field) =>
        field.getAttribute("aria-label") ||
        field.id ||
        field.outerHTML.slice(0, 100),
    );
    expect(invalid, tab.textContent).toEqual([]);
  }
}, 30_000);

it("能区分贴边、单层和重复内距，排除控件自身与外层弹窗", () => {
  const shell = document.createElement("div");
  shell.className = "px-4";
  shell.innerHTML =
    '<section><div><input id="flush" class="px-4"></div><div class="px-4"><input><div class="p-4"><input id="nested"></div></div></section>';
  expect(fieldsWithInvalidInset(shell.firstElementChild!)).toEqual([
    shell.querySelector("#flush"),
    shell.querySelector("#nested"),
  ]);
});
