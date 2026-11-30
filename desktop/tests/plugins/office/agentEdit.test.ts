import { expect, it, vi } from "vitest";
import { prepareOfficeEdit } from "../../../src/plugins/office/model/agentEdit.ts";
it("拒绝并发覆盖，回复限当前请求且仅应用一次", () => {
  let generation = 0;
  const apply = vi.fn();
  const request = () =>
    prepareOfficeEdit({ description: "周报", apply }, () => generation);
  const stale = request();
  generation++;
  const change = (token: string) =>
    JSON.stringify({ officeEdit: token, value: "交付进展" });
  expect(() => stale.receive(change(stale.token))).toThrow("已编辑");
  expect(apply).not.toHaveBeenCalled();
  const current = request();
  expect(current.receive(change(stale.token))).toBe(false);
  expect(current.receive(change(current.token))).toBe(true);
  expect(current.receive(change(current.token))).toBe(false);
  expect(apply).toHaveBeenCalledTimes(1);
});
