/** Bot 三明治分层形象：存盘解析、按岗位推荐与避重、图层渲染与定制弹窗。 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  defaultAvatarLayers,
  parseBot,
  parseLook,
  type BotLook,
} from "../../../src/plugins/supervisor/bots/model.ts";
import { createPlans } from "../../../src/plugins/supervisor/bots/plans.ts";
import { createMemoryDocs } from "../../../src/plugins/supervisor/storage/docs.ts";
import { BotFace } from "../../../src/plugins/supervisor/ui/fox/BotFace.tsx";
import {
  freeLook,
  isSameLook,
  layersOf,
  lookFromLayers,
  mainDefaultLook,
  roleKits,
} from "../../../src/plugins/supervisor/ui/fox/faces.ts";
import { FacePicker } from "../../../src/plugins/supervisor/ui/settings/FacePicker.tsx";

describe("BotLook 解析与兼容", () => {
  it("保留旧版 face/tint 与自定义图片，新增 layers 严格校验缺省回退", () => {
    expect(parseLook({ face: "wave", tint: "rose" })).toEqual({
      face: "wave",
      tint: "rose",
    });
    expect(
      parseLook({
        face: "smile",
        tint: "blue",
        layers: {
          bg: "sky",
          outfit: "labcoat",
          hat: "cap",
          eyewear: "monocle",
          expr: "think",
          iris: "amber",
          prop: "magnifier",
          earpiece: "cyan",
          tail: false,
        },
      }),
    ).toEqual({
      face: "smile",
      tint: "blue",
      layers: {
        bg: "sky",
        outfit: "labcoat",
        hat: "cap",
        eyewear: "monocle",
        expr: "think",
        iris: "amber",
        prop: "magnifier",
        earpiece: "cyan",
        tail: false,
      },
    });
    // 未知值安全回退，不崩整个 Bot 读取。
    const parsed = parseBot({
      id: "bot-1",
      name: "测试",
      look: {
        face: "smile",
        tint: "lilac",
        layers: { bg: "unknown", outfit: "invalid", tail: "bad" },
      },
    });
    expect(parsed?.look.layers).toEqual(defaultAvatarLayers);
  });

  it("旧版 BotLook 能平滑映射成初始图层继续微调", () => {
    const mapped = layersOf({ face: "think", tint: "green" });
    expect(mapped.bg).toBe("mint");
    expect(mapped.expr).toBe("think");
    expect(mapped.outfit).toBe("trench");
  });
});

describe("按岗位自动推荐与防撞脸", () => {
  it("按名字、职责和工作范围匹配对应的专职岗位套装", () => {
    const dev = freeLook([], {
      name: "前端开发",
      duty: "负责需求实现与代码重构",
    });
    const review = freeLook([], {
      name: "CR 把关",
      duty: "负责代码审查和挑错",
    });
    const qa = freeLook([], { name: "质量测试", takes: ["回归验收"] });
    const writer = freeLook([], { name: "周报", duty: "每周写一份总结汇报" });
    expect(dev.layers).toEqual(roleKits.find((k) => k.id === "dev")!.layers);
    expect(review.layers).toEqual(
      roleKits.find((k) => k.id === "review")!.layers,
    );
    expect(qa.layers).toEqual(roleKits.find((k) => k.id === "qa")!.layers);
    expect(writer.layers).toEqual(
      roleKits.find((k) => k.id === "writer")!.layers,
    );
  });

  it("同岗位建第二个 Bot 时保留岗位穿搭但自动换底色避重；建满 15 个也不撞脸", () => {
    const first = freeLook([], { name: "测试A", duty: "回归测试" });
    const second = freeLook([first], { name: "测试B", duty: "回归测试" });
    expect(second.layers?.outfit).toBe(first.layers?.outfit);
    expect(second.layers?.bg).not.toBe(first.layers?.bg);
    expect(isSameLook(first, second)).toBe(false);

    const used: BotLook[] = [];
    for (let i = 0; i < 15; i += 1) {
      const next = freeLook(used);
      expect(used.some((item) => isSameLook(item, next))).toBe(false);
      used.push(next);
    }
  });
});

describe("BotFace 三明治叠层渲染", () => {
  it("正常叠放各层；手持放大镜时隐藏平放左爪；思考表情裁切虹膜；闭眼不叠虹膜", () => {
    const base = lookFromLayers({
      bg: "amber",
      outfit: "trench",
      hat: "beret_camel",
      eyewear: "monocle",
      expr: "think",
      iris: "amber",
      prop: "magnifier",
      earpiece: "none",
      tail: true,
    });
    const { container, rerender } = render(<BotFace look={base} size="card" />);
    const root = container.querySelector('[data-bot-face="layered"]');
    expect(root).not.toBeNull();
    expect(root?.getAttribute("data-bot-outfit")).toBe("trench");
    const imgs = [...container.querySelectorAll("img")];
    // 尾 + 穿搭 + 下巴头 + 虹膜 + 右爪 + 放大镜(含左爪) + 单片镜 + 贝雷帽 = 8 层
    expect(imgs).toHaveLength(8);
    expect(
      imgs.some((img) => img.style.clipPath === "inset(56.5% 0 0 0)"),
    ).toBe(true);

    // 切到闭眼 + 键盘：隐藏虹膜，恢复平放左爪 + 右爪。
    const chill = lookFromLayers({
      ...base.layers!,
      expr: "chill",
      prop: "keyboard",
      hat: "none",
      eyewear: "none",
      tail: false,
    });
    rerender(<BotFace look={chill} size="tiny" />);
    // 穿搭 + 头 + 键盘 + 左爪 + 右爪 = 5 层
    expect(container.querySelectorAll("img")).toHaveLength(5);
  });

  it("旧版正装白狐保持原色干净展示，不再叠加 hue-rotate 滤镜", () => {
    const { container } = render(
      <BotFace look={{ face: "suit", tint: "rose" }} size="hero" />,
    );
    expect(container.querySelector('[data-bot-face="suit"]')).not.toBeNull();
    expect(container.innerHTML).not.toContain("hue-rotate");
  });
});

describe("FacePicker 定制弹窗与稿子换形象", () => {
  it("支持岗位推荐、自由拼接、取消不生效、应用一次提交以及 Supervisor 恢复正装", () => {
    const onChange = vi.fn();
    render(
      <FacePicker look={mainDefaultLook} isMain={true} onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "换形象" }));
    const dialog = screen.getByRole("dialog", { name: "形象" });

    // 先选一套岗位推荐，然后点取消，不应触发 onChange。
    fireEvent.click(within(dialog).getByRole("button", { name: "代码审查" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onChange).not.toHaveBeenCalled();

    // 重新打开，选岗位推荐 -> 切到自由拼接换穿搭和道具 -> 点应用，只提交一次。
    fireEvent.click(screen.getByRole("button", { name: "换形象" }));
    const reopened = screen.getByRole("dialog", { name: "形象" });
    fireEvent.click(within(reopened).getByRole("button", { name: "研发开发" }));
    fireEvent.click(within(reopened).getByRole("button", { name: "自由拼接" }));
    fireEvent.click(within(reopened).getByRole("button", { name: "白大褂" }));
    fireEvent.click(within(reopened).getByRole("button", { name: "咖啡杯" }));
    fireEvent.click(within(reopened).getByRole("button", { name: "应用" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const committed = onChange.mock.calls[0]![0] as BotLook;
    expect(committed.layers?.outfit).toBe("labcoat");
    expect(committed.layers?.prop).toBe("coffee");
  });

  it("新建稿子时可直接改形象，改稿与重启后都保留", async () => {
    const docs = createMemoryDocs();
    const create = vi.fn(({ config }) =>
      Promise.resolve({ ...config, id: "bot-made" } as never),
    );
    const open = () =>
      createPlans({ docs, lifecycle: { create }, scheduleText: () => "" });
    const plans = open();
    const initial = freeLook([], { name: "周报", duty: "写周报" });
    await plans.put({
      threadId: "new-bot-look",
      name: "周报",
      duty: "写周报",
      look: initial,
      parts: [{ name: "周报", use: "写周报时", lines: [{ text: "先写结论" }] }],
      takes: ["周报"],
      leaves: [],
      tools: ["sessions"],
      basics: [],
      sources: [],
      asks: [],
      timers: [],
      said: 1,
      saidFirst: 1,
    });
    const custom = lookFromLayers({
      ...initial.layers!,
      hat: "crown",
      bg: "indigo",
    });
    plans.setLook("new-bot-look", custom);
    expect(plans.get("new-bot-look")?.look).toEqual(custom);
    await plans.settled();

    const reloaded = open();
    await reloaded.load();
    expect(reloaded.get("new-bot-look")?.look).toEqual(custom);
  });
});
