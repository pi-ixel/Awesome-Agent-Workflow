import { beforeEach, describe, expect, it } from "vitest";
import {
  discoverExecutable,
  forgetDiscoveredExecutables,
  prepareCliLaunch,
  type CliExecutable,
} from "../../../src/plugins/agents/launch/cliExecutable.ts";
import type { HostDiscoveryCommands } from "../../../src/plugins/host/types.ts";
import { cliAgentSettings } from "../../../src/plugins/agents/configuration/cliAgentSettings.ts";
import type { AgentSettingsData } from "../../../src/plugins/agents/configuration/types.ts";

const HOME = "C:\\Users\\me";
const STORE = "C:\\Program Files\\WindowsApps\\Vendor.Tool_1.0_x64";

const tool: CliExecutable = {
  command: "tool",
  label: "Tool",
  knownLocations: [
    { from: "桌面版", appxPackage: "Vendor.Tool", file: "app/tool.exe" },
    { from: "用户目录", home: "AppData/Local/Tool/bin/*/tool.exe" },
  ],
};

/** 本机现场：哪些文件在、各自的版本、PATH 上有什么、目录里有哪些子目录。 */
function machine(options: {
  readonly path?: string;
  readonly files?: Readonly<Record<string, string | null>>;
  readonly dirs?: Record<string, readonly string[]>;
  readonly store?: boolean;
  readonly withHome?: boolean;
}) {
  const files = { ...options.files };
  const dirs = { ...options.dirs };
  const versionRuns: string[] = [];
  const result = (code: number, stdout = "", stderr = "") =>
    Promise.resolve({ code, stdout, stderr });
  const run = (program: string, args: readonly string[]) => {
    if (program === "where")
      return options.path ? result(0, `${options.path}\r\n`) : result(1);
    if (program === "which") return result(1);
    if (program === "powershell")
      return result(0, options.store ? `${STORE}\r\n` : "");
    if (args[0] === "--version") {
      versionRuns.push(program);
      const version = files[program];
      return version === undefined || version === null
        ? result(1, "", "broken")
        : result(0, `${version}\n`);
    }
    return result(1);
  };
  const host: HostDiscoveryCommands = {
    runCommand: run,
    pathExists: (path) => Promise.resolve(path in files),
    ...(options.withHome === false
      ? {}
      : {
          homeDir: () => Promise.resolve(HOME),
          listDirNames: (path: string) => {
            const names = dirs[path];
            return names
              ? Promise.resolve(names)
              : Promise.reject(new Error("not found"));
          },
        }),
  };
  return { host, files, dirs, versionRuns };
}

const binDir = `${HOME}\\AppData\\Local\\Tool\\bin`;

beforeEach(() => forgetDiscoveredExecutables());

describe("找本机安装的命令行 Agent", () => {
  it("PATH 上有就用 PATH 上的，和终端里用的是同一个", async () => {
    const { host } = machine({
      path: "D:\\bin\\tool.exe",
      store: true,
      files: {
        "D:\\bin\\tool.exe": "tool 1.0.0",
        [`${STORE}\\app\\tool.exe`]: "tool 9.0.0",
      },
    });
    expect(await discoverExecutable(tool, host)).toEqual({
      path: "D:\\bin\\tool.exe",
      version: "tool 1.0.0",
      from: "PATH",
    });
  });

  it("PATH 上没有时查常见位置：展开版本目录，跳过运行不了的，取版本最新的", async () => {
    const { host } = machine({
      store: true,
      dirs: { [binDir]: ["aaa", "bbb", "ccc"] },
      files: {
        [`${STORE}\\app\\tool.exe`]: "tool-cli 0.179.0-alpha.5",
        [`${binDir}\\aaa\\tool.exe`]: "tool-cli 0.167.0",
        [`${binDir}\\bbb\\tool.exe`]: "tool-cli 0.180.1",
        [`${binDir}\\ccc\\tool.exe`]: null,
      },
    });
    expect(await discoverExecutable(tool, host)).toEqual({
      path: `${binDir}\\bbb\\tool.exe`,
      version: "tool-cli 0.180.1",
      from: "用户目录",
    });
  });

  it("应用商店包按安装目录拼出路径，分隔符跟着 Windows 路径走", async () => {
    const { host } = machine({
      store: true,
      files: { [`${STORE}\\app\\tool.exe`]: "tool 2.0.0" },
    });
    expect((await discoverExecutable(tool, host))?.path).toBe(
      `${STORE}\\app\\tool.exe`,
    );
  });

  it("哪里都没有时返回空；宿主不能读用户目录时只查 PATH", async () => {
    expect(await discoverExecutable(tool, machine({}).host)).toBeNull();
    const { host } = machine({
      withHome: false,
      files: { [`${binDir}\\aaa\\tool.exe`]: "tool 1.0.0" },
    });
    expect(await discoverExecutable(tool, host)).toBeNull();
  });
});

