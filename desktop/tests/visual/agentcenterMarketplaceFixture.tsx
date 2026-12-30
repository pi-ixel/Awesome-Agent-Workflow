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
const sampleDetails = [
  "## 使用说明",
  "",
  "1. 选择一个工作区。",
  "2. 输入 `sample` 检索文档。",
  "",
  "| 参数 | 说明 |",
  "| --- | --- |",
  "| `name` | 文档名称 |",
  "",
  "[参考文档](https://example.invalid/docs)",
  "",
  "![检索示意图](https://example.invalid/preview.png)",
].join("\n");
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
  ...(
    [
      ["发布检查", "整理发布清单并标记需要人工处理的事项。", "研发效能"],
      ["工作周报", "按项目汇总进展、风险和后续安排。", "办公协作"],
      ["文档归档", "按约定目录和命名规则归档项目资料。", "知识管理"],
      ["需求梳理", "提取需求目标、验收条件及待确认的问题。", "项目管理"],
      ["变更审阅", "找出会影响调用方的接口和行为变化。", "研发效能"],
      ["依赖核对", "核对依赖版本和兼容性，汇总升级范围。", "研发效能"],
      ["数据字典", "从现有模型整理字段含义及取值范围。", "数据分析"],
      ["缺陷归类", "按影响范围归类已登记的缺陷。", "项目管理"],
      ["项目交接", "汇总项目入口、日常操作和已知限制。", "办公协作"],
      ["表格整理", "统一表格格式并标记重复和缺失记录。", "数据分析"],
      ["接口说明", "生成面向调用方的接口说明和使用示例。", "研发效能"],
      ["目录清单", "梳理仓库结构并定位关键文档。", "知识管理"],
      ["任务拆分", "将需求拆成可交付、可验证的任务。", "项目管理"],
      ["测试总结", "汇总用例覆盖、失败原因和复验结果。", "质量保障"],
      ["运营日报", "归整每日指标、异常和备注。", "数据分析"],
      ["会议准备", "按议题整理材料并生成会议议程。", "办公协作"],
      ["需求追踪", "将验收条件关联到对应的代码和用例。", "质量保障"],
      [
        "内网部署巡检与常见问题排查",
        "收集部署状态并梳理常见问题的排查步骤。",
        "质量保障",
      ],
    ] as const
  ).map(([name, description, category], index) => ({
    ...item,
    id: `market-example-${index}`,
    name,
    description,
    publisher: "示例团队",
    categories: [category],
    downloads: 140 + index * 47,
    rating: 4.2 + (index % 8) / 10,
  })),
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
        const pageSize = 10;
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
              content: entry === item ? sampleDetails : entry.description,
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
              onOpenExternal={(url) => {
                document.body.dataset.openedUrl = url;
                return Promise.resolve();
              }}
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
