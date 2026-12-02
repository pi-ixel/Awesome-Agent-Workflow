import { createRoot } from "react-dom/client";
import { FilePreview } from "../../src/plugins/documents/ui/FilePreview.tsx";
import { createDocuments } from "../../src/plugins/documents/files/documents.ts";
import "../../src/shared/styles/index.css";

const query = new URLSearchParams(location.search);
document.documentElement.classList.toggle("theme-warm", !query.has("dark"));
const project = "D:/markdown-rendering";
const standalone = query.has("standalone");
const path = `${project}/delivery.${standalone ? "mmd" : "md"}`;
const sample = [
  "# 交付计划 · Delivery plan",
  "",
  "核对本轮交付范围和质量门禁。请先阅读 [项目约定](docs/conventions.md)，再查看 [外部参考](https://example.com/docs)。",
  "",
  "## 交付目标",
  "",
  "> [!NOTE]",
  "> 预览与源码使用同一份文档。修改前先检查 `project-configuration`。",
  "",
  "- [x] 校对 **中英文排版**",
  "- [ ] 核对 *窄栏* 表格与 ~~旧样式~~",
  "  - 确认键盘导航和滚动位置",
  "",
  "| 阶段 | 说明与交付物 | 耗时（秒） |",
  "| :--- | :--- | ---: |",
  "| `sr-design` | 整理需求、关联 [项目约定](docs/conventions.md) 并确认验收边界 | 1.25 |",
  "| `module-design-gate` | 汇总 **检查证据**，发现缺口时回到设计阶段 | 12.80 |",
  "| `task-dev` | 实现并核对长文档排版、源码、横向滚动和任务清单 | 1520 |",
  "",
  "---",
  "",
  "### 本地命令",
  "",
  "```ts title=delivery.ts",
  "// 将新结果写入独立的输出目录",
  'const output: string = "delivery.json";',
  "const retry = 3;",
  "```",
  "",
  "## 工作流",
  "",
  "```mermaid",
  "flowchart TD",
  "  subgraph design[系统设计]",
  "    Start([开始]) --> A[sr-design 需求设计]",
  "    A --> B{module-design-gate 质量门禁}",
  "    B -. Fail .-> A",
  "  end",
  "  subgraph delivery[详细设计与编码]",
  "    C(task-dev 任务实现) ==> D((完成))",
  "  end",
  "  B -->|Pass| C",
  "```",
  "",
  "#### 附件",
  "",
  "![验收结果截图](missing-preview.png)",
].join("\n");
const content = standalone
  ? "flowchart LR\n A[计划] --> B[交付]"
  : query.has("long")
    ? `${sample}\n\n${Array.from({ length: 32 }, (_, index) => sample.replace("交付计划", `交付记录 ${index + 1}`)).join("\n\n")}`
    : sample;

let saved = content;
const documents = createDocuments({
  preview: () =>
    Promise.resolve({
      kind: "text",
      content: saved,
      bytes: saved.length,
      mime: standalone ? "text/plain" : "text/markdown",
    }),
  assetUrl: () => undefined,
  stat: () => Promise.reject(new Error("未提供文件属性")),
  directory: () => Promise.reject(new Error("未提供目录")),
  listWorkspaceFiles: () => Promise.resolve([path]),
  openInFileManager: () => Promise.resolve(),
  saveMarkdown: (_path, content) => {
    saved = content;
    return Promise.resolve();
  },
  watch: () => Promise.resolve(() => {}),
});

createRoot(document.getElementById("root")!).render(
  <div className="flex h-dvh min-h-0 justify-center bg-base p-4">
    <div className="min-h-0 w-full max-w-5xl min-w-0 overflow-hidden rounded-popover border border-line">
      <FilePreview
        documents={documents}
        path={path}
        project={project}
        onOpen={(opened) => {
          document.body.dataset.openedFile = opened;
        }}
        openExternal={(url) => {
          document.body.dataset.openedUrl = url;
          return Promise.resolve();
        }}
      />
    </div>
  </div>,
);
