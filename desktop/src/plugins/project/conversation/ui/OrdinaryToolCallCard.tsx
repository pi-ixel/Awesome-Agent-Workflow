import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { diffAppearance } from "../../../../shared/ui/diffStyles.ts";
import { Disclosure } from "../../../../shared/ui/Disclosure.tsx";
import type { ToolCallItem } from "../types.ts";
import { ToolContent } from "./ToolContent.tsx";
import { FilePathButton } from "../../ui/FilePathButton.tsx";
/**
 * 工具调用行：对齐 ZCode ToolSummaryRow 两变体（ToolLayout + renderers）。
 *
 * - 开关行触发表 = inline-flex max-w-full（随内容收缩，chevron 紧随摘要文本），
 *   摘要行（read/search/fetch）= flex w-full；
 * - 折叠态一行 = 图标 + kind 词 + 主文本（单行截断）+（edit）+N/-N diffstat
 *   +（失败）状态词（点线下划线，报错挂 hover 提示）；
 *   运行态 kind 词走 turn-status-shimmer 扫光（全应用唯一流光实现），无脉动点；
 * - 主文本结构对齐 ZCode renderers：execute 出原始命令（getExecuteSecondaryText，
 *   不出键值对）、read 出文件 chip（图标 + 文件名）+ 次级目录路径、
 *   search/fetch 出「查找 {query}」句式，其余走 结果摘要 → 标题 → 输入摘要 兜底；
 * - read / search / fetch 为摘要行（canToggle=false，ZCode 同规则）：
 *   不可展开，原始输出经 FileTree / 代码查看器兜底；
 * - execute / edit / other 为开关行：hover 浮现 chevron，展开区沿左导线给出
 *   完整输入 / 输出（edit 类输入段替换为 diff/新内容预览；execute 类输出段
 *   替换为终端视图），输入 / 输出段各带复制按钮；
 * - 展开状态由用户控制，工具完成时不覆盖用户选择。
 */
import { useMemo, type ComponentType } from "react";
import {
  ChevronRightIcon,
  FileIcon,
  GlobeIcon,
  PencilIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
  type IconProps,
} from "../../../../shared/ui/icons.tsx";
import { CopyButton } from "../../../../shared/ui/CopyButton.tsx";
import { buildDiffRows } from "./editDiff.ts";
import { EditDiffView } from "./EditDiffView.tsx";
import { TerminalOutput } from "./TerminalOutput.tsx";
import { useExpansionState } from "./useExpansionState.ts";
import { toolDescription, taskText } from "./workSummary.ts";

const callStatuses = {
  pending: "等待结果",
  in_progress: "执行中",
  completed: "调用完成",
};

/** kind 词表（对齐 ZCode zh-CN chat.toolCall.kind，去「工具」字样）。
 *  未收录 kind 不进词表，行内回落首字母大写的 kind 词（fallback.tsx 同款）。 */
const kindLabels: Readonly<Record<string, string>> = {
  read: "读取",
  edit: "编辑",
  execute: "终端",
  search: "搜索",
  fetch: "网页抓取",
};

/** 运行态 kind 词（运行中扫光位）；未知 kind 无运行态词。 */
const runningLabels: Readonly<Record<string, string>> = {
  read: "正在读取",
  edit: "正在编辑",
  execute: "正在执行",
  search: "正在搜索",
  fetch: "正在抓取",
};

/** kind 图标（ZCode renderers 同款 lucide 几何；未知 kind 落 fallback 扳手）。 */
const kindIcons: Readonly<Record<string, ComponentType<IconProps>>> = {
  read: SearchIcon,
  edit: PencilIcon,
  execute: SquareTerminalIcon,
  search: SearchIcon,
  fetch: GlobeIcon,
  other: WrenchIcon,
};

/** 摘要行（不可展开）的 kind：对齐 ZCode canToggle=false 的 renderers。 */
const summaryOnlyKinds: ReadonlySet<string> = new Set([
  "read",
  "search",
  "fetch",
]);

