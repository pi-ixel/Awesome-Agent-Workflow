/**
 * 随包程序守卫：程序还占着安装目录时，升级和卸载会失败。浏览器后台进程
 * 曾在应用退出后继续运行，升级时报“agent-browser.exe 正被占用”。
 *
 * 新增随包程序在下面登记，写明它靠什么随 Desktop 退出；更新脚本和空间估算
 * 里手写的名单要一起补，漏掉的话更新失败时回滚或恢复才会出错。
 * 这里只确认登记和接线还在，进程是否真的退出由各自的行为测试证明。
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const desktop = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(resolve(desktop, path), "utf8");

/** job：Desktop 进程消失时由 Windows 结束；stdin：读到输入结束后自己退出；drop：宿主句柄销毁时结束。 */
const EXIT_EVIDENCE = {
  job: /assign_kill_on_close_job|CreateJobObjectW/,
  stdin: /stdin\(\)\.lock\(\)/,
  drop: /kill_on_drop\(true\)/,
};

type Program =
  | { exe: string; exit: keyof typeof EXIT_EVIDENCE; source: string }
  | { exe: string; exit: "independent"; reason: string };

const PROGRAMS: readonly Program[] = [
  {
    exe: "workflow-engine\\workflow_service.exe",
    exit: "job",
    source: "src-tauri/src/workflow_service.rs",
  },
  {
    // 前端宿主经 acp_spawn 启动。
    exe: "workflow-engine\\question-tracker.exe",
    exit: "job",
    source: "src-tauri/src/acp_process.rs",
  },
  {
    exe: "ops-sidecar\\ops-sidecar.exe",
    exit: "job",
    source: "src-tauri/src/ops_service.rs",
  },
  {
    exe: "agent-browser\\agent-browser.exe",
    exit: "job",
    source: "src-tauri/src/browser/agent_browser/process.rs",
  },
  {
    exe: "deskpilot\\deskpilot.exe",
    exit: "drop",
    source: "src-tauri/src/deskpilot.rs",
  },
  {
    exe: "presentation\\aaw-slides.exe",
    exit: "stdin",
    source: "services/presentation/src/main.rs",
  },
  {
    exe: "voice-input\\aaw-voice.exe",
    exit: "stdin",
    source: "services/voice-input/src/main.rs",
  },
  {
    exe: "bin\\aaw.exe",
    exit: "independent",
    reason: "命令行工具由终端和脚本启动；安装时写不进去就沿用旧的",
  },
];

const directories = [
  ...new Set(PROGRAMS.map(({ exe }) => exe.slice(0, exe.indexOf("\\")))),
].sort();

/** 取出源码里一段手写名单中的字符串；找不到名单时得到空数组，断言随之失败。 */
function listed(path: string, block: RegExp): string[] {
  const body = read(path).match(block)?.[1] ?? "";
  return Array.from(
    body.matchAll(/["']([^"']+)["']/g),
    ([, name]) => name!,
  ).sort();
}

it("Tauri 配置声明的随包目录都已登记", () => {
  const configured = readdirSync(resolve(desktop, "src-tauri"))
    .filter((name) => /^tauri.*\.conf\.json$/.test(name))
    .flatMap((name) => {
      const config = JSON.parse(read(`src-tauri/${name}`)) as {
        bundle?: { resources?: Record<string, string> };
      };
      return Object.values(config.bundle?.resources ?? {});
    })
    .map((target) => target.replace(/\/$/, ""));
  // bin 不是 Tauri 资源，由安装模板单独写入。
  expect([...new Set([...configured, "bin"])].sort()).toEqual(directories);
});

it("更新备份、恢复校验和空间估算覆盖全部随包目录", () => {
  const expected = ["desktop.exe", "uninstall.exe", ...directories].sort();
  const script = "src-tauri/src/update_handoff.ps1";
  expect(
    listed(script, /foreach \(\$name in @\(('desktop\.exe'[^)]*)\)\)/),
    "更新备份",
  ).toEqual(expected);
  expect(
    read(script)
      .match(/uninstall\\\.exe\$\|\(([^)]+)\)/)?.[1]
      ?.split("|")
      .sort(),
    "恢复校验",
  ).toEqual(directories);
  expect(
    listed(
      "src-tauri/src/desktop_update/incremental.rs",
      /let mut paths: Vec<_> = \[([^\]]*)\]/,
    ),
    "空间估算",
  ).toEqual(expected);
});

it("回滚认得每个随包程序和语音许可文件", () => {
  expect(
    listed("src-tauri/src/update_handoff.ps1", /\$managed = @\(([^)]*)\)/),
  ).toEqual(
    [
      ...PROGRAMS.map(({ exe }) => exe),
      "voice-input\\LICENSE.tinyasr",
      "voice-input\\LICENSE.silero",
    ].sort(),
  );
});

it("常驻程序都有随 Desktop 退出的手段", () => {
  for (const program of PROGRAMS) {
    if (program.exit === "independent") continue;
    expect(read(program.source), program.exe).toMatch(
      EXIT_EVIDENCE[program.exit],
    );
  }
});