describe("启动前换成找到的程序", () => {
  const launch = (command: string) => ({
    command: [command, "serve"],
    cwd: null,
    extraEnv: {},
  });

  it("没填路径时换成找到的程序，同一次运行里不再重复查找", async () => {
    const { host, versionRuns } = machine({
      dirs: { [binDir]: ["aaa"] },
      files: { [`${binDir}\\aaa\\tool.exe`]: "tool 1.0.0" },
    });
    const prepare = prepareCliLaunch(tool);
    expect((await prepare(launch("tool"), host)).command).toEqual([
      `${binDir}\\aaa\\tool.exe`,
      "serve",
    ]);
    await prepare(launch("tool"), host);
    expect(versionRuns).toHaveLength(1);
  });

  it("记下的程序被升级删掉后重新找", async () => {
    const { host, files, dirs } = machine({
      dirs: { [binDir]: ["old"] },
      files: { [`${binDir}\\old\\tool.exe`]: "tool 1.0.0" },
    });
    const prepare = prepareCliLaunch(tool);
    await prepare(launch("tool"), host);
    delete files[`${binDir}\\old\\tool.exe`];
    files[`${binDir}\\new\\tool.exe`] = "tool 2.0.0";
    dirs[binDir] = ["new"];
    expect((await prepare(launch("tool"), host)).command[0]).toBe(
      `${binDir}\\new\\tool.exe`,
    );
  });

  it("用户填了路径或别的命令名时不去找", async () => {
    const { host, versionRuns } = machine({
      dirs: { [binDir]: ["aaa"] },
      files: {
        "D:\\mine\\tool.exe": "tool 0.1.0",
        [`${binDir}\\aaa\\tool.exe`]: "tool 1.0.0",
      },
    });
    const prepare = prepareCliLaunch(tool);
    expect((await prepare(launch("D:\\mine\\tool.exe"), host)).command[0]).toBe(
      "D:\\mine\\tool.exe",
    );
    expect((await prepare(launch("tool-beta"), host)).command[0]).toBe(
      "tool-beta",
    );
    expect(versionRuns).toEqual([]);
  });

  it("哪里都找不到时保留命令名，交给启动时报错", async () => {
    expect(
      (await prepareCliLaunch(tool)(launch("tool"), machine({}).host))
        .command[0],
    ).toBe("tool");
  });
});

describe("设置页显示会启动的那个程序", () => {
  it("没填路径、PATH 上没有时，显示在常见位置找到的程序和版本", async () => {
    const { host } = machine({
      dirs: { [binDir]: ["aaa"] },
      files: { [`${binDir}\\aaa\\tool.exe`]: "tool 1.2.3" },
    });
    const settings = cliAgentSettings({
      ...tool,
      agentId: "tool",
      authArgs: ["status"],
      classifyAuth: () => "unknown",
      notFound: "没有找到",
    });
    const state: Record<string, AgentSettingsData> = {};
    const access = {
      getAgentSettings: () => ({ executablePath: "" }),
      setAgentSettings: () => {},
      getAgentSettingsState: (id: string) => state[id] ?? {},
      setAgentSettingsState: (id: string, patch: AgentSettingsData) => {
        state[id] = { ...state[id], ...patch };
      },
    };
    await settings.probe(access, host);
    const view = settings.executableConfiguration(access, {
      commands: {
        ...host,
        agentInstalls: undefined,
        userDataDir: () => Promise.resolve(""),
      },
      signal: new AbortController().signal,
    });
    expect(view.detectedPath).toBe(`${binDir}\\aaa\\tool.exe`);
    expect(view.statusBadge).toEqual({
      label: "已安装",
      tone: "info",
      detail: `${binDir}\\aaa\\tool.exe · tool 1.2.3`,
    });
    expect(view).toMatchObject({
      placeholder: "自动",
      version: "1.2.3",
      from: "用户目录",
    });
  });
});
