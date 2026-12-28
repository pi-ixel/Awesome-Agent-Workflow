import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { createDemoHost, isTauriEnv } from "../../src/plugins/host/adapters/host.ts";
import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";
import { NativePanelService } from "../../src/plugins/host/filesystem/panelService.ts";

// Only the OS boundaries use synthetic data. Mount the application via its normal entry.
if (isTauriEnv()) throw new Error("Browser fixture only");
const root = "D:/P0-workspace";
const entries = ["SysUserMapper.java", "Other.java"].map((name) => ({
  path: root + "/" + name,
  name,
  directory: false,
  symlink: false,
}));
const source = [
  "package example;",
  "public interface SysUserMapper {",
  ...Array.from({ length: 120 }, (_, i) => "    String find" + i + "(); // 用户" + i),
  "}",
].join("\n");
dialogHost.pickDirectory = () => Promise.resolve(root);
Object.assign(NativePanelService.prototype, {
  directory: () => Promise.resolve({ entries, truncated: false }),
  stat: (path: string) => Promise.resolve(entries.find((x) => x.path === path)),
  watch: () => Promise.resolve(() => {}),
  preview: (path: string) => Promise.resolve({
    kind: "text",
    content: path.endsWith('/Other.java') ? [
      "class Other {}",
      "interface Service {",
      "    /** 查询用户",
      "     * @param user 用户信息",
      "     * @return 用户列表",
      "     */",
      "    String find(String user);",
      "}",
    ].join("\n") : source,
    mime: "text/plain",
    bytes: new TextEncoder().encode(source).length,
  }),
});
startDesktopRuntime(undefined, installDesktopWorkbench, {
  createHostBackend: createDemoHost,
  appearanceRoot: document.documentElement,
});
await import("../../src/bootstrap/appMain.tsx");
