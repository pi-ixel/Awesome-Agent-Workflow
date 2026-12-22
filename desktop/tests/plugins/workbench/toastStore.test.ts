/**
 * toast store：入队 / 业务键去重替换 / 手动 dismiss / 栈上限 3。
 */
import { beforeEach, describe, expect, it } from "vitest";

import { createToastStore } from "../../../src/plugins/workbench/feedback/toastStore.ts";

let store: ReturnType<typeof createToastStore>;
beforeEach(() => {
  store = createToastStore();
});

describe("toastStore", () => {
  it("push 入队并给默认变体与时长", () => {
    store.push({ message: "已复制" });
    const [item] = store.view.getState().items;
    expect(item?.message).toBe("已复制");
    expect(item?.variant).toBe("info");
    expect(item?.durationMs).toBe(3000);
    expect(item?.dedupeKey).toBeNull();
  });

  it("同 dedupeKey 的新条目替换旧条目（不堆叠）", () => {
    const { push } = store;
    push({ message: "复制中…", dedupeKey: "copy" });
    push({ message: "已复制", variant: "ok", dedupeKey: "copy" });
    const items = store.view.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0]?.message).toBe("已复制");
  });

  it("无键条目各自独立；dismiss 按 id 移除", () => {
    const { push, dismiss } = store;
    push({ message: "a" });
    push({ message: "b" });
    expect(store.view.getState().items).toHaveLength(2);
    dismiss(store.view.getState().items[0]!.id);
    expect(store.view.getState().items.map((i) => i.message)).toEqual(["b"]);
  });

  it("栈上限 3：新条目顶掉最旧的", () => {
    for (let i = 0; i < 7; i++) {
      store.push({ message: `t${i}` });
    }
    const messages = store.view.getState().items.map((item) => item.message);
    expect(messages).toEqual(["t4", "t5", "t6"]);
  });
});

it("按严重程度计时，同一故障累计次数，不合并不同原因", () => {
  const { push, view } = store;
  push({ variant: "warn", message: "断开" });
  push({ variant: "danger", message: "失败", details: "A" });
  push({ variant: "danger", message: "失败", details: "A" });
  push({ variant: "danger", message: "失败", details: "B" });
  expect(view.getState().items.map((i) => [i.durationMs, i.count])).toEqual([
    [5000, 1],
    [8000, 2],
    [8000, 1],
  ]);
});
it("同业务键进度完成时重置计数，长错误保留完整详情", () => {
  store.push({ message: "安装中", durationMs: 0, dedupeKey: "install" });
  const message = "错误细节".repeat(100);
  store.push({ variant: "danger", message, dedupeKey: "install" });
  expect(store.view.getState().items[0]).toMatchObject({
    count: 1,
    details: message,
    durationMs: 8000,
  });
});
