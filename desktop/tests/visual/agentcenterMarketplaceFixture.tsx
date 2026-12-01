import { createRoot } from "react-dom/client";
import type { MarketplaceHost } from "../../src/contracts/marketplace/types.ts";
import { MarketEntry } from "../../src/plugins/marketplace/ui/MarketEntry.tsx";
import "../../src/shared/styles/index.css";

const params = new URLSearchParams(location.search);
const kind = params.get("kind") === "mcp" ? "mcp" : "skill";
document.documentElement.classList.toggle(
  "theme-warm",
  params.get("theme") !== "dark",
);
const item = {
  id: "market-example",
  name: "示例条目",
  version: "1.0.0",
  publisher: "示例发布商",
  description: "查找和整理说明文档。",
};
const entries = [
  item,
  {
    id: "meeting-notes",
    name: "会议纪要",
    version: "1.2.0",
    publisher: "示例团队",
    description: "从讨论记录中提取待办、负责人和交付时间。",
  },
  {
    id: "knowledge-search",
    name: "知识库检索",
    version: "2.0.0",
    publisher: "示例团队",
    description: "按关键词查找项目文档和内部知识条目。",
  },
];
const host: MarketplaceHost = {
  open: () =>
    Promise.resolve({
      list: (keyword) =>
        Promise.resolve({
          entries: entries.filter((row) =>
            `${row.name} ${row.description}`.includes(keyword),
          ),
          more: false,
        }),
      detail: (id) => {
        const entry = entries.find((row) => row.id === id);
        return entry
          ? Promise.resolve({
              entry,
              content: entry.description,
              incompatible: null,
            })
          : Promise.reject(new Error("示例条目不存在"));
      },
      prepare: () =>
        Promise.resolve({
          id: 1,
          target:
            kind === "skill"
              ? "CodeAgent · ~/.cac/skills/market-example"
              : "CodeAgent · Managed MCP（导入后禁用）",
          files: kind === "skill" ? ["SKILL.md", "references/guide.md"] : [],
          endpoint: kind === "mcp" ? "https://example.com/mcp" : null,
          credentials: kind === "mcp" ? ["authorization"] : [],
        }),
      install: () => Promise.resolve(item.id),
      discard: () => Promise.resolve(),
      close: () => Promise.resolve(),
    }),
};

createRoot(document.getElementById("root")!).render(
  <MarketEntry
    host={host}
    kind={kind}
    checkCodeAgent={() => Promise.resolve(true)}
    onConfigure={() => {}}
    onViewLocal={() => {}}
  />,
);
