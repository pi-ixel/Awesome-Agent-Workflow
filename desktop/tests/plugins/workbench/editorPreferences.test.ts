import { expect, it } from "vitest";
import { createEditorPreferences } from "../../../src/plugins/workbench/appearance/editorPreferences.ts";
import { createConfigurationScope } from "../../../src/plugins/configuration/storage/records.ts";
import { formatRemoteProjectPath } from "../../../src/shared/panelPaths.ts";

it("自动保存偏好按 SSH 项目隔离，类型换行覆盖全局，重启及重置保持语义", () => {
  let data: string | null = null;
  const make = () =>
    createEditorPreferences(
      createConfigurationScope(
        {
          getItem: () => data,
          setItem: (_, next) => {
            data = next;
          },
        },
        "settings",
      ),
    );
  const owner = make();
  const service = owner.service;
  const a = formatRemoteProjectPath("a", "/root");
  const b = formatRemoteProjectPath("b", "/root");
  expect(service.read()).toMatchObject({
    editorContext: true,
    autoSave: true,
    autoSaveDelayMs: 3000,
    fontSize: 14,
    tabSize: 4,
  });
  expect(service.read(a)).toMatchObject({ autoSave: false, saveOnBlur: false });
  expect(service.read(a)).toBe(service.read(a));
  service.update({ editorContext: false, autoSave: false, autoSaveDelayMs: 5000, tabSize: 2 });
  service.setSoftWrap("Java", false);
  service.setRemoteAutoSave(a, true);
  owner.dispose();
  const restored = make();
  const s = restored.service;
  expect(s.read().editorContext).toBe(false);
  expect(s.read("D:/project", "java")).toMatchObject({
    autoSave: false,
    saveOnBlur: false,
    softWrap: false,
    tabSize: 2,
  });
  expect(s.read(a, "rs")).toMatchObject({
    autoSave: true,
    remoteAutoSave: true,
    autoSaveDelayMs: 5000,
    softWrap: true,
  });
  expect(s.read(b).autoSave).toBe(false);
  s.reset();
  expect(s.read().editorContext).toBe(true);
  expect(s.read(a).autoSave).toBe(false);
  expect(s.read("D:/project", "java")).toMatchObject({
    autoSave: true,
    softWrap: true,
  });
  restored.dispose();
});

it("文档注释默认为源码，只持久化全局模式，重开和恢复默认设置一致", () => {
  let data: string | null = null;
  const make = () =>
    createEditorPreferences(
      createConfigurationScope(
        {
          getItem: () => data,
          setItem: (_, next) => {
            data = next;
          },
        },
        "settings",
      ),
    );
  const owner = make();
  expect(owner.service.read().renderJavaDocs).toBe(false);
  owner.service.update({ renderJavaDocs: true });
  owner.dispose();
  const restored = make();
  expect(restored.service.read().renderJavaDocs).toBe(true);
  restored.service.reset();
  expect(restored.service.read().renderJavaDocs).toBe(false);
  restored.dispose();
});
