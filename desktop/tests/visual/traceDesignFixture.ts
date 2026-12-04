import type { SessionTraceArchive } from "../../src/contracts/trace/types.ts";

const rounds: [string, [string, string | null, number, number][]][] = [
  [
    "启动一个子代理",
    [
      ["确认仓库范围", null, 0, 1420],
      ["定位会话入口", null, 1550, 2100],
      ["仓库结构勘察", "Explore", 1820, 7680],
    ],
  ],
  ["继续检查工作流", [["定位工作流定义", null, 0, 2150]]],
  ["这个参数是什么意思？", [["确认参数来源", null, 0, 1380]]],
  [
    "看一下今天的项目变更",
    [
      ["核对提交范围", null, 0, 4920],
      ["梳理模块边界", "Explore", 1500, 6340],
    ],
  ],
  [
    "检查缺失的文件",
    [
      ["读取架构索引", "Verify", 0, 2340],
      ["查找替代入口", null, 2410, 1920],
    ],
  ],
  [
    "用三句话总结仓库定位",
    [
      ["核对文档入口", "Explore", 0, 2490],
      ["整理仓库定位与入口", null, 2620, 3180],
    ],
  ],
];

// 通过生产 Chrys 解析器渲染设计用例，所有数据均为示例。
export function inspectorDesignFixture(
  includeNewRound = false,
): SessionTraceArchive {
  const messages: object[] = [],
    events: object[] = [],
    children: object[] = [];
  const sample: typeof rounds = includeNewRound
    ? [...rounds, ["核对工作台启动方式", [["确认启动命令", null, 0, 1620]]]]
    : rounds;
  const turn_log = sample.map(([topic, steps], r) => {
    const turn_id = "round-" + r;
    const opening_item_id = turn_id + "-prompt";
    messages.push({
      role: "user",
      contents: [topic],
      additional_properties: { _chrys_analytics_item_id: opening_item_id },
    });
    for (const [i, [title, agent, offset, duration]] of steps.entries()) {
      const id = turn_id + "-step-" + i,
        origin = Date.UTC(2026, 10, 30, 12, r);
      const at = (ms: number) => new Date(origin + ms).toISOString();
      const actor = agent
        ? { role: "sub_agent", invocation_id: id }
        : { role: "main" };
      const failed = agent === "Verify",
        outcome = failed ? "failed" : "success";
      if (agent)
        events.push({
          event_type: "sub_agent.started",
          turn_id,
          occurred_at: at(offset),
          payload: { invocation_id: id, agent_profile: agent },
        });
      events.push({
        event_type: "model.exchange.finished",
        turn_id,
        actor,
        operation_id: id,
        occurred_at: at(offset + duration),
        payload: {
          duration_ms: duration,
          outcome,
          response_model: "示例模型",
          usage:
            r === 2
              ? undefined
              : {
                  normalized: {
                    input_total: 21000 + r,
                    output_total: 603,
                    cache_read: 16128,
                  },
                },
        },
      });
      const last = r === rounds.length - 1 && i === steps.length - 1;
      const contents: object[] = [{ type: "text", text: title }];
      if (last)
        contents.push(
          {
            type: "text_reasoning",
            text: "先核对三个入口，再按工作台、工作流和使用说明归纳。",
          },
          {
            type: "text",
            text: "AAW 把工作流技能、命令行工具和 Desktop 工作台放在同一个仓库。\n\n- **桌面工作台**　项目结构和插件入口见 `desktop/AGENTS.md`。\n- **工作流技能**　阶段与命令入口在 `skills/aaw-workflow/`。\n- **使用说明**　从 `README.md` 进入对应模块。",
          },
        );
      const records: object[] = [
        {
          role: "assistant",
          contents,
          additional_properties: { _chrys_operation_id: id, _turn_id: turn_id },
        },
      ];
      if (last || failed) {
        contents.push({
          type: "function_call",
          call_id: id + "-read",
          name: "read_file",
          arguments: {
            path: failed ? "docs/architecture/index.md" : "desktop/AGENTS.md",
          },
        });
        records.push({
          role: "tool",
          contents: [
            {
              type: "function_result",
              call_id: id + "-read",
              result: failed ? undefined : "已核对 Desktop 工作台的入口。",
              exception: failed ? "未找到文件" : undefined,
            },
          ],
          additional_properties: { _turn_id: turn_id },
        });
      }
      if (agent)
        children.push({
          meta: { invocation_id: id, agent_profile: agent, status: outcome },
          state: { messages: records },
        });
      else messages.push(...records);
    }
    return { turn_number: r + 1, turn_id, opening_item_id };
  });
  return {
    partial: false,
    snapshot: { state: { messages, chrys_trajectory: { turn_log } } },
    events,
    children,
  };
}
