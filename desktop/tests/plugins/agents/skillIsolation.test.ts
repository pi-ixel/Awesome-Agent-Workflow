/* eslint-disable @typescript-eslint/require-await -- 异步协议替身。 */
import { expect, it, vi } from "vitest";
import { icodeSkillIsolation } from "../../../src/plugins/agents/enhancements/icode/skillIsolation.ts";

it("验证实际技能来源和固定模型，不能接受同名的原目录或额外技能", async () => {
  const request = vi.fn(async (method: string): Promise<unknown> =>
    method === "_chrys/session_runtime"
      ? { modelProfileId: "m" }
      : { skillDetails: [{ name: "test", source: "C:/snapshot/test" }] },
  );
  await expect(
    icodeSkillIsolation.verify(
      request,
      "s",
      { name: "test", path: "C:\\snapshot\\test" },
      "m",
    ),
  ).resolves.toBeUndefined();
  await expect(
    icodeSkillIsolation.verify(
      request,
      "s",
      { name: "test", path: "C:/original/test" },
      "m",
    ),
  ).rejects.toThrow("不一致");
  await expect(
    icodeSkillIsolation.verify(request, "s", null, "m"),
  ).rejects.toThrow("不一致");
  await expect(
    icodeSkillIsolation.verify(request, "s", null, "other-model"),
  ).rejects.toThrow("模型");
  request.mockImplementation(async () => ({
    modelProfileId: "m",
    skillDetails: [],
  }));
  await expect(
    icodeSkillIsolation.verify(request, "s", null, "m"),
  ).resolves.toBeUndefined();
});
