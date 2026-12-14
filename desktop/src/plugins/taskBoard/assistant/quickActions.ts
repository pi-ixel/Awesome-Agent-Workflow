/**
 * Supervisor 快捷指令：内置默认模板 + 用户自定义持久化解析。
 *
 * 用户可自由新增、编辑（如定制日报/周报格式与提示词）、删除或一键恢复默认。
 */

export interface AssistantQuickAction {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  /** true 时仅填入输入框不直接发出，方便用户接着粘贴内容或补充说明。 */
  readonly fillOnly?: boolean;
}

export const DEFAULT_QUICK_ACTIONS: readonly AssistantQuickAction[] = [
  {
    id: "inspect-sessions",
    label: "巡检进行中会话",
    prompt: [
      "请先用 board_list_sessions 和 board_list_tasks 找出当前运行中、待处理、出错、未读或正在推进的会话，再用 board_sessions_overview 批量查看它们的实际进展（如有长会话或报错细节，主动用 board_session_outline / board_session_read 深挖），按以下结构简明汇报：",
      "1. **需要我立刻拍板 / 处理的卡点**：逐条说明具体卡在什么问题或报错、建议怎么回复；",
      "2. **已有明确产出的会话**：一句话概括各自做到了哪一步、是否可以收尾或回写任务备注；",
      "3. **仍在后台推进中**：简述正在做什么。",
      "输出简洁直接，不要暴露内部 ID。",
    ].join("\n"),
  },
  {
    id: "daily-focus",
    label: "梳理今日待办",
    prompt: [
      "请查看当前范围内的未完成任务（必要时用 board_sessions_overview 读取关联会话进展），帮我梳理今天的行动重点，按以下结构简明输出：",
      "1. **优先响应的 Agent 会话**：列出关联会话处于「待处理 / 出错 / 已完成未查看」的任务，结合会话内容说明具体需要我做什么；",
      "2. **逾期与今天到期**：按紧迫程度排序，标出逾期天数和所属项目；",
      "3. **今日建议推进清单**：挑出今天最值得先做的 3～5 项，每项一句话说明优先级理由和下一步动作。",
      "输出简洁直接，不要暴露内部任务 ID；最后可附一句是否需要帮我顺延其余任务。",
    ].join("\n"),
  },
  {
    id: "daily-report",
    label: "生成日报",
    prompt: [
      "请基于当前范围（或我已指定的任务），先读取相关任务的备注，并用 board_sessions_overview 查看关联会话的实际产出（必要时用 board_session_outline / board_session_read 深挖关键轮次），帮我生成一份可直接发送的中文日报：",
      "### 今日进展与已完成",
      "- 按项目分组，用结果导向的简短陈述写出做了什么、达成了什么结果（合并同类零碎项）；",
      "### 进行中与卡点",
      "- 列出仍在推进的核心事项及当前真实进度；若有逾期、阻塞或待确认项，单独标出原因；",
      "### 明日计划",
      "- 列出明天优先推进的 2～4 项关键任务及目标节点。",
      "要求：基于真实进展而不是空泛扩写标题，语气专业简洁、去掉内部 ID；没有内容的小节直接省略。",
    ].join("\n"),
  },
  {
    id: "weekly-report",
    label: "汇总周报",
    prompt: [
      "请基于当前范围（或我已指定的任务），读取任务备注并用 board_sessions_overview 查看关键关联会话的交付结果（必要时深挖关键轮次），整理一份结构清晰、可直接复制发送的周报草稿：",
      "### 一、本周核心成果",
      "- 按项目归类，提炼关键交付与可量化结果，避免逐条照抄琐碎流水账；",
      "### 二、进行中与延期说明",
      "- 说明尚未收尾的重点任务、当前阶段及预计完成时间；",
      "### 三、下周重点计划",
      "- 按优先级列出下周核心目标与关键截止日；",
      "### 四、风险与需协调事项",
      "- 仅在存在真实阻塞、依赖或延期风险时列出，无则省略。",
      "要求：逻辑紧凑、面向团队/管理者可读，不出现内部 ID。",
    ].join("\n"),
  },
  {
    id: "sync-sessions-to-board",
    label: "同步近期会话到看板",
    prompt: [
      "请用 board_list_sessions 和 board_list_tasks 盘点当前项目近期的活跃会话，并用 board_sessions_overview 读取它们的内容摘要：",
      "1. 对于**已关联看板任务**但备注落后的进行中任务，直接用 board_update_task 把最新进展/结论追加到备注；",
      "2. 对于**尚未关联任何看板任务**的实质性工作会话，先列出一份建议纳管清单（建议标题、项目、当前状态与一句话进展），等我确认后再创建到看板。",
    ].join("\n"),
  },
  {
    id: "split-tasks",
    label: "把文字拆成任务",
    prompt: [
      "请先查看已知项目列表，再把下面这段内容拆解为可执行的具体待办并直接创建到看板：",
      "- 每条任务提炼为一句话、动词开头的清晰标题，把背景、细节和验收点写进备注；",
      "- 自动匹配最合适的已有项目（无法确定则留空不挂项目并告知我）；",
      "- 识别文中提到的时间节点，按 YYYY-MM-DD 填好截止日（有跨度时同时填开始日）；",
      "- 创建完成后用简洁清单汇总：任务标题、所属项目、截止日。",
      "",
      "待拆解内容：",
      "",
    ].join("\n"),
    fillOnly: true,
  },
  {
    id: "triage-overdue",
    label: "整理逾期任务",
    prompt: [
      "请查出当前范围内所有已逾期的未完成任务（必要时用 board_sessions_overview 读取关联会话实际进展），按逾期天数从长到短整理：",
      "- 逐条列出：任务名、所属项目、原截止日与逾期天数、当前真实进展；",
      "- 给出具体处理建议（立刻收尾 / 顺延至某日 / 拆小推进 / 确认是否已完成）；",
      "- **先给我确认方案，不要直接修改日期或状态**，等我回复后再按确认结果批量执行。",
    ].join("\n"),
  },
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 解析保存的快捷指令；为空或损坏时回退到内置默认。 */
export function parseQuickActions(
  raw: string | null,
): readonly AssistantQuickAction[] {
  if (!raw) return DEFAULT_QUICK_ACTIONS;
  try {
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.actions)
        ? parsed.actions
        : null;
    if (!list) return DEFAULT_QUICK_ACTIONS;
    const valid: AssistantQuickAction[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const label = typeof item.label === "string" ? item.label.trim() : "";
      const prompt = typeof item.prompt === "string" ? item.prompt : "";
      if (!id || !label || !prompt.trim() || seen.has(id)) continue;
      seen.add(id);
      valid.push({
        id,
        label,
        prompt,
        ...(item.fillOnly === true ? { fillOnly: true } : {}),
      });
    }
    return valid.length > 0 ? valid : DEFAULT_QUICK_ACTIONS;
  } catch {
    return DEFAULT_QUICK_ACTIONS;
  }
}

export function serializeQuickActions(
  actions: readonly AssistantQuickAction[],
): string {
  return JSON.stringify({ version: 1, actions });
}
