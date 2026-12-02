import { createRoot } from "react-dom/client";
import { useState } from "react";
import type { MarketplaceHost } from "../../src/contracts/marketplace/types.ts";
import { MarketPage } from "../../src/plugins/marketplace/ui/MarketPage.tsx";
import {
  CapabilityPage,
  type CapabilityView,
} from "../../src/shared/ui/CapabilityPage.tsx";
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
  tags: ["文档", "检索"],
  categories: ["知识管理"],
  downloads: 1284,
  rating: 4.8,
};
const entries = [
  item,
  {
    ...item,
    id: "meeting-notes",
    name: "会议纪要",
    version: "1.2.0",
    publisher: "示例团队",
    description: "从讨论记录中提取待办、负责人和交付时间。",
  },
  {
    ...item,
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
      list: (keyword, page) => {
        const matches = entries.filter((row) =>
          `${row.name} ${row.description}`.includes(keyword),
        );
        const pageSize = 2;
        return Promise.resolve({
          entries: matches.slice((page - 1) * pageSize, page * pageSize),
          more: matches.length > page * pageSize,
          total: matches.length,
          pageSize,
        });
      },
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
          command: null,
          credentials: kind === "mcp" ? ["authorization"] : [],
        }),
      install: () => Promise.resolve(item.id),
      discard: () => Promise.resolve(),
      close: () => Promise.resolve(),
    }),
};

const checkCodeAgent = () => Promise.resolve(true);

function MarketplaceFixture() {
  const [view, setView] = useState<CapabilityView>("local");
  const [installed, setInstalled] = useState("");
  const title = kind === "skill" ? "技能" : "MCP";
  return (
    <div className="h-dvh">
      <CapabilityPage
        title={title}
        localLabel={kind === "skill" ? "本地技能" : "本地 MCP"}
        sectionLabel={`${title}管理`}
        marketplace={{
          value: view,
          onChange: setView,
          content: (
            <MarketPage
              host={host}
              kind={kind}
              checkCodeAgent={checkCodeAgent}
              onConfigure={() => {}}
              onSearch={() => {}}
              onInstalled={() => {}}
              onViewLocal={(name) => {
                setInstalled(name);
                setView("local");
              }}
            />
          ),
        }}
      >
        <p className="p-6">{installed || `本地${title}列表`}</p>
      </CapabilityPage>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<MarketplaceFixture />);
