import type { SessionTraceArchive } from "../../../src/contracts/trace/types.ts";

export function chrysFixture(): SessionTraceArchive {
  const turn = "round5",
    actor = { role: "main" };
  const event = (
    event_type: string,
    operation_id: string,
    payload: object,
  ) => ({ event_type, turn_id: turn, operation_id, actor, payload });
  const call = (id: string, name: string, path: string) => ({
    type: "function_call",
    call_id: "call-" + id,
    name,
    arguments: { path },
    additional_properties: { _chrys_operation_id: id },
  });
  return {
    partial: false,
    snapshot: {
      state: {
        chrys_trajectory: {
          turn_log: [
            { turn_number: 5, turn_id: turn, opening_item_id: "prompt5" },
            { turn_number: 2, turn_id: "round2", opening_item_id: "prompt2" },
          ],
        },
        messages: [
          {
            role: "user",
            contents: ["检查项目文件"],
            additional_properties: { _chrys_analytics_item_id: "prompt5" },
          },
          {
            role: "user",
            contents: ["你好"],
            additional_properties: { _chrys_analytics_item_id: "prompt2" },
          },
          {
            role: "assistant",
            contents: ["你好！"],
            additional_properties: { _turn_id: "round2" },
          },
          {
            role: "assistant",
            contents: [
              call("read", "read_file", "README.md"),
              call("write", "write_file", "changes.ts"),
              call("edit", "edit_file", "index.ts"),
            ],
            additional_properties: {
              _chrys_operation_id: "exchange",
              _turn_id: turn,
            },
          },
          {
            role: "tool",
            contents: [
              {
                type: "function_result",
                call_id: "call-write",
                result: "旧快照",
              },
              {
                type: "function_result",
                call_id: "call-read",
                result: "文件内容",
              },
            ],
          },
        ],
        chrys_mutations: {
          turns: [
            {
              turn_id: 5,
              mutations: [
                {
                  operation: "modify",
                  provenance: "proven",
                  path: "index.ts",
                  tool_call_id: "call-edit",
                },
                {
                  operation: "modify",
                  provenance: "assumed",
                  path: "changes.ts",
                  tool_call_id: "call-write",
                },
                {
                  operation: "modify",
                  provenance: "foreign",
                  path: "elsewhere.ts",
                },
                {
                  operation: "modify",
                  provenance: "proven",
                  path: "unchanged.ts",
                  before_hash: "same",
                  after_hash: "same",
                },
              ],
            },
          ],
        },
        last_usage: { input_total: 99999 },
      },
    },
    events: [
      event("model.exchange.started", "exchange", {
        request_model: "示例模型",
      }),
      event("model.exchange.finished", "exchange", {
        outcome: "success",
        duration_ms: 824,
        usage: { normalized: { input_total: 20, output_total: 7 } },
      }),
      ...[
        ["read", "read_file", "success"],
        ["write", "write_file", "failed"],
        ["edit", "edit_file", "success"],
      ].flatMap(([id, name, status]) => [
        event("tool.operation.started", id!, {
          tool_name: name,
          parent_model_operation_id: "exchange",
        }),
        event("tool.operation.finished", id!, {
          outcome: status,
          duration_ms: 42,
        }),
      ]),
      event("sub_agent.started", "child-op", {
        invocation_id: "child",
        agent_profile: "探索代理",
      }),
    ],
    children: [],
  };
}