/** 识别工作流内置 MCP 工具并生成友好中文标签与简洁摘要，避免一律显示为 Other + 原始 JSON。 */
const WORKFLOW_MCP_TOOLS: readonly {
  readonly pattern: RegExp;
  readonly label: string;
  readonly runningLabel: string;
}[] = [
  { pattern: /read_workflow_knowledge/i, label: "读取关联知识", runningLabel: "正在读取关联知识" },
  { pattern: /submit_workflow_result/i, label: "提交步骤结果", runningLabel: "正在提交步骤结果" },
  { pattern: /list_workflow_results/i, label: "查看前序步骤", runningLabel: "正在查看前序步骤" },
  { pattern: /(?:read|get)_workflow_(?:var|result)/i, label: "读取步骤数据", runningLabel: "正在读取步骤数据" },
  { pattern: /check_workflow/i, label: "编译检查工作流", runningLabel: "正在检查工作流" },
  { pattern: /board_list_tasks/i, label: "查看看板任务", runningLabel: "正在查看看板任务" },
  { pattern: /board_get_task/i, label: "查看任务详情", runningLabel: "正在查看任务详情" },
  { pattern: /board_list_projects/i, label: "查看项目列表", runningLabel: "正在查看项目列表" },
  { pattern: /board_create_task/i, label: "新建任务", runningLabel: "正在新建任务" },
  { pattern: /board_update_task/i, label: "更新任务", runningLabel: "正在更新任务" },
  { pattern: /board_move_task/i, label: "移动任务", runningLabel: "正在移动任务" },
  { pattern: /board_dispatch_task/i, label: "整理成跟进项", runningLabel: "正在整理成跟进项" },
  { pattern: /session_find/i, label: "查找会话", runningLabel: "正在查找会话" },
  { pattern: /session_read/i, label: "阅读会话", runningLabel: "正在阅读会话" },
  { pattern: /session_ask_result/i, label: "取回答", runningLabel: "正在等回答" },
  { pattern: /session_ask/i, label: "询问旧会话", runningLabel: "正在询问旧会话" },
  { pattern: /workflow_list/i, label: "查看工作流", runningLabel: "正在查看工作流" },
  { pattern: /follow_up_list/i, label: "查看跟进项", runningLabel: "正在查看跟进项" },
  { pattern: /follow_up_get/i, label: "查看跟进项详情", runningLabel: "正在查看跟进项详情" },
  { pattern: /follow_up_propose/i, label: "整理成跟进项", runningLabel: "正在整理成跟进项" },
  { pattern: /follow_up_update/i, label: "修改跟进项", runningLabel: "正在修改跟进项" },
  { pattern: /follow_up_decide/i, label: "决定下一步", runningLabel: "正在决定下一步" },
  { pattern: /schedule_list/i, label: "查看定时任务", runningLabel: "正在查看定时任务" },
  { pattern: /schedule_save/i, label: "设定时任务", runningLabel: "正在设定时任务" },
  { pattern: /ledger_list/i, label: "查账本", runningLabel: "正在查账本" },
  { pattern: /ledger_request_permission/i, label: "申请许可", runningLabel: "正在申请许可" },
  { pattern: /ledger_record/i, label: "记账", runningLabel: "正在记账" },
];

/** 摘要截断后 JSON 不完整：取出 output 已有的部分，不露出原始 JSON。 */
function partialMcpOutput(text: string): string | null {
  const body = /^\{\s*"output"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text)?.[1];
  if (body === undefined) return null;
  try {
    const output: unknown = JSON.parse(`"${body}"`);
    return typeof output === "string" ? output : null;
  } catch {
    return null;
  }
}

function unwrapMcpOutputSummary(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return text;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === "object" && "output" in parsed) {
      const output = (parsed as { output?: unknown }).output;
      if (typeof output === "string") {
        const inner = output.trim();
        if (inner.startsWith("[")) {
          try {
            const arr: unknown = JSON.parse(inner);
            if (Array.isArray(arr)) return `共 ${arr.length} 项记录`;
          } catch {
            // fall through
          }
        }
        if (inner.startsWith("{")) {
          try {
            const obj: unknown = JSON.parse(inner);
            if (obj !== null && typeof obj === "object") {
              const keys = Object.keys(obj);
              if (keys.length > 0) return `返回字段：${keys.slice(0, 4).join("、")}${keys.length > 4 ? "…" : ""}`;
            }
          } catch {
            // fall through
          }
        }
        const firstLine = inner.split(/\r?\n/, 1)[0] ?? "";
        return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine;
      }
    }
  } catch {
    const firstLine = partialMcpOutput(trimmed)?.trim().split(/\r?\n/, 1)[0];
    if (firstLine) return firstLine;
  }
  return text;
}

