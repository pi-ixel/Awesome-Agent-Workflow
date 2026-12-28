import { Context } from "cordis";
import { installDesktopFoundation } from "../../../src/bootstrap/foundation.ts";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import * as workbenchPlugin from "../../../src/plugins/workbench/index.ts";
import { WorkbenchContext } from "../../../src/plugins/workbench/ui/bindings/react.ts";
import { EditorSettings } from "../../../src/plugins/workbench/ui/EditorSettings.tsx";
import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
it("代码字体默认显示易读名称，切换和自定义保留完整回退列表", async () => {
  const user = userEvent.setup();
  const context = new Context();
  try {
    await installDesktopFoundation(context);
    await context.plugin(workbenchPlugin, {
      appearanceRoot: document.documentElement,
    });
    await workbenchPlugin.installWorkbench(context);
    const wb = context.workbench;
    wb.editorPreferences!.enable("font");
    const mount = () =>
      render(
        <WorkbenchContext.Provider value={wb}>
          <EditorSettings />
        </WorkbenchContext.Provider>,
      );
    const ui = mount();
    const picker = screen.getByRole("combobox", { name: "代码字体" });
    expect(picker).toHaveTextContent("Consolas（默认）");
    expect(screen.queryByLabelText("自定义代码字体")).toBeNull();
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: "JetBrains Mono" }));
    const sample = screen.getByText("const sum = (a, b) => a + b;");
    expect(sample.style.fontFamily).toContain("JetBrains Mono Variable");
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: "自定义" }));
    const field = screen.getByRole("textbox", { name: "自定义代码字体" });
    await user.clear(field);
    await user.type(field, "Fira Code, Consolas, monospace{Enter}");
    expect(wb.editorPreferences!.read().fontFamily).toBe(
      "Fira Code, Consolas, monospace",
    );
    const changed = screen.getByLabelText("自定义代码字体");
    await user.clear(changed);
    await user.paste("Source Code Pro,\nConsolas, monospace\n");
    await user.tab();
    ui.unmount();
    const next = mount();
    expect(screen.getByLabelText("自定义代码字体")).toHaveValue(
      "Source Code Pro, Consolas, monospace",
    );
    await user.click(screen.getByRole("combobox", { name: "代码字体" }));
    await user.click(screen.getByRole("option", { name: "Consolas（默认）" }));
    expect(screen.queryByLabelText("自定义代码字体")).toBeNull();
    expect(wb.editorPreferences!.read().fontFamily).toContain("Cascadia Mono");
    next.unmount();
  } finally {
    await context.fiber.dispose();
    localStorage.removeItem(desktopSettingsKey);
  }
});
