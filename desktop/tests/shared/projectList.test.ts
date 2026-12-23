import { describe, expect, it } from "vitest";
import { pathKey } from "../../src/shared/panelPaths.ts";
import { listProjects } from "../../src/shared/projectList.ts";

const workspace = {
  activePath: "D:\\app",
  selectedPath: "D:\\app",
  pinnedPaths: ["D:\\one\\web", "C:\\private"],
  recentWorkspaces: [{ path: "D:\\two\\web" }, { path: "d:\\app" }],
  privatePaths: ["C:\\private"],
  projectFolders: { [pathKey("D:\\app")]: { name: "订单后台" } },
};

describe("选项目", () => {
  it("显示项目名，去重，不列私有工作区；重名的带上位置", () => {
    expect(listProjects(workspace).options().map(({ label }) => label)).toEqual([
      "订单后台",
      "web（D:\\one\\web）",
      "web（D:\\two\\web）",
    ]);
  });

  it("当前项目不在列表里时也能看到", () => {
    expect(listProjects(undefined).options("D:\\old")).toEqual([
      { value: "D:\\old", label: "old" },
    ]);
  });
});
