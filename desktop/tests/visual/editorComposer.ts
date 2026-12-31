import { Context } from "cordis";
import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { createDemoHost, isTauriEnv } from "../../src/plugins/host/adapters/host.ts";
import type { HostService } from "../../src/plugins/host/service.ts";
import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";
import { NativePanelService } from "../../src/plugins/host/filesystem/panelService.ts";
import { createComposerAgent } from "./editorFakeAgent.ts";

if (isTauriEnv()) throw new Error("Browser fixture only");
const root = "D:/P0-workspace";
const path = root + "/SysUserMapper.java";
const file = { name: "SysUserMapper.java", path, directory: false, symlink: false };
const guide = { ...file, name: "Guide.md", path: root + "/Guide.md" };
const secondary = "D:/Hadoop";
const linked = { ...guide, path: secondary + "/Guide.md" };
const guideText = Array.from({ length: 96 }, (_, i) =>
  "第 " + (i + 1) + " 段 " + "阅读位置应该跟随段落，右栏宽度改变后文字会重新换行。".repeat(4),
).join("\n\n");
const content = "package example;\npublic interface SysUserMapper {\n    void findFirst();\n    void findNext();\n}";
let picked = false;
dialogHost.pickDirectory = () => {
  const folder = picked && location.search === "?linked" ? secondary : root;
  picked = true;
  return Promise.resolve(folder);
};
Object.assign(NativePanelService.prototype, {
  directory: (dir: string) => Promise.resolve({
    entries: dir === secondary ? [linked] : location.search === "?reading" ? [file, guide] : [file],
    truncated: false,
  }),
  stat: (name: string) => Promise.resolve(name === linked.path ? linked : name === guide.path ? guide : file),
  watch: () => Promise.resolve(() => {}),
  preview: (name: string) => {
    const text = name === guide.path || name === linked.path ? guideText : content;
    return Promise.resolve({ kind: "text", content: text, mime: "text/plain", bytes: text.length });
  },
});

// Only the isolated filesystem and Agent transport are simulated. Restore the
// Cordis mixin as soon as the Host has been registered, before other plugins run.
let checkedOnOpen = false;

Context.prototype.provide = function (this: Context, name: string, service: unknown) {
  if (name === "host") {
    Reflect.deleteProperty(Context.prototype, "provide");
    const host = service as HostService;
    Object.assign(host, { openDevelopmentAcpTransport: () => Promise.resolve(createComposerAgent()) });
    Object.assign(host.files, {
      editorExclusions(project: string, filePath: string) {
        if (filePath === linked.path || filePath === guide.path) return Promise.resolve([]);
        if (project !== root || filePath !== path) throw new Error("Out of fixture");
        const blocked = checkedOnOpen && location.search === "?reject";
        checkedOnOpen = true;
        return Promise.resolve(blocked
          ? [{ file: ".aiignore", directory: "", content: "SysUserMapper.java" }] : []);
      },
    });
  }
  return this.reflect.provide(name, service);
};
startDesktopRuntime(undefined, installDesktopWorkbench, {
  createHostBackend() {
    const host = createDemoHost();
    host.addDir(root);
    if (location.search === "?linked") host.addDir(secondary);
    host.scriptCommand("icode", ["--version"], { code: 0, stdout: "1.0.0", stderr: "" });
    return host;
  },
  appearanceRoot: document.documentElement,
  suppressNativeContextMenu: true,
});
await import("../../src/bootstrap/appMain.tsx");