export function friendlyWorkflowTool(
  item: Pick<ToolCallItem, "title" | "toolName" | "rawInput" | "resultSummary">,
  isRunning = false,
): { readonly label: string; readonly summary?: string } | null {
  const probe = `${item.toolName ?? ""} ${item.title ?? ""}`;
  const matched = WORKFLOW_MCP_TOOLS.find((entry) => entry.pattern.test(probe));
  if (!matched) return null;
  const input =
    item.rawInput !== null && typeof item.rawInput === "object"
      ? (item.rawInput as Record<string, unknown>)
      : null;
  let summary: string | undefined;
  if (/read_workflow_knowledge/i.test(probe)) {
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    summary = name || "知识目录";
  } else if (item.resultSummary) {
    summary = unwrapMcpOutputSummary(item.resultSummary);
  }
  return {
    label: isRunning ? matched.runningLabel : matched.label,
    summary,
  };
}

/** 完整载荷的呈现文本：字符串按原文，其余安全 JSON 美化。
 *  导出供底部终端面板复用（纯函数，无状态）。 */
export function formatPayload(value: unknown): string {
  if (value === undefined || value === null) {
    return "（无）";
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    const text = JSON.stringify(value, null, 2);
    if (typeof text === "string") {
      return text;
    }
  } catch {
    // 循环引用等：落入类型名兜底
  }
  return typeof value;
}

/**
 * 折叠摘要是否与标题重复：chrys 的 title 常由工具名 + 关键参数生成
 * （如 `read_file .sdd/SR-004/state.json`），此时摘要 `path=…` 只是复述。
 * 规则：摘要按 ` · ` 拆段、取各段 `=` 后的值，若值全部出现在标题里
 * 则视为重复，不再展示。
 */
function isSummaryRedundant(title: string, summary: string): boolean {
  if (summary.length === 0) {
    return true;
  }
  const values = summary.split(" · ").map((part) => {
    const eq = part.indexOf("=");
    return eq === -1 ? part : part.slice(eq + 1);
  });
  return values.every((value) => value.length > 0 && title.includes(value));
}

/** execute 的原始命令文本（ZCode getExecuteSecondaryText 核心路径：字符串
 *  直取；对象取 command/cmd/script 首个非空字段）。 */
function executeCommandText(rawInput: unknown): string {
  if (typeof rawInput === "string") {
    return rawInput.trim();
  }
  if (
    typeof rawInput !== "object" ||
    rawInput === null ||
    Array.isArray(rawInput)
  ) {
    return "";
  }
  const record = rawInput as Readonly<Record<string, unknown>>;
  for (const key of ["command", "cmd", "script"] as const) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return "";
}

/** read 的文件路径（ZCode readReadMetadataFromValue 键序：filePath/file_path/
 *  path/filename 首个非空字符串字段）。 */
function readPathText(rawInput: unknown): string {
  if (
    typeof rawInput !== "object" ||
    rawInput === null ||
    Array.isArray(rawInput)
  ) {
    return "";
  }
  const record = rawInput as Readonly<Record<string, unknown>>;
  for (const key of ["filePath", "file_path", "path", "filename"] as const) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return "";
}

/** search/fetch 的查询词（ZCode getSearchPrimaryText 键序；fetch 的 url 同列
 *  ——WebFetch 摘要与 search 共用「查找 {query}」句式）。 */
function searchQueryText(rawInput: unknown): string {
  if (typeof rawInput === "string") {
    return rawInput.trim();
  }
  if (
    typeof rawInput !== "object" ||
    rawInput === null ||
    Array.isArray(rawInput)
  ) {
    return "";
  }
  const record = rawInput as Readonly<Record<string, unknown>>;
  for (const key of [
    "search_query",
    "searchQuery",
    "query",
    "pattern",
    "path",
    "url",
    "prompt",
    "target",
    "name",
  ] as const) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return "";
}

