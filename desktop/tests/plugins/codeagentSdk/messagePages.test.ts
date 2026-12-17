import { expect, it, vi } from "vitest";
import { mergedReply, sdkMessagePage } from "../../helpers/sdkMessagePage.ts";
import { readHistory } from "../../../src/plugins/codeagentSdk/sessions/sessionMessages.ts";
import type { SdkTransport } from "../../../src/plugins/codeagentSdk/sessions/transport.ts";

function message(i: number) {
  return {
    info: { id: "m" + i, sessionID: "s", role: "user" },
    parts: [{ id: "p" + i, type: "text", text: String(i) }],
  };
}

function load(...responses: unknown[]) {
  const request = vi.fn<SdkTransport["request"]>(() => {
    if (!responses.length) throw new Error("多余的翻页请求");
    const response = responses.shift();
    return response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response);
  });
  const result = readHistory(
    { request, subscribe: vi.fn() },
    "/p",
    "s",
    () => true,
  );
  return { request, result };
}

const end = { previous: null, next: null };

it("#737 同会话 73 条消息、43 个片段保留原条目 ID，游标仍按合并消息翻页", async () => {
  const data = Array.from({ length: 73 }, (_, i) =>
    i < 30 ? message(i) : mergedReply("s", "m" + i, "正文"),
  );
  const { result, request } = load(
    sdkMessagePage(data.slice(50), "m50"),
    sdkMessagePage(data.slice(0, 50), null, "m49"),
  );
  expect((await result).entries).toEqual(data);
  expect(request.mock.calls[1]?.[1]).toMatchObject({ before: "m50" });
});

it.each([
  { sessionID: "foreign" },
  { sessionID: "foreign", messageID: "m" },
  { messageID: "" },
  { messageID: 5 },
  { messageID: null },
])("#737 非法片段仍中止整页回放 %o", async (patch) => {
  const row = mergedReply("s", "m", "正文");
  Object.assign(row.parts[0]!, patch);
  await expect(load(sdkMessagePage([message(1), row])).result).rejects.toThrow(
    "片段",
  );
});

it.each([380, 400])(
  "按实测协议倒序读取 %i 条，完整回放恰好请求四次",
  async (size) => {
    const all = Array.from({ length: size }, (_, i) => message(i));
    const pages: ReturnType<typeof sdkMessagePage>[] = [];
    for (let stop = size; stop > 0; stop -= 100) {
      const data = all.slice(Math.max(0, stop - 100), stop);
      pages.push(
        sdkMessagePage(
          data,
          stop > 100 ? data[0]!.info.id : null,
          stop === size ? null : data.at(-1)!.info.id,
        ),
      );
    }
    const { request, result } = load(...pages);
    expect((await result).entries).toEqual(all);
    expect(request.mock.calls).toEqual(
      pages.map((_, i) => [
        "session.messages",
        {
          directory: "/p",
          sessionID: "s",
          limit: 100,
          ...(i > 0 && { before: "m" + (size - i * 100) }),
        },
      ]),
    );
  },
);

it("短页有 previous 仍须翻页，跨页重叠按 ID 去重并保留较新内容", async () => {
  const { result } = load(
    { data: [message(2), message(3)], cursor: { previous: "m2", next: null } },
    {
      data: [message(1), { ...message(2), parts: [] }],
      cursor: { previous: null, next: "m2" },
    },
  );
  expect((await result).entries).toEqual([message(1), message(2), message(3)]);
});

it("首次读取空会话只发一次请求", async () => {
  const { result, request } = load({ data: [], cursor: end });
  expect((await result).entries).toEqual([]);
  expect(request).toHaveBeenCalledOnce();
});

it.each([
  { page: [], reason: "消息接口格式不兼容" },
  { page: { data: [] }, reason: "消息接口格式不兼容" },
  {
    page: { data: [message(1)], cursor: { previous: 0, next: null } },
    reason: "消息接口格式不兼容",
  },
  { page: { data: [null], cursor: end }, reason: "消息格式" },
  { page: sdkMessagePage([message(1)], "m2"), reason: "页边界" },
  { page: sdkMessagePage([message(1)], null, "m1"), reason: "页边界" },
  {
    page: sdkMessagePage([{ info: { id: "m1", sessionID: "s" }, parts: [] }]),
    reason: "消息格式",
  },
  {
    page: sdkMessagePage([
      {
        ...message(1),
        parts: [{ id: "p1", type: "text", text: "内容", messageID: "other" }],
      },
    ]),
    reason: "消息片段",
  },
  {
    page: { data: [{ ...message(1), parts: null }], cursor: end },
    reason: "消息格式",
  },
  {
    page: {
      data: [{ info: { id: "m1", sessionID: "foreign" }, parts: [] }],
      cursor: end,
    },
    reason: "会话",
  },
])("异常响应不能视为正常空页 $reason", async ({ page, reason }) => {
  await expect(load(page).result).rejects.toThrow(reason);
});

it.each([
  { page: { data: [], cursor: end }, why: "无效游标返回 HTTP 200 空页" },
  {
    page: { data: [message(2)], cursor: { previous: "m2", next: "m2" } },
    why: "重复游标",
  },
  { page: new Error("transport error"), why: "读取中断" },
])("$why 时禁止将末页当作完整历史", async ({ page }) => {
  const { result, request } = load(
    { data: [message(2)], cursor: { previous: "m2", next: null } },
    page,
  );
  await expect(result).rejects.toThrow(/历史未完整加载.*重试/);
  expect(request).toHaveBeenCalledTimes(2);
});
