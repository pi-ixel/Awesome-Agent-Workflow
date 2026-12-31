/**
 * 工作流工具的定义（ADR 042）。每个会话新建时就带上这一组，和任务看板等工具一样。
 *
 * 清单在会话里不会再变，所以 submit_workflow_result 的 result 是通用对象：各步骤要交
 * 哪些字段写在工单里，引擎收到后照着校验并说明哪里不对。工具由引擎执行
 * （result_channel.rs），这里的名字和参数要与它一致。
 */
import type { AgentToolDefinition, AgentToolSet } from "../../host/types.ts";

const string = (description: string) => ({ type: "string", description });
const tool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, unknown>> = {},
  required: readonly string[] = [],
  isReadOnly = false,
): AgentToolDefinition => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  },
  ...(isReadOnly ? { annotations: { readOnlyHint: true } } : {}),
});

export const WORKFLOW_TOOL_SERVER = "aaw-workflow-result";

export const workflowToolSet: AgentToolSet = {
  name: WORKFLOW_TOOL_SERVER,
  instructions:
    "执行 AAW 工作流步骤时用的工具。只在收到工作流的任务说明（工单）后使用；普通对话里没有正在执行的步骤，不要调用。",
  tools: [
    tool(
      "get_workflow_step",
      "执行工作流步骤时，查看这一步的工单（在做什么、要读什么、怎么交付）；带 read 参数时按名字读取本次运行里的内容（如设计、任务计划）的当前版本。",
      { read: string("要读取的内容名，见工单里列出的名字；不填返回工单") },
      [],
      true,
    ),
    tool(
      "read_workflow_knowledge",
      "执行工作流步骤时，按文件名读取这一步关联的知识文档全文（如规范、方法论、检查清单）；不填 name 时返回知识目录索引。",
      {
        name: string(
          "要读取的知识文件名，见工单里的【这一步关联的知识文档】列表；不填返回目录索引",
        ),
      },
      [],
      true,
    ),
    tool(
      "list_workflow_results",
      "列出本次工作流运行已完成节点的结果和字段。",
      {},
      [],
      true,
    ),
    tool(
      "get_workflow_result",
      "按节点和执行序号读取本次工作流运行中的原始结果。",
      { siteId: { type: "string" }, ordinal: { type: "integer" } },
      ["siteId", "ordinal"],
      true,
    ),
    tool(
      "capture_workflow_artifact",
      "执行工作流步骤时，固定本地文件或 HTTP(S) 内容为不可变引用，返回 SHA-256。",
      { reference: { type: "string" } },
      ["reference"],
    ),
    tool(
      "read_workflow_artifact",
      "按不可变引用读取工作流产物的内容片段，返回 UTF-8 文本及 base64。",
      {
        uri: { type: "string" },
        offset: { type: "integer" },
        length: { type: "integer" },
      },
      ["uri"],
      true,
    ),
    tool(
      "aaw_pool_add_questions",
      "执行工作流步骤时，把待确认的问题批量记进这次运行的问题池。只是记录，不会替你向用户提问；普通对话里要提问直接问用户。",
      {
        questions: {
          type: "array",
          description: "问题文本列表",
          items: { type: "string" },
        },
      },
      ["questions"],
    ),
    tool(
      "aaw_pool_answer_question",
      "记录用户对问题池里某个问题的答案。",
      {
        question: string("问题原文"),
        answer: string("答案内容"),
        source: string('"user" 或 "derived"'),
        derivation_note: string("推导依据"),
      },
      ["question", "answer"],
    ),
    tool(
      "aaw_pool_update_answer",
      "修改问题池里已记录问题的答案。",
      {
        question: string("问题原文"),
        answer: string("新答案"),
        reason: string("修改原因"),
      },
      ["question", "answer"],
    ),
    tool(
      "aaw_pool_get_status",
      "获取这次工作流运行的问题池状态。",
      { detail: string('"summary" 或 "full"') },
      [],
      true,
    ),
    tool(
      "submit_workflow_result",
      "交付工作流当前步骤的结果。result 是对象，要填哪些字段见工单里的【要交的结果】。",
      {
        result: {
          type: "object",
          description: "这一步的结果，字段名照工单写",
        },
      },
      ["result"],
    ),
  ],
};
