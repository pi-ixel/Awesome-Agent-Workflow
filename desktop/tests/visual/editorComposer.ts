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
const content = "package example;\npublic interface SysUserMapper {\n    void findFirst();\n    void findNext();\n}";
dialogHost.pickDirectory = () => Promise.resolve(root);
Object.assign(NativePanelService.prototype, {
  directory: () => Promise.resolve({ entries: [file], truncated: false }),
  stat: () => Promise.resolve(file),
  watch: () => Promise.resolve(() => {}),
  preview: () => Promise.resolve({ kind: "text", content, mime: "text/plain", bytes: content.length }),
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
    host.scriptCommand("icode", ["--version"], { code: 0, stdout: "1.0.0", stderr: "" });
    return host;
  },
  appearanceRoot: document.documentElement,
  suppressNativeContextMenu: true,
});
await import("../../src/bootstrap/appMain.tsx");
