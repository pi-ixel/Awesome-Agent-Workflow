import { describe, expect, it } from "vitest";
import {
  browserAddressLabel,
  browserObservationUrl,
  browserTabLabel,
  calculateBrowserBounds,
  changeBrowserPageZoom,
  normalizeBrowserAddressInput,
  normalizeBrowserNavigationTarget,
} from "../../../src/plugins/browser/domain/model.ts";

describe("地址栏与标签显示", () => {
  it.each([
    ["www.baidu.com", "https://www.baidu.com/"],
    ["example.test/a#b", "https://example.test/a#b"],
    ["localhost:1420/", "http://localhost:1420/"],
    ["127.0.0.1:8080/work", "http://127.0.0.1:8080/work"],
    ["[::1]:9000", "http://[::1]:9000/"],
    ["http://example.test/", "http://example.test/"],
    ["file:///D:/site/index.html", "file:///D:/site/index.html"],
  ])("补全地址栏输入 %s", (input, expected) => {
    expect(normalizeBrowserAddressInput(input, true)).toEqual({ url: expected });
  });

  it("地址栏补全仍遵守协议准入，正文不当网址", () => {
    expect(normalizeBrowserAddressInput("输入一段文本", true).error).toBe("INVALID_URL");
    expect(normalizeBrowserAddressInput("javascript:alert(1)", true).error).toBe("NAVIGATION_DENIED");
    expect(normalizeBrowserAddressInput("file:///D:/site/index.html", false).error).toBe("NAVIGATION_DENIED");
  });

  it.each([
    ["https://example.test:8443/a?b=2#part", "example.test:8443/a?b=2#part"],
    ["http://localhost:1420/", "localhost:1420/"],
    ["file:///D:/site/demo%20page.html?mode=1#part", "D:\\site\\demo page.html?mode=1#part"],
    ["file:///tmp/sample.html", "/tmp/sample.html"],
    ["https://", "https://"],
  ])("简化地址 %s", (url, expected) => {
    expect(browserAddressLabel(url)).toBe(expected);
  });

  it("有标题优先显示标题，缺失时按来源回退", () => {
    expect(browserTabLabel("  工具页面 ", "https://example.test/a")).toBe("工具页面");
    expect(browserTabLabel(null, "https://example.test:8443/detail")).toBe("example.test");
    expect(browserTabLabel(" ", "file:///D:/site/demo%20page.html?debug=1")).toBe("demo page.html");
    expect(browserTabLabel(null, "about:blank")).toBe("新标签页");
  });
});

describe("TD-02-U01/U09 导航准入与历史", () => {
  it.each(["file:///tmp/a", "javascript:alert(1)", "data:text/html,a"])(
    "拒绝受限协议 %s",
    (target) => {
      expect(normalizeBrowserNavigationTarget(target).error).toBe(
        "NAVIGATION_DENIED",
      );
    },
  );

});

describe("TD-02-U02/U08 布局与缩放", () => {
  it("页面缩放保留上下限并能恢复默认值", () => {
    expect(changeBrowserPageZoom(1, "in")).toBe(1.1);
    expect(changeBrowserPageZoom(0.25, "out")).toBe(0.25);
    expect(changeBrowserPageZoom(3, "in")).toBe(3);
    expect(changeBrowserPageZoom(1.1, "reset")).toBe(1);
  });

  it("布局换算拒绝零尺寸并使用当前 DPI", () => {
    expect(
      calculateBrowserBounds({ x: 10, y: 20, width: 300, height: 200 }, 1.5),
    ).toEqual({
      x: 15,
      y: 30,
      width: 450,
      height: 300,
    });
    expect(() =>
      calculateBrowserBounds({ x: 0, y: 0, width: 0, height: 200 }, 1),
    ).toThrow("INVALID_BOUNDS");
  });
});

describe("TD-08-B08 页面上下文脱敏", () => {
  it("只向 Agent 提供无凭据、查询和片段的 URL", () => {
    expect(
      browserObservationUrl(
        "https://user:password@a.test/path?token=secret#private",
      ),
    ).toBe("https://a.test/path");
    expect(browserObservationUrl("not-a-url")).toBe("about:blank");
  });
});

describe("TD-07-U08 标签恢复", () => {
  it("只恢复合法 URL，保留重复标签及其选中位置", async () => {
    const { createBrowserRestorePlan } =
      await import("../../../src/plugins/browser/domain/model.ts");
    expect(
      createBrowserRestorePlan([
        "https://a.test",
        "https://a.test",
        "file:///tmp/a",
        "javascript:alert(1)",
        "file:///D:/site/index.html",
        "http://127.0.0.1:5173/",
        "about:blank",
      ].map((url, index) => ({ id: String(index), url })), "5"),
    ).toEqual({
      urls: ["https://a.test", "https://a.test", "http://127.0.0.1:5173/", "about:blank"],
      activeIndex: 2,
    });
  });
});
