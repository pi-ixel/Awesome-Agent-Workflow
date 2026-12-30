import { describe, expect, it } from "vitest";
import { renderFlowchartSvg } from "../../src/shared/ui/markdown/flowchartLayout.ts";
import { normalizeConsecutiveMarkdownImageBlocks } from "../../src/shared/ui/markdown/MarkdownImage.tsx";
import { replaceTaskMarker } from "../../src/shared/ui/markdown/readingMarkup.ts";

const palette = {
  ink: "#25344b",
  muted: "#485d77",
  line: "#62768e",
  node: "#fff",
  stage: "#edf3fa",
  border: "#91a7bf",
  amber: "#a66212",
  pass: "#16744a",
  fail: "#ba3650",
};

describe("Markdown 阅读交互", () => {
  it("生成分组、门禁和回退边，并安全转义节点标签", () => {
    const svg = renderFlowchartSvg(
      [
        "flowchart TD",
        "subgraph design[系统设计]",
        "A([开始 & <script>]) --> B{module-design-gate 质量门禁}",
        "B -. Fail .-> A",
        "end",
        "B ==>|Pass| C((完成))",
      ].join("\n"),
      palette,
      14,
    );
    expect(svg).toContain("data-flowchart");
    expect(svg).toContain("data-stage");
    expect(svg).toContain("data-gate");
    expect(svg).toContain("stroke-dasharray");
    expect(svg).toContain(palette.fail);
    expect(svg).toContain(palette.pass);
    expect(svg).toContain("module-design-gate");
    expect(svg).toContain("质量门禁");
    expect(svg).toContain("&amp; &lt;script&gt;");
    expect(svg).not.toContain("<script>");
  });

  it("遇到专用指令或不支持的图类型时将整张图交给 Mermaid", () => {
    expect(
      renderFlowchartSvg("sequenceDiagram\nAlice->>Bob: Hello", palette, 14),
    ).toBeNull();
    expect(
      renderFlowchartSvg(
        "flowchart LR\nA[X] --> B[Y]\nstyle A fill:red",
        palette,
        14,
      ),
    ).toBeNull();
  });

  it("图片合组后仍能找到任务在原文件中的行，编辑仅改变当前标记", () => {
    const text = "![A](a.png)\r\n\r\n![B](b.png)\r\n\r\n- [ ] 复核 $x$\r\n";
    const lines: number[] = [];
    const preview = normalizeConsecutiveMarkdownImageBlocks(text, lines);
    const line = preview
      .split("\n")
      .findIndex((part) => part.startsWith("- [ ]"));
    expect(lines[line]).toBe(5);
    expect(replaceTaskMarker(text, 5, "- [ ] 复核 $x$", true)).toBe(
      text.replace("- [ ]", "- [x]"),
    );
    expect(replaceTaskMarker(text, 5, "- [ ] 文件已变", true)).toBeNull();
  });
});
