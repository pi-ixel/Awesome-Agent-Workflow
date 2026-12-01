import { expect, it } from "vitest";
import {
  checkToolProject,
  createToolProject,
  listToolProjects,
  migrateLegacyTools,
  listToolProjectSummaries,
  readToolDirFiles,
  readToolProject,
  renameToolProject,
  runtimeFiles,
  toolFromProject,
  toolOwnerSegment,
  toolProjectIdFromBrief,
  writeToolFiles,
  type ToolProjectIO,
} from "../../../src/plugins/tools/runtime/project.ts";
import { parseToolPackage } from "../../../src/plugins/tools/runtime/package.ts";
import { sampleTool } from "../../fixtures/sampleTool.ts";

it("waits for in-flight writes before reporting a staging failure", async () => {
  const { io } = memoryIO();
  let finishWrite = () => {};
  const slow = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  const first = new Error("模拟写盘失败");
  const data = new TextEncoder().encode("合成工具内容");
  const writing = writeToolFiles(
    {
      ...io,
      writeTextFile: (path) =>
        path.endsWith("broken.txt") ? Promise.reject(first) : slow,
    },
    "/staging",
    { "broken.txt": data, "in-flight.txt": data },
  );
  let isReported = false;
  const tracked = writing.catch((error: unknown) => {
    isReported = true;
    return error;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(isReported).toBe(false);
  finishWrite();
  await expect(tracked).resolves.toBe(first);
});

/** 内存版宿主：把路径当字符串、文件当 Map，用来验证落盘逻辑本身。 */
function memoryIO(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const io: ToolProjectIO = {
    // 模拟新契约：tools 分区由 Rust 按当前账号（u1）解析好，前端不再拼账号段。
    userDataDir: (namespace, directory) =>
      Promise.resolve(
        namespace === "tools"
          ? `/data/${namespace}/${directory}/u1`
          : `/data/${namespace}/${directory}`,
      ),
    pathExists: (path) =>
      Promise.resolve(
        files.has(path) ||
          [...files.keys()].some((key) => key.startsWith(`${path}/`)),
      ),
    listDirNames: (path) =>
      Promise.resolve([
        ...new Set(
          [...files.keys()]
            .filter((key) => key.startsWith(`${path}/`))
            .map((key) => key.slice(path.length + 1).split("/")[0]!)
            .filter((name) => name.includes("/") === false),
        ),
      ]),
    readTextFile: (path) => {
      const value = files.get(path);
      return value === undefined
        ? Promise.reject(new Error(`ENOENT ${path}`))
        : Promise.resolve(value);
    },
    writeTextFile: (path, contents) => {
      files.set(path, contents);
      return Promise.resolve();
    },
    movePath: (from, to) => {
      const moved = [...files.keys()].filter(
        (key) => key === from || key.startsWith(`${from}/`),
      );
      if (!moved.length) return Promise.reject(new Error(`ENOENT ${from}`));
      for (const key of moved) {
        const value = files.get(key)!;
        files.delete(key);
        files.set(`${to}${key.slice(from.length)}`, value);
      }
      return Promise.resolve();
    },
  };
  return { io, files };
}

const page = `<h1>演示</h1><button id="go">运行</button>
<script>window.aawActions={run:async()=>({ok:true})}</script>`;

it("creates a project whose guide and manifest are already on disk", async () => {
  const { io, files } = memoryIO();
  const created = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  expect(created.dir).toBe("/data/tools/projects/u1/demo");
  expect(files.get("/data/tools/projects/u1/demo/AGENTS.md")).toContain("R1");
  expect(
    JSON.parse(files.get("/data/tools/projects/u1/demo/manifest.json")!),
  ).toMatchObject({ id: "demo", version: "0.1.0" });
  // html 留空 = 还没写完，此时不允许安装。
  const check = await checkToolProject(io, created.dir);
  expect(check.ready).toBe(false);
  expect(check.blocking[0]!.where).toBe("html");
});

it("treats index.html as the entry point and becomes installable once it is complete", async () => {
  const { io } = memoryIO();
  const { dir } = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  await io.writeTextFile(`${dir}/index.html`, page);
  const read = await readToolProject(io, dir);
  expect(read.ok).toBe(true);
  if (!read.ok) return;
  expect(read.tool.html).toBe(page);
  // 骨架没声明 actions，但有 aawActions 实现 → 只是"建议"，不该拦住安装。
  const check = await checkToolProject(io, dir);
  expect(check.ready).toBe(true);
  expect(check.warnings.map((problem) => problem.ruleId)).toContain("R3");
});

it("blocks installation when a declared action has no implementation", async () => {
  const { io } = memoryIO();
  const { dir } = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  await io.writeTextFile(
    `${dir}/manifest.json`,
    JSON.stringify({
      schemaVersion: 1,
      id: "demo",
      name: "演示",
      version: "1.0.0",
      html: "",
      actions: [
        {
          id: "run",
          description: "跑",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    }),
  );
  await io.writeTextFile(`${dir}/index.html`, "<p>没有实现</p>");
  const check = await checkToolProject(io, dir);
  expect(check.ready).toBe(false);
  expect(check.blocking.map((problem) => problem.ruleId)).toContain("R3");
});

it("explains a missing manifest instead of throwing", async () => {
  const { io } = memoryIO();
  const read = await readToolProject(io, "/data/tools/projects/none");
  expect(read.ok).toBe(false);
  if (read.ok) return;
  expect(read.violations[0]!.message).toContain("manifest.json");
  expect(read.violations[0]!.hint).toContain("新建");
});

it("migrates legacy tools once and never overwrites an existing project", async () => {
  const { io, files } = memoryIO();
  const tool = parseToolPackage(
    JSON.stringify({
      schemaVersion: 1,
      id: "legacy",
      name: "旧工具",
      version: "1.0.0",
      html: page,
    }),
  );
  const first = await migrateLegacyTools(io, [tool], { owner: "u1" });
  expect(first.created).toEqual(["/data/tools/projects/u1/legacy"]);
  expect(files.get("/data/tools/projects/u1/legacy/index.html")).toBe(page);
  // 第二轮：目录已在，必须跳过，不能把用户后来的改动盖掉。
  files.set("/data/tools/projects/u1/legacy/index.html", "<p>改过</p>");
  const second = await migrateLegacyTools(io, [tool], { owner: "u1" });
  expect(second.created).toEqual([]);
  expect(second.skipped).toEqual(["/data/tools/projects/u1/legacy"]);
  expect(files.get("/data/tools/projects/u1/legacy/index.html")).toBe(
    "<p>改过</p>",
  );
});

it("does not clone a tool into the custom root when the default root already has it", async () => {
  const { io, files } = memoryIO();
  const tool = parseToolPackage(
    JSON.stringify({
      schemaVersion: 1,
      id: "legacy",
      name: "旧工具",
      version: "1.0.0",
      html: page,
    }),
  );
  // 默认根里已经有这个项目（正常迁移/创建的产物）。
  const existing = await createToolProject(io, {
    id: "legacy",
    name: "旧工具",
    owner: "u1",
  });
  // 自定义根指到别处（真机事故里是"工具整体的家根"）：不允许在那里再克隆一份，
  // 否则同一个 id 两份源码，改哪份、装哪份全是歧义。
  const result = await migrateLegacyTools(io, [tool], {
    owner: "u1",
    parent: "/custom/root",
  });
  expect(result.created).toEqual([]);
  expect(result.skipped).toEqual([existing.dir]);
  expect(files.has("/custom/root/legacy/manifest.json")).toBe(false);
});

it("lists projects and reads one back through the same contract as installing", async () => {
  const { io } = memoryIO();
  const { dir } = await createToolProject(io, {
    id: "one",
    name: "一",
    owner: "u1",
  });
  await io.writeTextFile(`${dir}/index.html`, page);
  expect(await listToolProjects(io, { owner: "u1" })).toEqual([
    "/data/tools/projects/u1/one",
  ]);
  const result = await toolFromProject(io, dir);
  expect(result.ok).toBe(true);
});

it("uses the account-resolved projects root from the host as-is", async () => {
  const { io, files } = memoryIO();
  // 账号层由宿主解析（替身模拟"当前账号是 u1"）；前端拿到什么就用什么，
  // 不再自己拼账号段——"每个账号独立根"由 Rust 的按账号指针解析保证。
  const mine = await createToolProject(io, {
    id: "word-count",
    name: "字数",
    owner: "u1",
  });
  expect(mine.dir).toBe("/data/tools/projects/u1/word-count");
  expect(files.has("/data/tools/projects/u1/word-count/index.html")).toBe(true);
});

it("never overwrites a same-named project, it takes the next free name", async () => {
  const { io, files } = memoryIO();
  const first = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  await io.writeTextFile(`${first.dir}/index.html`, page);
  const second = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  expect(second.id).toBe("demo-2");
  expect(second.dir).toBe("/data/tools/projects/u1/demo-2");
  // 第一份必须原样留着：以前这里会被清空，等于吃掉用户做好的东西。
  expect(files.get(`${first.dir}/index.html`)).toBe(page);
});

it("turns an account id into a safe directory segment", () => {
  expect(toolOwnerSegment("12345")).toBe("12345");
  expect(toolOwnerSegment("zhang.san@corp")).toBe("zhang.san_corp");
  expect(toolOwnerSegment("a/b:c")).toBe("a_b_c");
});

/**
 * 读不到账号时宁可报错，也不能退回 `anonymous`。
 *
 * 这个兜底害过两次：旧工具迁移把源码落进 `projects/anonymous/`，用户在
 * 「开发工具」里一个都看不见；`aawStore` 把数据落进 `storage/anonymous/`，
 * 登录后读 `<账号>/` 全是空的，看起来像数据凭空消失。两次都是"能写进去"
 * 掩盖了"读不回来"。
 */
it("refuses to invent an anonymous owner instead of silently misplacing data", () => {
  for (const bad of [undefined, "", "   ", "..", "..."]) {
    expect(() => toolOwnerSegment(bad), `owner=${JSON.stringify(bad)}`).toThrow(
      /账号|目录名/,
    );
  }
});

it("derives a usable id from a Chinese wish", () => {
  expect(toolProjectIdFromBrief("Text Tool")).toBe("text-tool");
  // 中文抽不出可读 ascii 时退回 tool，由 freeProjectDir 依次给出 tool、tool-2…
  expect(toolProjectIdFromBrief("我想要一个字数统计")).toBe("tool");
});

it("summarises projects from manifest without loading the whole page", async () => {
  const { io } = memoryIO();
  const { dir } = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  await io.writeTextFile(`${dir}/index.html`, page);
  await io.writeTextFile(
    `${dir}/manifest.json`,
    JSON.stringify({
      schemaVersion: 1,
      id: "demo",
      name: "演示",
      version: "1.2.0",
      html: "",
    }),
  );
  // 一个 manifest 坏掉的目录：列表要能指出来，而不是让用户点进去才发现。
  await createToolProject(io, { id: "broken", name: "坏的", owner: "u1" });
  await io.writeTextFile(
    "/data/tools/projects/u1/broken/manifest.json",
    "{ 不是 JSON",
  );

  const summaries = await listToolProjectSummaries(io, { owner: "u1" });
  expect(summaries.find((entry) => entry.dirName === "demo")).toMatchObject({
    id: "demo",
    name: "演示",
    version: "1.2.0",
    hasHtml: true,
  });
  expect(
    summaries.find((entry) => entry.dirName === "broken")?.broken,
  ).toBeTruthy();
});

it("renames a project in place, and moves the directory when the id changes", async () => {
  const { io, files } = memoryIO();
  const created = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  await io.writeTextFile(`${created.dir}/index.html`, page);

  // 只改显示名：目录不动，页面不动，只有清单和 AGENTS.md 跟着改名。
  const renamed = await renameToolProject(io, {
    dir: created.dir,
    name: "接口 JSON 转表格",
  });
  expect(renamed).toMatchObject({
    id: "demo",
    name: "接口 JSON 转表格",
    moved: false,
    previousId: "demo",
  });
  expect(files.get(`${created.dir}/index.html`)).toBe(page);
  expect(files.get(`${created.dir}/AGENTS.md`)).toContain("接口 JSON 转表格");

  // 改 id：目录跟着搬，旧目录必须消失——"复制一份再留个旧目录"会变成两个项目。
  const moved = await renameToolProject(io, {
    dir: renamed.dir,
    id: "json-table",
  });
  expect(moved).toMatchObject({ id: "json-table", moved: true });
  expect(moved.dir).toBe("/data/tools/projects/u1/json-table");
  expect(files.has("/data/tools/projects/u1/demo/manifest.json")).toBe(false);
  expect(JSON.parse(files.get(`${moved.dir}/manifest.json`)!)).toMatchObject({
    id: "json-table",
    name: "接口 JSON 转表格",
  });
  expect(files.get(`${moved.dir}/index.html`)).toBe(page);
});

it("refuses a rename that would collide, and explains why", async () => {
  const { io } = memoryIO();
  const first = await createToolProject(io, {
    id: "one",
    name: "一",
    owner: "u1",
  });
  await createToolProject(io, { id: "two", name: "二", owner: "u1" });
  await expect(
    renameToolProject(io, { dir: first.dir, id: "two" }),
  ).rejects.toThrow("已经有 two");
  await expect(
    renameToolProject(io, { dir: first.dir, id: "Bad Name" }),
  ).rejects.toThrow("目录名");
  await expect(
    renameToolProject(io, { dir: first.dir, name: "  " }),
  ).rejects.toThrow("名字不能为空");
});

it("runtimeFiles 只含 manifest.json 与 index.html，字段与包严格一致", () => {
  const files = runtimeFiles(sampleTool);
  expect(Object.keys(files).sort()).toEqual(["index.html", "manifest.json"]);
  const manifest: unknown = JSON.parse(
    new TextDecoder().decode(files["manifest.json"]),
  );
  expect(manifest).toMatchObject({
    schemaVersion: sampleTool.schemaVersion,
    id: sampleTool.id,
    name: sampleTool.name,
    version: sampleTool.version,
  });
  // html 是运行时文件，不属于清单：混进去会污染校验与导出。
  expect(manifest).not.toHaveProperty("html");
  expect(new TextDecoder().decode(files["index.html"])).toBe(sampleTool.html);
});

it("L3 缺件必须拦，有件则把 bin/ 里的东西点名", async () => {
  /** 造一个声明了进程入口的项目；`bin` 是真正落到磁盘上的文件。 */
  async function processProject(bin: Record<string, string>) {
    const { io } = memoryIO();
    const { dir } = await createToolProject(io, {
      id: "proc",
      name: "进程工具",
      owner: "u1",
    });
    await io.writeTextFile(`${dir}/index.html`, page);
    await io.writeTextFile(
      `${dir}/manifest.json`,
      JSON.stringify(
        {
          schemaVersion: 1,
          id: "proc",
          name: "进程工具",
          version: "1.0.0",
          runtime: { kind: "process", entry: "bin/run.exe", protocol: 1 },
        },
        null,
        2,
      ),
    );
    for (const [path, text] of Object.entries(bin))
      await io.writeTextFile(`${dir}/${path}`, text);
    return { io, dir };
  }

  // 清单写得出 bin/run.exe，写清单不等于有那个文件：装上也只会报
  // "找不到进程入口"，所以这里直接拦在验收之前。
  const absent = await processProject({});
  const blocked = await checkToolProject(absent.io, absent.dir);
  expect(blocked.ready).toBe(false);
  const missing = blocked.blocking.find(
    (problem) => problem.where === "manifest.runtime",
  );
  expect(missing?.message).toContain("bin/run.exe");

  // 文件在：不拦，但要把"会启动什么、bin/ 里还有什么"摆到用户眼前。
  const present = await processProject({
    "bin/run.exe": "MZ",
    "bin/helper.dll": "MZ",
  });
  const checked = await checkToolProject(present.io, present.dir);
  expect(checked.ready).toBe(true);
  const notice = checked.warnings.find(
    (problem) => problem.where === "manifest.runtime",
  );
  expect(notice?.message).toContain("bin/run.exe");
  expect(notice?.message).toContain("以当前账号权限访问系统资源");
  expect(notice?.message).toContain("bin/ 下现在有 2 项");
});

it("项目扫描跳过卸载暂存目录（.aaw-uninstall-*）", async () => {
  const { io } = memoryIO();
  const { dir } = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  expect(await listToolProjects(io, { owner: "u1" })).toEqual([dir]);
  // 宿主卸载工具时把项目目录原地改名暂存，配置写成功后才真正删除。改名后的
  // 目录里还躺着 manifest.json——扫进来就是一个"合法项目"，于是卸载完列表
  // 里仍然多一个，要切一次页签才消失。
  const parked = "/data/tools/projects/u1/.aaw-uninstall-5f2a-0";
  await io.movePath(dir, parked);
  expect(await listToolProjects(io, { owner: "u1" })).toEqual([]);
});

/* ------------------------------------------------- R1：id 创建后不可改 */

/** 直接改项目清单里的 id（模拟用户/AI 手改文件）。 */
function tamperManifestId(files: Map<string, string>, dir: string, id: string) {
  const path = `${dir}/manifest.json`;
  const manifest = JSON.parse(files.get(path)!) as Record<string, unknown>;
  files.set(path, JSON.stringify({ ...manifest, id }, null, 2));
}

it("手改清单 id 会被 R1 拦住（身份文件作证）", async () => {
  const { io, files } = memoryIO();
  const { dir } = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  await io.writeTextFile(`${dir}/index.html`, page);
  // 创建时就写下了身份：这是"它原来叫什么"的唯一凭据。
  expect(JSON.parse(files.get(`${dir}/.aaw-project.json`)!)).toEqual({
    schemaVersion: 1,
    id: "demo",
  });
  expect((await checkToolProject(io, dir)).blocking).toHaveLength(0);

  tamperManifestId(files, dir, "demo-renamed");
  const checked = await checkToolProject(io, dir);
  const r1 = checked.blocking.find((problem) => problem.ruleId === "R1");
  expect(r1?.message).toContain("从 demo 改成了 demo-renamed");
  // 拦住安装：ready 必须是 false，否则「确认安装」照样能点。
  expect(checked.ready).toBe(false);
});

it("正式改名不会被自己的 R1 拦住，身份跟着更新", async () => {
  const { io, files } = memoryIO();
  const { dir } = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  await io.writeTextFile(`${dir}/index.html`, page);
  const moved = await renameToolProject(io, { dir, id: "demo-next" });
  expect(
    (JSON.parse(files.get(`${moved.dir}/.aaw-project.json`)!) as { id: string })
      .id,
  ).toBe("demo-next");
  const checked = await checkToolProject(io, moved.dir);
  expect(checked.blocking).toHaveLength(0);
  expect(checked.ready).toBe(true);
});

it("没有身份文件的存量项目按当前 id 自愈补写", async () => {
  const dir = "/data/tools/projects/u1/legacy";
  const { io, files } = memoryIO({
    [`${dir}/manifest.json`]: JSON.stringify({
      schemaVersion: 1,
      id: "legacy",
      name: "老项目",
      version: "1.0.0",
    }),
    [`${dir}/index.html`]: page,
  });
  // 老项目（身份文件这个概念之前建的）第一次校验：不报 R1，顺手补上身份。
  expect((await checkToolProject(io, dir)).blocking).toHaveLength(0);
  expect(
    (JSON.parse(files.get(`${dir}/.aaw-project.json`)!) as { id: string }).id,
  ).toBe("legacy");
  // 补上之后，再改 id 就拦得住了——这正是 mtx-01.01 漏掉的那一步。
  tamperManifestId(files, dir, "legacy-2");
  expect(
    (await checkToolProject(io, dir)).blocking.map((p) => p.ruleId),
  ).toContain("R1");
});

it("目录名与清单 id 不一致（无身份文件）也按 R1 断开，并说清出路", async () => {
  // 手工放进 projects/ 的目录，目录名 my-tool、清单写 wordcount：平台建目录时
  // 这两者恒等，所以不一致本身就是"清单被动过"的信号。
  const dir = "/data/tools/projects/u1/my-tool";
  const { io, files } = memoryIO({
    [`${dir}/manifest.json`]: JSON.stringify({
      schemaVersion: 1,
      id: "wordcount",
      name: "字数",
      version: "1.0.0",
    }),
    [`${dir}/index.html`]: page,
  });
  const checked = await checkToolProject(io, dir);
  const r1 = checked.blocking.find((problem) => problem.ruleId === "R1");
  expect(r1?.message).toContain("项目目录叫 my-tool");
  expect(r1?.message).toContain("清单里写的 id 是 wordcount");
  expect(checked.ready).toBe(false);
  // 不能自作主张把清单 id 当成身份写下去——那等于当场把这次改动洗白。
  expect(files.has(`${dir}/.aaw-project.json`)).toBe(false);
});

it("迁移来的老工具补上身份", async () => {
  const { io, files } = memoryIO();
  const migrated = await migrateLegacyTools(io, [
    { ...sampleTool, id: "old-tool", name: "老工具" },
  ]);
  expect(migrated.created).toHaveLength(1);
  const dir = migrated.created[0]!;
  expect(
    (JSON.parse(files.get(`${dir}/.aaw-project.json`)!) as { id: string }).id,
  ).toBe("old-tool");
});

it("导出的包不带身份文件", async () => {
  const { io, files } = memoryIO();
  const created = await createToolProject(io, {
    id: "demo",
    name: "演示",
    owner: "u1",
  });
  await io.writeTextFile(`${created.dir}/index.html`, page);
  // 显式放一份身份文件：不管创建流程写不写它，导出都必须跳过。
  await io.writeTextFile(
    `${created.dir}/.aaw-project.json`,
    JSON.stringify({ schemaVersion: 1, id: "demo" }),
  );
  // 项目内 Gherkin / 蒙特卡洛测试脚本放在 .aaw-tests/，导出与运行副本必须跳过。
  await io.writeTextFile(`${created.dir}/.aaw-tests/run.mjs`, "// test script");
  await io.writeTextFile(
    `${created.dir}/.aaw-tests/scenarios.feature`,
    "Feature: demo",
  );
  const ioWithFiles: ToolProjectIO = {
    ...io,
    listFiles: (root) =>
      Promise.resolve(
        [...files.keys()]
          .filter((key) => key.startsWith(`${root}/`))
          .map((key) => key.slice(root.length + 1)),
      ),
    readBinaryFile: (path) => {
      const value = files.get(path);
      return value === undefined
        ? Promise.reject(new Error(`ENOENT ${path}`))
        : Promise.resolve(Buffer.from(value, "utf8").toString("base64"));
    },
  };
  const exported = await readToolDirFiles(ioWithFiles, created.dir);
  expect(Object.keys(exported.files)).toContain("manifest.json");
  expect(Object.keys(exported.files)).not.toContain(".aaw-project.json");
  expect(Object.keys(exported.files)).not.toContain(".aaw-tests/run.mjs");
  expect(Object.keys(exported.files)).not.toContain(
    ".aaw-tests/scenarios.feature",
  );
  expect(exported.skipped).toEqual([]);
});
