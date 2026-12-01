import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand";
import type { HostService } from "../../../src/plugins/host/service.ts";
import type { ToolPurgeReport } from "../../../src/plugins/host/types.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import { memoryToolIO } from "../../../src/plugins/tools/runtime/io.ts";
import { toolProjectFileNames } from "../../../src/plugins/tools/runtime/project.ts";
import type { ToolsService } from "../../../src/plugins/tools/service.ts";
import type { PersonalTool } from "../../../src/plugins/tools/types.ts";
import { createWorkshop } from "../../../src/plugins/tools/ui/workshop.ts";

/** 固定种子伪随机数（Mulberry32），确保蒙特卡洛模拟 100% 可复现。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createHarness() {
  const io = memoryToolIO();
  let storedRoot: string | undefined;
  let savedSessions: Record<string, string> = {};
  const recentExclusionsLog: Array<readonly string[]> = [];

  const toolPurge = vi.fn((): Promise<ToolPurgeReport> =>
    Promise.resolve({
      removedDirs: [],
      skippedDirs: [],
      failedDirs: [],
      removedData: false,
      removedBackup: false,
      removedSecrets: false,
    }),
  );

  const host = {
    isNative: () => true,
    skills: {
      toolPurge,
      userDataDir: (namespace: string, directory: string) =>
        io.userDataDir(
          namespace,
          namespace === "tools" ? `${directory}/u1` : directory,
        ),
      pathExists: (path: string) => io.pathExists(path),
      listDirNames: (path: string) => io.listDirNames(path),
      writeTextFile: (path: string, contents: string) =>
        io.writeTextFile(path, contents),
      moveToolPath: (from: string, to: string) => io.movePath(from, to),
    },
    archives: { readTextFile: (path: string) => io.readTextFile(path) },
    files: { openInFileManager: vi.fn().mockResolvedValue(undefined) },
  } as unknown as HostService;

  const toolStore = createStore<readonly PersonalTool[]>(() => []);
  const tools = {
    state: toolStore,
    install: vi.fn((tool: { version: string }) => ({
      version: tool.version,
      updated: false,
      versionChanged: false,
    })),
    rollback: vi.fn(),
    setRunDir: vi.fn(),
    setSourceDir: vi.fn(),
    open: vi.fn(),
    remove: vi.fn(),
    saveSettings: vi.fn(),
  } as unknown as ToolsService;

  const session = createStore<{
    isAgentRunning: boolean;
    activeSessionId: string;
  }>(() => ({ isAgentRunning: false, activeSessionId: "s1" }));
  const workspace = createStore<{ activePath: string | null }>(() => ({
    activePath: null,
  }));
  const catalog = createStore<{
    agentKey: string;
    sessionsByPath: Record<
      string,
      readonly { id: string; updatedAt?: string | null }[]
    >;
  }>(() => ({ agentKey: "agent", sessionsByPath: {} }));

  const send = vi.fn(() => true);
  let sessionSeq = 1;
  const startNewSession = vi.fn((dir: string) => {
    const id = `s-${++sessionSeq}`;
    workspace.setState({ activePath: dir });
    session.setState({ activeSessionId: id });
    return Promise.resolve({ ok: true as const });
  });
  const pickDirectory = vi.fn<() => Promise<string | null>>();
  const setRecentExclusions = vi.fn((paths: readonly string[]) => {
    recentExclusionsLog.push([...paths]);
  });

  const project = {
    projects: {
      workspace,
      setRecentExclusions,
      registerProject: vi.fn(),
      pickDirectory,
    },
    sessions: {
      catalog,
      startNewSession,
      openSessionFromEntry: vi.fn((path: string, id: string) => {
        workspace.setState({ activePath: path });
        session.setState({ activeSessionId: id });
        return Promise.resolve();
      }),
    },
    conversation: { send, foreground: { session } },
  } as unknown as ProjectService;

  const workshop = createWorkshop({
    tools,
    project,
    host,
    owner: () => "u1",
    settings: {
      read: () => storedRoot,
      write: (next) => {
        storedRoot = next;
      },
      sessions: {
        read: () => savedSessions,
        write: (next) => {
          savedSessions = { ...next };
        },
      },
    },
  });

  return {
    io,
    workshop,
    pickDirectory,
    setRecentExclusions,
    recentExclusionsLog,
    session,
    workspace,
    send,
    startNewSession,
    getStoredRoot: () => storedRoot,
    getSavedSessions: () => savedSessions,
  };
}

async function seedMixedWorkspace(io: ReturnType<typeof memoryToolIO>) {
  // 默认目录下的一个正常工具
  await io.writeTextFile(
    "tools/projects/u1/default-tool/manifest.json",
    JSON.stringify({
      schemaVersion: 1,
      id: "default-tool",
      name: "默认工具",
      version: "1.0.0",
    }),
  );
  await io.writeTextFile(
    "tools/projects/u1/default-tool/index.html",
    "<p>default</p>",
  );

  // 混合目录：里面既有普通用户子文件夹、Chrome 扩展（也有 manifest.json！），又有真正的 AAW 工具
  await io.writeTextFile("work/mixed/photos/readme.txt", "my vacation");
  await io.writeTextFile("work/mixed/ordinary-repo/package.json", "{}");
  await io.writeTextFile(
    "work/mixed/chrome-ext/manifest.json",
    JSON.stringify({
      manifest_version: 3,
      name: "My Chrome Extension",
      version: "1.2.0",
    }),
  );
  await io.writeTextFile(
    "work/mixed/real-aaw-tool/manifest.json",
    JSON.stringify({
      schemaVersion: 1,
      id: "real-aaw-tool",
      name: "自定义目录里的真实工具",
      version: "1.0.0",
    }),
  );
  await io.writeTextFile(
    "work/mixed/real-aaw-tool/index.html",
    "<p>real</p><script>window.aawActions={run:async()=>({ok:true})}</script>",
  );
}

describe("更改目录（chooseProjectsRoot / resetProjectsRoot）边界与蒙特卡洛模拟", () => {
  it("切换到含普通子文件夹与非 AAW manifest.json 的目录时，不产生假项目也不污染其 AGENTS.md", async () => {
    const h = createHarness();
    await seedMixedWorkspace(h.io);

    h.pickDirectory.mockResolvedValueOnce("work/mixed");
    await h.workshop.chooseProjectsRoot();

    const projects = h.workshop.state.getState().projects;
    const names = projects.map((entry) => entry.dirName).sort();
    expect(names).toEqual(["default-tool", "real-aaw-tool"]);
    expect(projects.some((entry) => entry.broken)).toBe(false);

    // 非 AAW 目录（普通文件夹、Chrome 扩展）绝不能被写入 AGENTS.md
    expect(h.io.files.has("work/mixed/photos/AGENTS.md")).toBe(false);
    expect(h.io.files.has("work/mixed/ordinary-repo/AGENTS.md")).toBe(false);
    expect(h.io.files.has("work/mixed/chrome-ext/AGENTS.md")).toBe(false);
    // 真正的 AAW 工具会被正常同步 AGENTS.md
    await vi.waitFor(() =>
      expect(h.io.files.has("work/mixed/real-aaw-tool/AGENTS.md")).toBe(true),
    );

    h.workshop.dispose();
  });

  it("拒绝把某个工具项目目录自身选为根目录，防止嵌套建项目搞脏原工具", async () => {
    const h = createHarness();
    await seedMixedWorkspace(h.io);

    h.pickDirectory.mockResolvedValueOnce("work/mixed/real-aaw-tool");
    await h.workshop.chooseProjectsRoot();

    expect(h.workshop.state.getState().customRoot).toBeNull();
    expect(h.getStoredRoot()).toBeUndefined();
    expect(h.workshop.state.getState().note?.error).toBe(true);
    expect(h.workshop.state.getState().note?.text).toContain("工具项目");

    h.workshop.dispose();
  });

  it("选择与默认目录相同的路径时归一化为默认，且恢复默认会刷新排除列表", async () => {
    const h = createHarness();
    await seedMixedWorkspace(h.io);

    // 1. 先切到一个自定义目录
    h.pickDirectory.mockResolvedValueOnce("work/mixed");
    await h.workshop.chooseProjectsRoot();
    expect(h.workshop.state.getState().customRoot).toBe("work/mixed");

    // 2. 点恢复默认：customRoot 清空，且排除列表不能残留旧自定义目录
    h.workshop.resetProjectsRoot();
    await vi.waitFor(() => {
      const latest = h.recentExclusionsLog.at(-1);
      expect(latest).toEqual(["tools/projects/u1"]);
    });
    expect(h.workshop.state.getState().customRoot).toBeNull();
    expect(h.getStoredRoot()).toBeUndefined();

    // 3. 选择与默认目录相同的路径：不产生多余的 customRoot
    h.pickDirectory.mockResolvedValueOnce("tools/projects/u1");
    await h.workshop.chooseProjectsRoot();
    expect(h.workshop.state.getState().customRoot).toBeNull();
    expect(h.getStoredRoot()).toBeUndefined();

    h.workshop.dispose();
  });

  it("开发过程中（AI 正在写或已展开项目）更改目录或恢复默认，不丢当前项目也不把普通仓库记成工具会话", async () => {
    const h = createHarness();
    await seedMixedWorkspace(h.io);

    h.pickDirectory.mockResolvedValueOnce("work/mixed");
    await h.workshop.chooseProjectsRoot();

    // 选中真实工具并模拟 AI 正在开发
    await h.workshop.select("work/mixed/real-aaw-tool");
    h.workspace.setState({ activePath: "work/mixed/real-aaw-tool" });
    h.session.setState({ isAgentRunning: true });
    expect(h.workshop.state.getState().running).toBe(true);

    // 开发中途突然切换目录到另一个空目录
    h.pickDirectory.mockResolvedValueOnce("work/empty-next");
    await h.workshop.chooseProjectsRoot();

    // 当前正在开发的项目仍在原目录且没有丢失跟踪
    expect(h.workshop.state.getState().project?.dir).toBe(
      "work/mixed/real-aaw-tool",
    );
    expect(h.workshop.state.getState().customRoot).toBe("work/empty-next");
    expect(h.workshop.state.getState().running).toBe(true);

    // 用户在自定义目录里的普通代码仓库切会话，不应被误记入工具会话映射
    h.pickDirectory.mockResolvedValueOnce("work/mixed");
    await h.workshop.chooseProjectsRoot();
    h.workshop.dismiss();
    h.workspace.setState({ activePath: "work/mixed/ordinary-repo" });
    h.session.setState({
      activeSessionId: "s-ordinary",
      isAgentRunning: false,
    });
    expect(h.getSavedSessions()["work/mixed/ordinary-repo"]).toBeUndefined();

    h.workshop.dispose();
  });

  it("并发点击更改目录 / 恢复默认时，迟到的目录选择不会覆盖较新的选择", async () => {
    const h = createHarness();
    await seedMixedWorkspace(h.io);

    let resolveSlow!: (value: string | null) => void;
    const slowPick = new Promise<string | null>((resolve) => {
      resolveSlow = resolve;
    });
    h.pickDirectory.mockReturnValueOnce(slowPick);

    const pendingChoose = h.workshop.chooseProjectsRoot();
    // 在弹窗未返回前用户点了恢复默认（或另一轮选择先完成）
    h.workshop.resetProjectsRoot();
    resolveSlow("work/mixed");
    await pendingChoose;

    expect(h.workshop.state.getState().customRoot).toBeNull();
    expect(h.getStoredRoot()).toBeUndefined();

    h.workshop.dispose();
  });

  it("用户行为蒙特卡洛模拟（固定种子 20261201，250 步随机操作）：0 异常且全部状态不变量成立", async () => {
    const h = createHarness();
    await seedMixedWorkspace(h.io);
    const rng = mulberry32(20261201);

    const candidateDirs: Array<string | null> = [
      null,
      "work/mixed",
      "work/alt-root",
      "tools/projects/u1",
      "work/mixed/real-aaw-tool",
      "work/mixed/photos",
    ];
    const briefs = [
      "json formatter",
      "unit converter",
      "字数统计小工具",
      "   ",
    ];

    for (let step = 0; step < 250; step += 1) {
      const roll = rng();
      if (roll < 0.28) {
        const picked =
          candidateDirs[Math.floor(rng() * candidateDirs.length)] ?? null;
        h.pickDirectory.mockResolvedValueOnce(picked);
        await h.workshop.chooseProjectsRoot();
      } else if (roll < 0.42) {
        h.workshop.resetProjectsRoot();
      } else if (roll < 0.58) {
        h.workshop.setBrief(
          briefs[Math.floor(rng() * briefs.length)] ?? "demo",
        );
        await h.workshop.create();
      } else if (roll < 0.72) {
        const list = h.workshop.state.getState().projects;
        if (list.length > 0 && rng() < 0.75) {
          const target = list[Math.floor(rng() * list.length)]!;
          await h.workshop.select(target.dir);
        } else {
          h.workshop.dismiss();
        }
      } else if (roll < 0.84) {
        // 模拟开发过程中 AI 启停与切换普通代码仓库
        const active = h.workshop.state.getState().project?.dir;
        if (active && rng() < 0.5) {
          h.workspace.setState({ activePath: active });
          h.session.setState({ isAgentRunning: true });
          if (rng() < 0.5) h.session.setState({ isAgentRunning: false });
        } else {
          h.workspace.setState({ activePath: "work/mixed/ordinary-repo" });
          h.session.setState({
            activeSessionId: `s-ord-${step}`,
            isAgentRunning: false,
          });
        }
      } else {
        await h.workshop.refreshProjects();
      }

      // ── 每步必检不变量（Invariants） ──
      const state = h.workshop.state.getState();

      // 1. 项目列表绝不混入普通子文件夹或 Chrome 扩展
      for (const entry of state.projects) {
        expect(entry.dirName).not.toBe("photos");
        expect(entry.dirName).not.toBe("ordinary-repo");
        expect(entry.dirName).not.toBe("chrome-ext");
      }

      // 2. 项目列表路径唯一，无重复项
      const keys = state.projects.map((entry) => pathKey(entry.dir));
      expect(new Set(keys).size).toBe(keys.length);

      // 3. 外部非 AAW 文件夹绝不被写入 AGENTS.md
      expect(
        h.io.files.has(`work/mixed/photos/${toolProjectFileNames.guide}`),
      ).toBe(false);
      expect(
        h.io.files.has(
          `work/mixed/ordinary-repo/${toolProjectFileNames.guide}`,
        ),
      ).toBe(false);
      expect(
        h.io.files.has(`work/mixed/chrome-ext/${toolProjectFileNames.guide}`),
      ).toBe(false);

      // 4. customRoot 绝不会等于默认目录，也不会指向某个工具项目自身
      if (state.customRoot !== null) {
        expect(pathKey(state.customRoot)).not.toBe(
          pathKey("tools/projects/u1"),
        );
        expect(pathKey(state.customRoot)).not.toBe(
          pathKey("work/mixed/real-aaw-tool"),
        );
      }

      // 5. 普通仓库会话绝不被误记入工具会话映射
      expect(h.getSavedSessions()["work/mixed/ordinary-repo"]).toBeUndefined();
    }

    h.workshop.dispose();
  });
});
