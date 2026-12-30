import type { Context } from "cordis";
import { KeyboardIcon } from "../../../shared/ui/icons.tsx";
import SettingsPage from "./SettingsPage.tsx";
import { editorSettings, workbenchSettings } from "./settingsContributions.tsx";

export const name = "workbench-ui";
export const inject = ["workbench"];

export function apply(ctx: Context): void {
  const { workbench } = ctx;
  ctx.effect(() =>
    workbench.register("pages", { id: "settings", View: SettingsPage }),
  );
  const editor = workbench.editorPreferences;
  if (editor)
    ctx.effect(() => {
      let release: (() => void) | undefined;
      function refresh() {
        if (!editor?.supports()) {
          release?.();
          release = undefined;
          return;
        }
        if (release) return;
        const removeTab = workbench.register("settings", editorSettings);
        const removeReset = workbench.register("settingsReset", {
          id: "editor",
          label: editorSettings.label,
          reset: editor.reset,
        });
        release = () => {
          removeReset();
          removeTab();
        };
      }
      refresh();
      const unsubscribe = editor.subscribe(refresh);
      return () => {
        unsubscribe();
        release?.();
      };
    });
  const shortcuts = workbench.shortcuts;
  if (shortcuts) {
    ctx.effect(() =>
      shortcuts.enable(
        "global.shortcuts",
        "global.settings",
        "global.toggleSidebar",
      ),
    );
    ctx.effect(() =>
      shortcuts.bind("global.settings", (event) => {
        if (!event.repeat)
          workbench.navigation.getState().openSettingsTab("general");
        return true;
      }),
    );
    ctx.effect(() =>
      shortcuts.bind("global.toggleSidebar", (event) => {
        if (!event.repeat)
          workbench.navigation.getState().toggleSidebarCollapsed();
        return true;
      }),
    );
    ctx.effect(() =>
      shortcuts.bind("global.shortcuts", () => {
        shortcuts.open();
        return true;
      }),
    );
    ctx.effect(() =>
      workbench.register("helpItems", {
        id: "shortcuts",
        label: "快捷键",
        Icon: KeyboardIcon,
        run: () => shortcuts.open(),
      }),
    );
    ctx.effect(() =>
      workbench.register("settingsReset", {
        id: "shortcuts",
        label: "快捷键",
        reset: shortcuts.reset,
      }),
    );
  }
  for (const settings of workbenchSettings)
    ctx.effect(() => workbench.register("settings", settings));
}
