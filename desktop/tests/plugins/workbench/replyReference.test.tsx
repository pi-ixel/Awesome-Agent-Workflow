import { expect, it, vi } from "vitest";
import { createTestProjectWorkbench } from "../../helpers/projectWorkbench.tsx";
import type { NavigationTarget } from "../../../src/plugins/workbench/types.ts";

function pauseInspection() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

it("shares the SSH limit across projects and checks the working directory once per reply", async () => {
  const fixture = createTestProjectWorkbench({});
  const { workbench } = fixture;
  const gate = pauseInspection();
  const root = "//aaw-remote/first/repo";
  const secondRoot = "//aaw-remote/second/repo";
  const stat = vi.fn(async (path: string): Promise<NavigationTarget> => {
    await gate.promise;
    return { path, kind: path.endsWith("/repo") ? "directory" : "file" };
  });
  workbench.register("pathInspectors", { id: "filesystem", inspect: stat });
  workbench.register("pathScopes", {
    id: "ssh",
    associatedRoot: () => undefined,
    connectionKey: () => "same-connection",
  });
  workbench.register("pathResolvers", {
    id: "docs",
    label: "文件",
    supports: (target) =>
      target.kind === "file" && !target.path.endsWith("unsupported"),
    resolve: () => ({ id: "sample", kind: "file" }),
  });
  const cancelled = new AbortController();
  const signal = new AbortController().signal;
  try {
    const first = workbench.createReferenceInspector(root, root);
    const second = workbench.createReferenceInspector(secondRoot, secondRoot);
    const pending = [
      first("/repo/one.ts", signal),
      first("/repo/two.ts", signal),
      second("/repo/hidden.ts", cancelled.signal),
      second("/repo/unsupported", signal),
      second("//aaw-remote/other/repo/no.ts", signal),
    ];
    await vi.waitFor(() => expect(stat.mock.calls).toEqual([[root]]));
    cancelled.abort();
    gate.resolve();
    expect(await Promise.all(pending)).toEqual([
      { path: root + "/one.ts", kind: "file" },
      { path: root + "/two.ts", kind: "file" },
      null,
      null,
      null,
    ]);
    expect(stat.mock.calls.map(([path]) => path)).toEqual([
      root,
      root + "/one.ts",
      root + "/two.ts",
      secondRoot,
      secondRoot + "/unsupported",
    ]);
  } finally {
    gate.resolve();
    fixture.dispose();
  }
});

it("runs at most four local checks and discards a result after its reply is cancelled", async () => {
  const fixture = createTestProjectWorkbench({});
  const { workbench } = fixture;
  const gate = pauseInspection();
  const root = "D:/repo";
  const stat = vi.fn(async (path: string): Promise<NavigationTarget> => {
    if (path !== root) await gate.promise;
    return { path, kind: path === root ? "directory" : "file" };
  });
  workbench.register("pathInspectors", { id: "filesystem", inspect: stat });
  workbench.register("pathResolvers", {
    id: "docs",
    label: "文件",
    supports: () => true,
    resolve: () => ({ id: "sample", kind: "file" }),
  });
  const controller = new AbortController();
  try {
    const inspect = workbench.createReferenceInspector(root, root);
    const pending = Array.from({ length: 12 }, (_, index) =>
      inspect(root + "/" + index + ".ts", controller.signal),
    );
    await vi.waitFor(() => expect(stat).toHaveBeenCalledTimes(5));
    controller.abort();
    gate.resolve();
    expect(await Promise.all(pending)).toEqual(Array<null>(12).fill(null));
    expect(stat).toHaveBeenCalledTimes(5);
  } finally {
    gate.resolve();
    fixture.dispose();
  }
});
