import { afterEach, expect, it, vi } from "vitest";
import { createDocumentFileHost } from "../../../src/plugins/host/filesystem/documentFiles.ts";
import { createDocuments } from "../../../src/plugins/documents/files/documents.ts";
afterEach(() => { vi.unstubAllGlobals(); });
it("routes only local rules, propagating every denial and refusing disposed requests", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([{ directory: "", content: "root=true" }])
    .mockRejectedValueOnce(new Error("授权已失效"))
    .mockRejectedValueOnce(new Error("授权已失效"));
  expect(createDocumentFileHost(() => false, undefined, invoke))
    .toHaveProperty("editorConfig", undefined);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  const host = createDocumentFileHost(() => false, undefined, invoke);
  const service = createDocuments(host);
  const project = "C:/work",
    path = "C:/work/A.java";
  try {
    await expect(service.editorConfig!(project, path)).resolves.toEqual([
      { directory: "", content: "root=true" },
    ]);
    expect(invoke).toHaveBeenCalledWith("editor_rules", {
      project,
      path,
      kind: "config",
    });
    await expect(service.editorConfig!(project, path)).rejects.toThrow(
      "授权已失效",
    );
    expect(invoke).toHaveBeenCalledWith("editor_rules", {
      project,
      path,
      kind: "config",
    });
    await expect(
      service.editorConfig!("//aaw-remote/test/path", path),
    ).rejects.toThrow("本地项目");
    await expect(service.editorExclusions!(project, path)).rejects.toThrow(
      "授权已失效",
    );
    expect(invoke).toHaveBeenCalledWith("editor_rules", { project, path, kind: "exclusions" });
    await expect(
      service.editorExclusions!("//aaw-remote/test/path", path),
    ).rejects.toThrow("本地项目");
  } finally {
    service.dispose();
  }
  await expect(service.editorConfig!(project, path)).rejects.toThrow(
    "disposed",
  );
  await expect(service.editorExclusions!(project, path)).rejects.toThrow("disposed");
  expect(invoke).toHaveBeenCalledTimes(3);
});
