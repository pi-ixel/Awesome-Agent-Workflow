/**
 * Supervisor 快捷指令：点一下把提示词填进输入框，人看过、补充后再发。
 *
 * 内置默认模板；用户可以新增、编辑（如定制日报/周报格式）、删除或恢复默认。
 */

export interface AssistantQuickAction {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
}

export const DEFAULT_QUICK_ACTIONS: readonly AssistantQuickAction[] = [
  {
    id: "inspect-sessions",
    label: "巡检进行中会话",
    prompt: [
      "请找出全部正在运行、等我处理、出错或有新回复没看的会话，读它们的实际进展（报错和卡点看清细节），按以下结构简明汇报：",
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
      "请查看未完成的任务（必要时读关联会话的进展），帮我梳理今天的行动重点，按以下结构简明输出：",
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
      "请看我今天在各个会话里实际做了什么（没挂看板任务的也算），写一份可以直接发送的中文日报：",
      "### 今日进展与已完成",
      "- 按项目分组，每条一句话写出做成了什么（合并同类零碎项）；",
      "### 进行中与卡点",
      "- 列出今天动过但没做完的事和真实进度；有阻塞、逾期或等我确认的，标出原因；",
      "### 明日计划",
      "- 从没做完的事里列出明天优先推进的 2～4 项。",
      "要求：只写查得到依据的，不空泛扩写，不出现内部 ID；没有内容的小节直接省略。",
    ].join("\n"),
  },
  {
    id: "weekly-report",
    label: "汇总周报",
    prompt: [
      "请看我本周（周一到现在）在各个会话里实际做了什么（没挂看板任务的也算），写一份可以直接发送的周报：",
      "### 一、本周核心成果",
      "- 按项目归类，同一件事跨几天的合成一条，写交付了什么，不写流水账；",
      "### 二、进行中与延期说明",
      "- 说明没收尾的重点事项做到哪了；有截止日的写明，没有的不要估；",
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
      "请盘点最近一周有对话的会话，对照看板任务读它们的进展：",
      "1. 对于**已关联看板任务**但备注落后的进行中任务，直接把最新进展/结论追加到备注；",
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
  },
  {
    id: "triage-overdue",
    label: "整理逾期任务",
    prompt: [
      "请查出所有已逾期的未完成任务（必要时读关联会话的实际进展），按逾期天数从长到短整理：",
      "- 逐条列出：任务名、所属项目、原截止日与逾期天数、当前真实进展；",
      "- 给出具体处理建议（立刻收尾 / 顺延至某日 / 拆小推进 / 确认是否已完成）；",
      "- **先给我确认方案，不要直接修改日期或状态**，等我回复后再按确认结果批量执行。",
    ].join("\n"),
  },
];

/** 用户改过的指令里可能写着旧的工具名。 */
const withCurrentTools = (prompt: string) =>
  prompt
    .replace(/\bboard_list_sessions\b/g, "session_find")
    .replace(
      /\bboard_(?:sessions_overview|session_outline|session_read)\b/g,
      "session_read",
    );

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
        prompt: withCurrentTools(prompt),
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

/** 以前几版自带指令的开头，旧会话里还有。 */
const retiredHeads = [
  "请基于当前范围（或我已指定的任务）",
  "请按项目汇总本周已完成与未完成的任务",
  "帮我汇总一下本周已完成和未完成的任务",
];
const stockHeads = [
  ...DEFAULT_QUICK_ACTIONS.map(({ prompt }) => prompt.slice(0, 20)),
  ...retiredHeads,
];
/**
 * 用户点快捷指令发的：模板是应用写的，不算他的要求。
 * 原样发的只说点了哪一条，他接着写的留下；改过模板的分不清，全文留着。
 */
export function stockWords(
  said: string,
): { readonly who: string; readonly text: string } | undefined {
  const words = said.trim();
  const whole = DEFAULT_QUICK_ACTIONS.find(({ prompt }) =>
    words.startsWith(prompt),
  );
  if (whole)
    return {
      who: `用户点了应用自带的快捷指令「${whole.label}」，这一轮回复的格式是应用定的，他没有提过`,
      text: words.slice(whole.prompt.length).trim(),
    };
  return stockHeads.some((head) => words.startsWith(head))
    ? {
        who: "用户点的快捷指令，以应用自带的模板开头，不都是他自己的要求",
        text: said,
      }
    : undefined;
}
