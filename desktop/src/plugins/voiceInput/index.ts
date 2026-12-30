import {
  observeVoiceEnabled,
  resetVoicePreferences,
} from "./ui/preferences.ts";
import type { Context } from "cordis";
import { createElement } from "react";
import { registerComposerAction } from "../../contracts/composer/action.ts";
import { MicIcon } from "../../shared/ui/icons.tsx";
import { Settings } from "./ui/Settings.tsx";
import { Dictation } from "./ui/Dictation.tsx";
export const name = "voiceInput";
export const inject = ["host", "workbench", "project"];
export function apply(ctx: Context) {
  const host = ctx.host.voice;
  if (!host) return;
  ctx.provide(name, { ...host });
  ctx.effect(() =>
    observeVoiceEnabled((enabled) => {
      void host.resources?.(enabled ? "enable" : "disable").catch(() => {});
    }),
  );
  ctx.effect(() =>
    ctx.workbench.register("settingsReset", {
      id: name,
      label: "语音输入（保留自定义词典）",
      reset: resetVoicePreferences,
    }),
  );
  ctx.effect(
    () =>
      registerComposerAction(({ field }) =>
        createElement(Dictation, {
          field,
          host,
          settings: () =>
            ctx.workbench.navigation.getState().openSettingsTab(name),
        }),
      ),
    "voiceInput:resources",
  );
  ctx.effect(() =>
    ctx.workbench.register("settings", {
      id: name,
      group: "basic",
      layoutClass: "flex flex-col gap-5",
      label: "语音输入",
      Icon: MicIcon,
      View: () =>
        createElement(Settings, {
          host,
          project:
            ctx.project.projects.workspace.getState().activePath ?? undefined,
        }),
    }),
  );
}
