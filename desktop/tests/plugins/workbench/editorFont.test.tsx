import { Context } from "cordis";
import { installDesktopFoundation } from "../../../src/bootstrap/foundation.ts";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import * as workbenchPlugin from "../../../src/plugins/workbench/index.ts";
import { WorkbenchContext } from "../../../src/plugins/workbench/ui/bindings/react.ts";
import { CodeDisplaySettings } from "../../../src/plugins/workbench/ui/EditorSettings.tsx";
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
          <CodeDisplaySettings />
        </WorkbenchContext.Provider>,
      );
    const ui = mount();
    const picker = screen.getByRole("combobox", { name: "代码字体" });
    expect(picker).toHaveTextContent("Consolas（默认）");
    expect(screen.queryByLabelText("自定义代码字体")).toBeNull();
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: "JetBrains Mono" }));
    const sample = screen.getByLabelText("代码字体预览");
    expect(sample).toHaveTextContent("0 O 1 l I");
    expect(sample.querySelector(".hljs-keyword")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "增大代码字号" }));
    expect(sample.style.fontSize).toBe("15px");
    await user.click(screen.getByRole("button", { name: "减小代码字号" }));
    const size = screen.getByRole("spinbutton", { name: "代码字号（px）" });
    expect(size).toHaveValue(14);
    await user.clear(size);
    await user.type(size, "20");
    expect(sample.style.fontSize).toBe("20px");
    await user.keyboard("{Enter}");
    expect(wb.editorPreferences!.read().fontSize).toBe(20);
    for (const [value, label] of [
      ["8", "减小代码字号"],
      ["72", "增大代码字号"],
    ] as const) {
      const input = screen.getByRole("spinbutton", { name: "代码字号（px）" });
      await user.clear(input);
      await user.type(input, value);
      expect(screen.getByRole("button", { name: label })).toBeDisabled();
      await user.keyboard("{Enter}");
      expect(screen.getByRole("button", { name: label })).toBeDisabled();
      expect(sample.style.fontSize).toBe(value + "px");
    }
    const max = screen.getByRole("spinbutton", { name: "代码字号（px）" });
    await user.clear(max);
    await user.type(max, "16");
    await user.click(screen.getByRole("button", { name: "增大代码字号" }));
    expect(wb.editorPreferences!.read().fontSize).toBe(17);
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
