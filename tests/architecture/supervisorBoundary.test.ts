import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../src/plugins");
const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => /\.tsx?$/.test(file))
  .map((path) => ({ path, text: readFileSync(resolve(root, path), "utf8") }));
const own = files.filter(({ path }) => path.startsWith("supervisor/"));

it("Supervisor 能用别的插件，别的插件不认识它", () => {
  // 实验性功能只有它的开关名。
  const others = files.filter(
    ({ path }) =>
      !path.startsWith("supervisor/") && !path.startsWith("experiments/"),
  );
  expect(
    others
      .filter(({ text }) =>
        /plugins\/supervisor|\/supervisor\/|\.supervisor\b/.test(text),
      )
      .map(({ path }) => path),
  ).toEqual([]);
});

it("可有可无的插件只从各自的目录接入，不散在各处", () => {
  for (const [plugin, home] of [
    ["taskBoard", "supervisor/board/"],
    ["workflow", "supervisor/workflows/"],
  ] as const) {
    const outside = own
      .filter(({ path }) => !path.startsWith(home))
      .filter(({ text }) => new RegExp(`/${plugin}/service\\.ts`).test(text))
      .map(({ path }) => path);
    expect(outside, plugin).toEqual([]);
  }
  const entry = own.find(({ path }) => path === "supervisor/index.ts")!.text;
  const [, required = ""] = /\binject = \[([^\]]*)\]/.exec(entry)!;
  expect(required).not.toMatch(/taskBoard|workflow/);
});

it("只请别的插件改，不直接动它们的状态", () => {
  const writes = own.flatMap(({ path, text }) =>
    [
      ...text.matchAll(
        /\b(?:scheduledTasks|taskBoard|project|workbench|agents|sessions)(?:\.\w+)*\.setState\(/g,
      ),
    ].map(([call]) => `${path} -> ${call}`),
  );
  expect(writes).toEqual([]);
});