/** 路径拆分（ZCode getPathLeaf/buildFilePath 语义）：叶为文件名，目录含
 *  结尾斜杠；无目录段（根下单名）返回 null。 */
function splitFilePath(path: string): { leaf: string; dir: string | null } {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const leafIndex = normalized.lastIndexOf("/");
  if (leafIndex === -1) {
    return { leaf: normalized, dir: null };
  }
  return {
    leaf: normalized.slice(leafIndex + 1),
    dir: normalized.slice(0, leafIndex + 1),
  };
}

export function OrdinaryToolCallCard({
  item,
}: {
  readonly item: ToolCallItem;
}) {
  const [isOpen, setIsOpen] = useExpansionState(`tool:${item.id}`);
  const isRunning = item.status === "in_progress" || item.status === null;
  // 主文本按 ZCode renderers 结构分派（提取失败或非对应 kind 走兜底链）：
  // - 任务变更、工具描述优先。无描述的 execute 保留原始命令；
  // - read：文件 chip + 次级目录路径；
  // - search/fetch：「查找 {query}」句式；
  // - 兜底链：结果摘要 → 标题（摘要与标题重复/缺失时）→ 输入摘要，
  //   标题转为 hover 提示（ZCode SummaryContent 单行语义）。
  const executeCommand =
    item.toolKind === "execute" ? executeCommandText(item.rawInput) : "";
  const readPath = item.toolKind === "read" ? readPathText(item.rawInput) : "";
  const searchQuery =
    item.toolKind === "search" || item.toolKind === "fetch"
      ? searchQueryText(item.rawInput)
      : "";
  const hasResult =
    item.status === "completed" || item.status === "failed"
      ? item.resultSummary.length > 0
      : false;
  const summaryRedundant = hasResult
    ? false
    : isSummaryRedundant(item.title, item.inputSummary);
  const workflowTool = friendlyWorkflowTool(item, isRunning);
  const task = taskText(item);
  const description = workflowTool ? undefined : toolDescription(item);
  const rawFallbackText = hasResult
    ? item.resultSummary || item.title
    : summaryRedundant
      ? item.title
      : item.inputSummary;
  const fallbackText =
    workflowTool?.summary ??
    (item.toolKind === "other"
      ? unwrapMcpOutputSummary(rawFallbackText)
      : rawFallbackText);
  const readChip = readPath.length > 0 ? splitFilePath(readPath) : null;
  const summaryOnly =
    item.toolKind !== null &&
    summaryOnlyKinds.has(item.toolKind) &&
    !item.locations?.length &&
    item.content === undefined &&
    item.rawOutput === undefined &&
    item.rawInput === undefined &&
    item.inputFallback === undefined;
  // ZCode prioritizePrimaryText（read/edit 传入）：主文本区 flex-1 顶满；
  // 其余 kind 的触发行随内容收缩（ToolSummaryRow inline-flex max-w-full）。
  const prioritize = item.toolKind === "read" || item.toolKind === "edit";
  const staticKindLabel =
    item.toolKind === null
      ? null
      : (kindLabels[item.toolKind] ??
        item.toolKind.charAt(0).toUpperCase() + item.toolKind.slice(1));
  const runningLabel =
    item.toolKind === null ? null : (runningLabels[item.toolKind] ?? null);
  const rowKindLabel =
    task?.action ??
    workflowTool?.label ??
    item.toolName ??
    (isRunning && runningLabel !== null ? runningLabel : staticKindLabel);
  const KindIcon =
    item.toolKind === null
      ? WrenchIcon
      : (kindIcons[item.toolKind] ?? WrenchIcon);
  // edit 类的改动载荷：展开区输入段让位给 diff 视图，否则回落 JSON
  const hasStandardDiff =
    Array.isArray(item.content) &&
    item.content.some(
      (block: unknown) =>
        block !== null &&
        typeof block === "object" &&
        (block as Record<string, unknown>).type === "diff",
    );
  const editPayload = hasStandardDiff ? null : (item.edit ?? null);
  // 折叠行 diffstat（ZCode renderDiffCount）：行级 LCS 计数，memo 保证每个
  // item 只算一次（MAX_LCS_DIM 护栏在 editDiff 内）
  const editDiffStat = useMemo(() => {
    if (editPayload === null || editPayload.kind !== "edit") {
      return null;
    }
    const { added, removed } = buildDiffRows(
      editPayload.oldString,
      editPayload.newString,
      1,
    );
    return { added, removed };
  }, [editPayload]);
  const summary = (
    <>
      <span className="shrink-0 text-ink-mute">
        <KindIcon className="ui-icon-16 shrink-0" />
      </span>
      {rowKindLabel !== null ? (
        <span
          className={`font-medium whitespace-nowrap shrink-0 ${isRunning ? "turn-status-shimmer" : ""}`}
        >
          {rowKindLabel}
        </span>
      ) : null}
      {task || description ? (
        <>
          <span className="min-w-0 truncate" data-hint={task?.subject ?? description}>
            {task?.subject ?? description}
          </span>
          {task?.status && <span className="shrink-0">· {task.status}</span>}
        </>
      ) : readChip !== null ? (
        // read 主文本：文件 chip（图标 + 文件名，hover 出全路径）+ 次级目录路径
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className="inline-flex min-w-0 items-center gap-1.5 text-ink-soft"
            data-hint={readPath}
          >
            <FileIcon className="ui-icon-16 shrink-0" />
            <span className="min-w-0 truncate">{readChip.leaf}</span>
          </span>
          {readChip.dir !== null ? (
            <span className="min-w-0 truncate">{readChip.dir}</span>
          ) : null}
        </span>
      ) : executeCommand.length > 0 ? (
        // execute 主文本：原始命令原文（ZCode getExecuteSecondaryText）
        <span className="min-w-0 truncate" data-hint={item.title}>
          {executeCommand}
        </span>
      ) : searchQuery.length > 0 ? (
        // search/fetch 主文本：「查找 {query}」整句摘要（getSearchPrimaryText）
        <span className="min-w-0 truncate" data-hint={item.title}>
          {`查找 ${searchQuery}`}
        </span>
      ) : fallbackText.length > 0 ? (
        <span
          className={`min-w-0 truncate ${prioritize ? "flex-1" : ""} ${summaryOnly && item.toolKind === "read" ? "text-ink-soft" : ""}`}
          data-hint={item.title}
        >
          {fallbackText}
        </span>
      ) : (
        <span className="min-w-0 flex-1" />
      )}
      {editDiffStat !== null &&
      (editDiffStat.added > 0 || editDiffStat.removed > 0) ? (
        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono leading-none tabular-nums">
          {editDiffStat.added > 0 ? (
            <span className={diffAppearance.add.ink}>
              +{editDiffStat.added}
            </span>
          ) : null}
          {editDiffStat.removed > 0 ? (
            <span className={diffAppearance.del.ink}>
              -{editDiffStat.removed}
            </span>
          ) : null}
        </span>
      ) : null}
      {item.status === "failed" ? (
        // 失败态词继承摘要容器单色（ZCode ToolLayout 无颜色类），
        // 点线下划线提示可 hover；报错原因挂原生 title 提示
        <span
          className="shrink-0 cursor-help whitespace-nowrap underline decoration-dotted underline-offset-2"
          data-hint={item.resultSummary || "失败"}
        >
          执行失败
        </span>
      ) : item.status && !task && !workflowTool ? (
        <span className="shrink-0 whitespace-nowrap text-ui-sm text-ink-mute">
          {callStatuses[item.status]}
        </span>
      ) : null}
    </>
  );
  return (
    <div
      className="w-full min-w-0"
      data-item-kind="tool"
      data-item-id={item.id}
    >
      {summaryOnly ? (
        // 摘要行（read/search/fetch）：不可展开，无 chevron（ZCode canToggle=false）；
        // hover title = 工具标题（ToolSummaryRow 同款，非开始时刻时钟）
        <div
          className="group/tool flex w-full cursor-default items-center gap-2 text-left text-ui-base text-ink-mute transition-colors"
          data-hint={item.title}
        >
          {summary}
        </div>
      ) : (
        <NavigationRow
          layout="compound"
          type="button"
          aria-expanded={isOpen}
          onClick={() => setIsOpen((current) => !current)}
          data-hint={item.title}
          className="group/tool inline-flex! flex-none max-w-full cursor-pointer items-center gap-2 self-start text-left text-ui-base text-ink-mute transition-colors"
        >
          {summary}
          {/* chevron hover 浮现（对齐 ToolSummaryRow）；触屏设备常显兜底 */}
          <ChevronRightIcon
            className={`ui-icon-16 shrink-0 text-ink-mute opacity-0 transition-transform transition-opacity duration-200 ease-out will-change-transform group-hover/tool:opacity-100 group-focus-visible/tool:opacity-100 [@media(hover:none)]:opacity-100 ${isOpen ? "rotate-90 opacity-100" : "rotate-0"}`}
          />
        </NavigationRow>
      )}
      {isOpen ? (
        <div className="mt-2 ml-2 space-y-3 border-line border-l py-1 pl-3.5">
          {item.locations && item.locations.length > 0 ? (
            <section
              aria-label="工具文件位置"
              className="flex flex-col gap-1 text-xs"
            >
              {item.locations.map((location) => (
                <FilePathButton
                  key={JSON.stringify(location)}
                  path={location.path}
                  line={location.line}
                />
              ))}
            </section>
          ) : null}
          {editPayload !== null ? (
            // edit 类：输入段由 diff/新内容预览替代（批准前一眼看到改成什么）
            <section aria-label="工具改动" className="group">
              <div className="mb-1 flex items-center justify-between text-xs text-ink-faint">
                <p>改动</p>
                <CopyButton
                  getText={() => formatPayload(item.rawInput)}
                  label="复制输入"
                  iconOnly={true}
                  revealOnHover={true}
                />
              </div>
              <EditDiffView payload={editPayload} />
            </section>
          ) : (
            <section aria-label="工具输入" className="group">
              <div className="mb-1 flex items-center justify-between text-xs text-ink-faint">
                <p>
                  输入
                  {item.inputFallback != null
                    ? " · 操作描述（Agent 未提供输入参数）"
                    : ""}
                </p>
                <CopyButton
                  getText={() =>
                    item.inputFallback != null
                      ? item.inputFallback || "Agent 未提供输入参数"
                      : formatPayload(item.rawInput)
                  }
                  label="复制输入"
                  iconOnly={true}
                  revealOnHover={true}
                />
              </div>
              <pre className="max-h-72 overflow-auto rounded-control border border-line bg-surface p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-ink-soft">
                {item.inputFallback != null
                  ? item.inputFallback || "Agent 未提供输入参数"
                  : formatPayload(item.rawInput)}
              </pre>
            </section>
          )}
          <section aria-label="工具输出" className="group">
            <div className="mb-1 flex items-center justify-between text-xs text-ink-faint">
              <p>输出</p>
              <CopyButton
                getText={() => formatPayload(item.content ?? item.rawOutput)}
                label="复制输出"
                iconOnly={true}
                revealOnHover={true}
              />
            </div>
            {item.content !== undefined ? (
              <>
                <ToolContent content={item.content} />
                {item.rawOutput !== undefined ? (
                  <Disclosure summary="原始输出">
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap">
                      {formatPayload(item.rawOutput)}
                    </pre>
                  </Disclosure>
                ) : null}
              </>
            ) : item.toolKind === "execute" ? (
              // execute 类：终端输出视图（5 行窗口 + 吸底跟随 + 上滚冻结）
              <TerminalOutput
                text={formatPayload(item.rawOutput)}
                failed={item.status === "failed"}
              />
            ) : (
              <pre
                className={`max-h-72 overflow-auto rounded-control border border-line bg-surface p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words ${item.status === "failed" ? "text-danger-ink" : "text-ink-soft"}`}
              >
                {formatPayload(item.rawOutput)}
              </pre>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
