/** 看板工具的定义：普通会话只看得到自己关联的任务，Supervisor 看得到整个看板。 */
import type { AgentToolDefinition, AgentToolSet } from "../../host/types.ts";

const string = (description: string) => ({ type: "string", description });
const oneOf = (values: readonly string[], description: string) => ({
  type: "string",
  enum: values,
  description,
});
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
  },
  ...(isReadOnly ? { annotations: { readOnlyHint: true } } : {}),
});

/** 普通会话的任务工具。 */
export const sessionToolSet: AgentToolSet = {
  name: "aaw-task-board",
  instructions:
    "本会话可以使用用户的任务看板。会话关联了任务时，用 task_view 查看任务，用 task_update_notes 记下进展或结论，用 task_set_dates 排期，做完时用 task_complete 写完成说明。用户让你记一件待办时用 task_create。",
  tools: [
    tool(
      "task_view",
      "查看本会话关联的任务：标题、状态、项目、日期和备注。会话没有关联任务时会说明。",
      {},
      [],
      true,
    ),
    tool(
      "task_update_notes",
      "更新本会话关联任务的备注，用来记下进展、发现或结论。默认追加一段，mode 为 replace 时整体改写。",
      {
        text: string("要写入的内容"),
        mode: oneOf(["append", "replace"], "append 追加（默认），replace 改写"),
      },
      ["text"],
    ),
    tool(
      "task_set_dates",
      "给本会话关联的任务排期：只给 dueDate 是截止日，再给 startDate 是一段日期；dueDate 留空即清除日期。日期用本地日期 YYYY-MM-DD。",
      {
        dueDate: string("截止日 YYYY-MM-DD；留空清除日期"),
        startDate: string("开始日 YYYY-MM-DD（可选，不晚于截止日）"),
      },
    ),
    tool(
      "task_complete",
      "本会话关联的任务做完时调用：把完成说明追加到备注，任务移到「已完成」。",
      { summary: string("完成说明：做了什么、结果在哪") },
    ),
    tool(
      "task_create",
      "帮用户在任务看板上记一条新的待办（放在「待办」列，归入本会话的项目）。用户让你记下、稍后再做的事情时使用。",
      {
        title: string("任务标题，一句话"),
        notes: string("补充说明（可选）"),
        dueDate: string("截止日 YYYY-MM-DD（可选）"),
        startDate: string("开始日 YYYY-MM-DD（可选，需同时给截止日）"),
      },
      ["title"],
    ),
  ],
};

/** 整个看板的工具，由 Supervisor 并进它自己的一组里。 */
export const boardToolDefinitions: readonly AgentToolDefinition[] = [
  tool(
    "board_list_tasks",
    "按条件查询看板任务（含 id、标题、列、项目、日期、逾期标记与关联会话实时状态）。",
    {
      column: oneOf(
        ["todo", "doing", "done", "open"],
        "按列筛选；open 表示未完成（待办+进行中）",
      ),
      project: string("按项目名或路径筛选；传 none 表示仅看未挂项目的任务"),
      overdueOnly: { type: "boolean", description: "仅看已逾期的未完成任务" },
      dueFrom: string("截止日起始 YYYY-MM-DD（含）"),
      dueTo: string("截止日结束 YYYY-MM-DD（含）"),
      query: string("标题或备注关键词"),
    },
    [],
    true,
  ),
  tool(
    "board_get_task",
    "按 taskId 查看单条任务的完整备注与关联会话列表。",
    { taskId: string("任务 ID") },
    ["taskId"],
    true,
  ),
  tool(
    "board_list_projects",
    "列出桌面端已知项目（名称、路径、未完成任务数），用于准确归类项目。",
    {},
    [],
    true,
  ),
  tool(
    "board_create_task",
    "在看板上新建一条任务。",
    {
      title: string("任务标题，一句话"),
      notes: string("补充说明（可选）"),
      project: string("所属项目路径或名称；留空表示不挂项目"),
      column: oneOf(["todo", "doing", "done"], "目标列，默认 todo"),
      dueDate: string("截止日 YYYY-MM-DD（可选）"),
      startDate: string("开始日 YYYY-MM-DD（可选，需同时给截止日）"),
    },
    ["title"],
  ),
  tool(
    "board_update_task",
    "更新指定任务的标题、备注、所属项目或日期（未传字段保持不变；clearDates 为 true 时清除日期）。",
    {
      taskId: string("任务 ID"),
      title: string("新标题"),
      notes: string("备注内容"),
      notesMode: oneOf(
        ["append", "replace"],
        "append 追加（默认），replace 整体改写",
      ),
      project: string("所属项目路径或名称；传空字符串或 none 取消项目归属"),
      dueDate: string("截止日 YYYY-MM-DD"),
      startDate: string("开始日 YYYY-MM-DD（需有截止日）"),
      clearDates: { type: "boolean", description: "为 true 时清除起止日期" },
    },
    ["taskId"],
  ),
  tool(
    "board_move_task",
    "把指定任务移动到目标列或调整列内顺序（置顶 / 置底 / 插到某任务前）。",
    {
      taskId: string("任务 ID"),
      column: oneOf(["todo", "doing", "done"], "目标列（缺省保留当前列）"),
      position: oneOf(["top", "bottom"], "放到列顶或列底（默认 top）"),
      beforeId: string("放到指定任务之前（优先于 position）"),
    },
    ["taskId"],
  ),
];
