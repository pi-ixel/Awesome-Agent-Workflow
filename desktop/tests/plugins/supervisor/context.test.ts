import { expect, test, vi } from "vitest";
import type { HostStorage } from "../../../src/plugins/host/types.ts";
import { readSessionContext } from "../../../src/plugins/supervisor/sessions/context.ts";

test("上下文占用按写入时的路径写法去读，大小写和斜杠不同也读得到", async () => {
  const request = vi.fn(() => Promise.resolve({ capacity: 100, used: 90 }));
  const storage = {
    managed: { available: () => true, request },
  } as unknown as HostStorage;
  await expect(
    readSessionContext(storage, {
      workspace: "C:\\Users\\Me\\supervisor",
      agent: "codex",
      session: "s-1",
    }),
  ).resolves.toEqual({ capacity: 100, used: 90 });
  expect(request).toHaveBeenCalledWith("usage_context_read", {
    workspace: "c:/users/me/supervisor",
    agent: "codex",
    session: "s-1",
  });
});
