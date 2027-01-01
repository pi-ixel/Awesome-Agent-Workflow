/**
 * 全应用统一图标集（视觉语言的收口点）：
 *
 * - 一套几何：viewBox 24、stroke 1.8、round cap/join——粗细一致是「图标
 *   体系」的前提，此前散落的 ▾ ▸ ✕ ★ ☆ ＋ 等 Unicode 字符在不同字体下
 *   粗细重心各异，正是界面显廉价的头号来源；
 * - 尺寸经共享字号和 ui-icon-N 控制（N 为默认字号时的像素值），与文字基线对齐由使用方
 *   的 flex items-center 承担；
 * - 纯装饰图标一律 aria-hidden（语义在按钮的 aria-label / title 上）。
 */
import { Svg, UiIcon, type IconProps } from "./UiIcon.tsx";
import { useId } from "react";

export type { IconProps } from "./UiIcon.tsx";

export function CloudIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7 19a7 7 0 1 1 8.7-9H17a4.5 4.5 0 1 1 0 9Z" />
    </Svg>
  );
}

/** 代码审查：文档和放大镜，与分支管理区分。 */
export function FileSearchIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M10 21H5.5A2.5 2.5 0 0 1 3 18.5v-13A2.5 2.5 0 0 1 5.5 3H14l5 5v2M14 3v5h5M7 8h3" />
      <circle cx="15" cy="15" r="4.25" />
      <path d="m18 18 3 3" />
    </Svg>
  );
}

/** 审查列表和请求状态共用三路分叉，避免与单个 Git 分支混淆。 */
export function GitPullRequestIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 7v1a5 5 0 0 0 5 5h6a5 5 0 0 0 5-5V7M12 7v10" />
      <circle cx="4" cy="5" r="2" />
      <circle cx="12" cy="5" r="2" />
      <circle cx="20" cy="5" r="2" />
      <circle cx="12" cy="19" r="2" />
    </Svg>
  );
}

export function GitBranchIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6 3v12m12-6a9 9 0 0 1-9 9" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
    </Svg>
  );
}

/** ZCode's SubAgent summary uses lucide's Bot geometry. */
export function BotIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 8V4H8" />
      <rect x="4" y="8" width="16" height="12" rx="2" />
      <path d="M2 14h2m16 0h2m-13-1v2m6-2v2" />
    </Svg>
  );
}

/** 禁止符：放弃一件事，与关闭窗口的叉区分开。 */
export function BanIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="m5.7 5.7 12.6 12.6" />
    </Svg>
  );
}

/** 内容宽度·标准：窄内容列（两侧留白多）。 */
export function WidthStandardIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 5v14M20 5v14" opacity="0.45" />
      <rect x="9.5" y="6.5" width="5" height="11" rx="1.2" />
    </Svg>
  );
}

/** 内容宽度·宽：宽内容列（两侧留白收窄）。 */
export function WidthWideIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 5v14M21 5v14" opacity="0.45" />
      <rect x="6.5" y="6.5" width="11" height="11" rx="1.2" />
    </Svg>
  );
}

/** 内容宽度·全宽：内容铺满（外扩箭头）。 */
export function WidthFullIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9 4H4v5M15 20h5v-5M4 4l5.5 5.5M20 20l-5.5-5.5" />
      <path d="M4 13v3M20 11V8" opacity="0.45" />
    </Svg>
  );
}

/** 下折 chevron（展开态 / 下拉指示）。 */
export function ChevronDownIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m6 9 6 6 6-6" />
    </Svg>
  );
}

/** 右指 chevron（收起态 / 可展开指示）。 */
export function ChevronRightIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m9 6 6 6-6 6" />
    </Svg>
  );
}

/** 上折 chevron（收起指示 / 已展开的开关）。 */
export function ChevronUpIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m18 15-6-6-6 6" />
    </Svg>
  );
}

/** 侧栏收起按钮，外侧箭头较深，展开时由调用方镜像。 */
export function ChevronsLeftIcon(props: IconProps) {
  return (
    <Svg viewBox="0 0 14 14" strokeWidth={1.35} {...props}>
      <path d="M5.65 4.2 3.2 7l2.45 2.8" />
      <path d="M10.45 4.2 8 7l2.45 2.8" opacity={0.32} />
    </Svg>
  );
}

/** 关闭 / 移除 ✕。 */
export function XIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Svg>
  );
}

/** 礼盒（年度回顾入口）。 */
export function GiftIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13" />
      <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" />
    </Svg>
  );
}

/** 对话（Lucide message-circle；完整视图对话 tab / 最小化圆钮）。 */
export function MessageCircleIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
    </Svg>
  );
}

/** 差异（Lucide file-diff；审查 tab / diff tab 兜底图标）。 */
export function FileDiffIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M15 2v5h5" />
      <path d="M10 12H6" />
      <path d="M8 10v4" />
      <path d="M14 18h2" />
    </Svg>
  );
}

/** 收藏（实心星）。 */
export function StarFilledIcon(props: IconProps) {
  return (
    <Svg fill="currentColor" strokeWidth={1.2} {...props}>
      <path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z" />
    </Svg>
  );
}

/** 未收藏（描边星）。 */
export function StarOutlineIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z" />
    </Svg>
  );
}

/** 加号（新增）。 */
export function PlusIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </Svg>
  );
}

/** 星芒（空态 AAW 标记 / 装饰）。 */ export function SparkleIcon(
  props: IconProps,
) {
  return (
    <Svg {...props}>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
      <path
        d="M12 8.5 13.4 11 16 12l-2.6 1L12 15.5 10.6 13 8 12l2.6-1z"
        fill="currentColor"
        stroke="none"
      />
    </Svg>
  );
}

/** 回到底部的纯下箭头。 */
export function ArrowDownIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 5v14m-7-7 7 7 7-7" />
    </Svg>
  );
}

/** 回到底部（下箭头接底线）。 */
export function ArrowDownToLineIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 4v13" />
      <path d="m6 12 6 6 6-6" />
      <path d="M5 21h14" />
    </Svg>
  );
}

/** 树形从属（会话视角副行的 └ 弯角）。 */
export function CornerDownRightIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 5v8a3 3 0 0 0 3 3h13" />
      <path d="m16 13 4 3-4 3" />
    </Svg>
  );
}

/** 回复（Lucide reply）。 */
export function ReplyIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m9 17-5-5 5-5" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </Svg>
  );
}

/** 引用（Lucide quote）。 */
export function QuoteIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z" />
      <path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z" />
    </Svg>
  );
}

/** 分支（右上实线与右下虚线箭头）。 */
export function ForkArrowIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 12h6a5 5 0 0 0 3.5-1.5L20 3M14 3h6v6M14 21h6v-6" />
      <path d="m12 13 8 8" strokeDasharray="1.8 3.2" />
    </Svg>
  );
}

/** 最小化二段（Lucide minimize-2：内收箭头，与 maximize-2 仅箭头朝向相反；
    ZCode SidePaneFullViewToggleButton active 同形）。 */
export function Minimize2Icon(props: IconProps) {
  return (
    <Svg {...props}>
      <polyline points="20 10 14 10 14 4" />
      <polyline points="4 14 10 14 10 20" />
      <line x1="14" x2="21" y1="10" y2="3" />
      <line x1="3" x2="10" y1="21" y2="14" />
    </Svg>
  );
}

/** 减号，用于缩小预览和最小化窗口。 */
export function MinusIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5 12h14" />
    </Svg>
  );
}

/** 最大化切换（方框）。 */
export function MaximizeIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="5" y="5" width="14" height="14" rx="1.5" />
    </Svg>
  );
}

/** 进入完整视图（Lucide maximize-2：右上是进、左下是出，ZCode
    SidePaneFullViewToggleButton :22 同形）。 */
export function Maximize2Icon(props: IconProps) {
  return (
    <Svg {...props}>
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" x2="14" y1="3" y2="10" />
      <line x1="3" x2="10" y1="21" y2="14" />
    </Svg>
  );
}

/** 缩放到整张图放得下（Lucide scan：四角内折，与 maximize-2 的「出去」相反）。 */
export function FitIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 7V5a2 2 0 0 1 2-2h2" />
      <path d="M17 3h2a2 2 0 0 1 2 2v2" />
      <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
      <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    </Svg>
  );
}

/** 双下折 chevron（标签总览切换器，ZCode SidePaneTabOverview.tsx:152）。 */
export function ChevronsDownIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m7 6 5 5 5-5" />
      <path d="m7 13 5 5 5-5" />
    </Svg>
  );
}

/** 竖排把手点（完整视图浮窗拖动，ZCode ConversationHost.tsx:534）。 */
export function GripVerticalIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="9" cy="12" r="1" />
      <circle cx="9" cy="5" r="1" />
      <circle cx="9" cy="19" r="1" />
      <circle cx="15" cy="12" r="1" />
      <circle cx="15" cy="5" r="1" />
      <circle cx="15" cy="19" r="1" />
    </Svg>
  );
}

/** 滑杆组（设置 · 通用分区标）。 */
export function SlidersHorizontalIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M21 4h-7" />
      <path d="M10 4H3" />
      <path d="M21 12h-9" />
      <path d="M8 12H3" />
      <path d="M21 20h-5" />
      <path d="M12 20H3" />
      <path d="M14 2v4" />
      <path d="M8 10v4" />
      <path d="M16 18v4" />
    </Svg>
  );
}

/** 源码：lucide code 几何。 */
export function CodeSlashIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m6 7-5 5 5 5m12-10 5 5-5 5M15 3l-6 18" />
    </Svg>
  );
}

export function KeyboardIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="5" width="20" height="14" rx="3" />
      <path d="M6 9h.5m3.5 0h.5m3.5 0h.5m3.5 0h.5M6 12h.5m3.5 0h.5m3.5 0h.5m3.5 0h.5M8 15.5h8" />
    </Svg>
  );
}

export function CodeIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m16 18 6-6-6-6" />
      <path d="m8 6-6 6 6 6" />
    </Svg>
  );
}

/** 终端（设置 · 工具路径分区标）。 */
export function TerminalIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m4 17 6-6-6-6" />
      <path d="M12 19h8" />
    </Svg>
  );
}

/** 手掌（每次询问 / 需要确认类操作标）。 */
export function HandIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M18 11V6a2 2 0 0 0-4 0v4" />
      <path d="M14 10V4a2 2 0 0 0-4 0v2" />
      <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
      <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
    </Svg>
  );
}

/** 对勾（菜单 radio 选中指示，ZCode DropdownMenuRadioItem 的 Lucide Check 同款）。 */
export function CheckIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M20 6 9 17l-5-5" />
    </Svg>
  );
}

/** 盾牌警示（ZCode 权限菜单的 Lucide ShieldAlert）。 */
export function ShieldAlertIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </Svg>
  );
}

/** 事项：一件要推进到有结果的事。 */
export function FlagIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5 21v-6m0 0V4c4-2.5 6.5 2 14-.5V14c-7.5 2.5-10-2-14 1Z" />
    </Svg>
  );
}

/** 盾牌对勾（设置 · 会话与审批分区标）。 */
export function ShieldCheckIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </Svg>
  );
}

/** 文件夹图标：与项目树一致的双态 Lucide 线性图形（收起合口 / 展开开口）。 */
const folderOpenPath =
  "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2";
const folderClosedPath =
  "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z";

export function FolderGlyph({
  isExpanded = true,
  className = "ui-icon-14 shrink-0 text-ink-mute",
}: {
  readonly isExpanded?: boolean;
  className?: string;
}) {
  return (
    <Svg strokeWidth={2} className={className}>
      {isExpanded ? <path d={folderOpenPath} /> : <path d={folderClosedPath} />}
    </Svg>
  );
}

/** 侧栏项目图标。前层表示开合，后层表示项目含有关联目录。 */
export function ProjectGlyph({
  remote,
  multiple,
  expanded,
}: {
  readonly remote: boolean;
  readonly multiple: boolean;
  readonly expanded: boolean;
}) {
  const fade =
    "transition-opacity duration-200 ease-out motion-reduce:transition-none";
  return (
    <Svg strokeWidth={2} className="ui-icon-16 shrink-0 text-ink-subtle">
      {multiple && (
        <path
          d={
            remote
              ? "M7 5V3.8A1.8 1.8 0 0 1 8.8 2H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2"
              : "M7 6V4a1.5 1.5 0 0 1 1.5-1.5H12l2 2h6a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2"
          }
        />
      )}
      <g transform={multiple ? "translate(0 4) scale(.84)" : undefined}>
        {remote ? (
          <>
            <rect x="2" y="3" width="20" height="14" rx="2" />
            <path d="M8 21h8M12 17v4" />
            <path
              d="m6 7 3 3-3 3m6 0h4"
              className={fade}
              opacity={expanded ? 1 : 0}
            />
          </>
        ) : (
          <>
            <path
              d={folderClosedPath}
              className={fade}
              opacity={expanded ? 0 : 1}
            />
            <path
              d={folderOpenPath}
              className={fade}
              opacity={expanded ? 1 : 0}
            />
          </>
        )}
      </g>
    </Svg>
  );
}

/** 自动换行。 */
export function WrapTextIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 6h18M3 12h13a3 3 0 1 1 0 6h-4m2-2-2 2 2 2M3 18h4" />
    </Svg>
  );
}

/** 刷新：双向环形箭头（Lucide refresh-cw）。 */
export function RefreshIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </Svg>
  );
}

/** 更多：横向三点（Lucide ellipsis）。项目行 hover 动作栏的菜单入口。 */
export function EllipsisIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </Svg>
  );
}

/** 新建会话：对话气泡加号（Lucide message-circle-plus）。 */
export function MessageCirclePlusIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
      <path d="M8 12h8" />
      <path d="M12 8v8" />
    </Svg>
  );
}

/** 工作流：节点连线图（Lucide workflow）。项目行 hover 动作栏的总览入口。 */
export function WorkflowIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3" y="3" width="8" height="8" rx="2" />
      <path d="M7 11v4a2 2 0 0 0 2 2h4" />
      <rect x="13" y="13" width="8" height="8" rx="2" />
    </Svg>
  );
}

/** 思考：脑形图标（Lucide brain）。ZCode reasoning 行的静态 glyph——
 * 源码注释明确不用旋转 loader（长流式下长期占用渲染资源）。 */
export function BrainIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
      <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
      <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
      <path d="M17.599 6.5a3 3 0 0 0 .399-1.375" />
      <path d="M6.003 5.125A3 3 0 0 0 6.401 6.5" />
      <path d="M3.477 10.896a4 4 0 0 1 .585-.396" />
      <path d="M19.938 10.5a4 4 0 0 1 .585.396" />
      <path d="M6 18a4 4 0 0 1-1.967-.516" />
      <path d="M19.964 17.484A4 4 0 0 1 18 18" />
    </Svg>
  );
}

/** 搜索 / 读文件（Lucide search）。ZCode read 与 search 工具行同款。 */
export function TaskListIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 6l2 2 3-4 M3 16l2 2 3-4 M12 6h9 M12 16h9" />
    </Svg>
  );
}

export function FileReadIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6 M9 17h4" />
    </Svg>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </Svg>
  );
}

export function SquarePenIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12.5 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6.5M10.5 11.2 18.6 3a1.85 1.85 0 0 1 2.6 2.65L13 13.8l-3.9 1.1Z" />
    </Svg>
  );
}

/** 编辑 / 写文件（Lucide pencil）。ZCode edit 工具行同款。 */
export function PencilIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
      <path d="m15 5 4 4" />
    </Svg>
  );
}

/** 终端命令（Lucide square-terminal）。ZCode execute 工具行同款。 */
export function SquareTerminalIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m7 11 2-2-2-2" />
      <path d="M11 13h4" />
      <rect x="3" y="3" width="18" height="18" rx="2" />
    </Svg>
  );
}

/** 网络抓取（Lucide globe）。ZCode web-fetch 工具行同款。 */
export function GlobeIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </Svg>
  );
}

/** 电脑显示器（Lucide monitor）。用于远程主机设置项图标。 */
export function MonitorIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </Svg>
  );
}

/** 通用工具（Lucide wrench）。ZCode fallback 工具行同款。 */
export function PuzzleIcon(props: IconProps) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M4 5h5a3 3 0 1 1 6 0h5v5a3 3 0 1 0 0 6v4h-6a3 3 0 1 0-6 0H4z" />
    </Svg>
  );
}

export function PlugIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7 2v7m10-7v7M2.5 9h19v3a6 6 0 0 1-6 6h-7a6 6 0 0 1-6-6V9ZM12 18v4" />
    </Svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
    </Svg>
  );
}

export function SkillIcon(props: IconProps) {
  const gradientId = useId();
  return (
    <Svg stroke={`url(#${gradientId})`} {...props}>
      <defs>
        <linearGradient id={gradientId} x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="var(--color-skill-reference-rose)" />
          <stop offset="48%" stopColor="var(--color-skill-reference-pink)" />
          <stop offset="100%" stopColor="var(--color-skill-reference-lilac)" />
        </linearGradient>
      </defs>
      <path d="M11 4c.7 4.1 2.4 5.8 6.5 6.5-4.1.7-5.8 2.4-6.5 6.5-.7-4.1-2.4-5.8-6.5-6.5C8.6 9.8 10.3 8.1 11 4Z" />
      <path d="M19 2v6m-3-3h6" />
      <path d="M5 15.5c.4 1.9 1.1 2.7 3 3.2-1.9.4-2.6 1.3-3 3.3-.4-2-1.1-2.9-3-3.3 1.9-.5 2.6-1.3 3-3.2Z" />
    </Svg>
  );
}

export function ToolboxIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 12h18M8 11v3m8-3v3" />
    </Svg>
  );
}

export function WrenchIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </Svg>
  );
}

/** 通用文件（Lucide file）。ZCode read 工具行文件 chip 的基底几何。 */
export function FileIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
    </Svg>
  );
}

/** 视图筛选（Lucide list-filter）。侧栏列表头「切换视角」触发器。 */
export function FunnelIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3.5 4.5h17a.65.65 0 0 1 .49 1.08l-7 7.85v5.13l-4 1.94v-7.07L3 5.58a.65.65 0 0 1 .5-1.08Z" />
    </Svg>
  );
}

export function ListFilterIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 6h18" />
      <path d="M7 12h10" />
      <path d="M10 18h4" />
    </Svg>
  );
}

/** 时钟（Lucide clock）。视角菜单「最近会话」项。 */
export function ClockIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </Svg>
  );
}

/* ---------------------------------------------------------------- 新增图标
 * 对齐 ZCode 的 lucide-react 图标（24×24、stroke-2、currentColor）：desktop
 * 统一集的默认线宽是 1.8，本段图标逐个覆写为 2，与 ZCode 顶栏/窗控/菜单里
 * 的同名 lucide 图标同形同重（几何路径逐字取 lucide-static）。
 * ---------------------------------------------------------------------- */

/** 置顶（Lucide pin）。项目置顶菜单项与行前导槽 hover 显现的钉子。 */
export function PinIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </Svg>
  );
}

/** 取消置顶（Lucide pin-off）。置顶行菜单的取消项。 */
export function PinOffIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="M12 17v5" />
      <path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89" />
      <path d="m2 2 20 20" />
      <path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11" />
    </Svg>
  );
}

/** 设置齿轮（Lucide settings）。侧栏 footer 的设置入口。 */
export function SettingsIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  );
}

export function CircleInfoIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 11v5M12 7.5h.01" />
    </Svg>
  );
}

/** 帮助（Lucide circle-help）。顶栏帮助菜单触发器。 */
export function CircleHelpIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </Svg>
  );
}

/** 准星标出文件树中的当前文件。 */
export function LocateIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
      <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** 项目文件树：目录分支连接文件节点。 */
export function FileTreeIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 4v15h6M4 6h6M4 12.5h6" />
      <rect x="10" y="3.5" width="10" height="5" rx="1" />
      <rect x="10" y="10" width="10" height="5" rx="1" />
      <rect x="10" y="16.5" width="10" height="5" rx="1" />
    </Svg>
  );
}

/** 右栏开（Lucide panel-right-open）。右栏收起时顶栏分栏开关的图标。 */
export function PanelRightOpenIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
      <path d="m10 15-3-3 3-3" />
    </Svg>
  );
}

/** 右栏关（Lucide panel-right-close）。与开态同构、箭头反向（ZCode 同名
 *  lucide 图标的双态映射）。 */
export function PanelRightCloseIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
      <path d="m8 9 3 3-3 3" />
    </Svg>
  );
}

/** 左栏开（Lucide panel-left-open）。侧栏收起时（顶栏左端/树带）的开关图标。 */
export function PanelLeftOpenIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
      <path d="m14 9 3 3-3 3" />
    </Svg>
  );
}

/** 左栏关（Lucide panel-left-close）。侧栏展开时的开关图标（ZCode
 *  DesktopTopOverlay 同名双态）。 */
export function PanelLeftCloseIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
      <path d="m16 15-3-3 3-3" />
    </Svg>
  );
}

/** 诊断（Lucide activity 心跳线）。侧栏 footer 菜单的「诊断」项。 */
export function ActivityIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
    </Svg>
  );
}

export function BarChart3Icon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="M3 3v16a2 2 0 0 0 2 2h16M8 17v-3m5 3V9m5 8V5" />
    </Svg>
  );
}

/** 复制（Lucide copy）。顶栏「复制路径」菜单项。 */
export function CopyIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </Svg>
  );
}

/** 粘贴（自绘：左向箭头落入剪贴板；lucide clipboard-paste 不在依赖内）。 */
export function ClipboardPasteIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect x="9" y="3" width="12" height="18" rx="2" />
      <path d="M2 12h9" />
      <path d="m7 8 4 4-4 4" />
    </Svg>
  );
}

/** AI（Lucide sparkles）：一大两小的星光，通用的「AI 生成」标识。 */
export function SparklesIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
      <path d="M20 3v4" />
      <path d="M22 5h-4" />
      <path d="M4 17v2" />
      <path d="M5 18H3" />
    </Svg>
  );
}

/** 导入（Lucide import）：箭头落进托盘。 */
export function ImportIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 3v12" />
      <path d="m8 11 4 4 4-4" />
      <path d="M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4" />
    </Svg>
  );
}

/** 刚起步（Lucide sprout）：一株小苗，还在长。 */
export function SproutIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7 20h10" />
      <path d="M10 20c5.5-2.5.8-6.4 3-10" />
      <path d="M9.5 9.4c1.1.8 1.8 2.2 2.3 3.7-2 .4-3.5.4-4.8-.3-1.2-.6-2.3-1.9-3-4.2 2.8-.5 4.4 0 5.5.8z" />
      <path d="M14.1 6a7 7 0 0 0-1.1 4c1.9-.1 3.3-.6 4.3-1.4 1-1 1.6-2.3 1.7-4.6-2.7.1-4 1-4.9 2z" />
    </Svg>
  );
}

/** 警告（Lucide triangle-alert）：三角加感叹号，有错误需要处理。 */
export function TriangleAlertIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </Svg>
  );
}

/** 最大化（ZCode windowIcons.ts 原路径）：圆角方框。 */
export function WindowMaximizeIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="M17.4444 5H6.55556C5.69645 5 5 5.69645 5 6.55556V17.4444C5 18.3036 5.69645 19 6.55556 19H17.4444C18.3036 19 19 18.3036 19 17.4444V6.55556C19 5.69645 18.3036 5 17.4444 5Z" />
    </Svg>
  );
}

/** 还原（ZCode windowIcons.ts 原路径）：后框缺角 + 前实框。 */
export function WindowRestoreIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="M9 5H13C16.3137 5 19 7.68629 19 11V15" />
      <rect x="5" y="9" width="10" height="10" rx="2" />
    </Svg>
  );
}

/** 归档（Lucide archive）：箱盖 + 箱体。会话右键菜单的归档项。 */
export function ArchiveIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect x="3" y="4" width="18" height="5" rx="1" />
      <path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9" />
      <path d="M10 13h4" />
    </Svg>
  );
}

/** 向上箭头（Lucide arrow-up）：查找框的上一个结果。 */
export function ArrowUpIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="m5 12 7-7 7 7" />
      <path d="M12 19V5" />
    </Svg>
  );
}

/** 越过底线向上（Lucide arrow-up-from-line）：越过当前轮立即发送。 */
export function ArrowUpFromLineIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <path d="m18 9-6-6-6 6" />
      <path d="M12 3v14" />
      <path d="M5 21h14" />
    </Svg>
  );
}

/** 退出登录（Lucide log-out）：侧栏 footer 身份菜单的登出入口。 */
export function LogInIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m10 17 5-5-5-5" />
      <path d="M15 12H3" />
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
    </Svg>
  );
}

export function LogOutIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
    </Svg>
  );
}

export function ArrowLeftIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m15 18-6-6 6-6" />
      <path d="M9 12h12" />
    </Svg>
  );
}

export function ArrowRightIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m9 18 6-6-6-6" />
      <path d="M3 12h12" />
    </Svg>
  );
}

export function MousePointer2Icon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 3l7.07 17 2.51-7.39L21 10.07z" />
      <path d="M13.6 12.6 19 18" />
    </Svg>
  );
}

export function CameraIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z" />
      <circle cx="12" cy="13" r="3.5" />
    </Svg>
  );
}

/** 运行（Lucide play）：工作流卡片上的「运行」。 */
export function PlayIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6 4.8v14.4a1 1 0 0 0 1.5.86l12-7.2a1 1 0 0 0 0-1.72l-12-7.2A1 1 0 0 0 6 4.8z" />
    </Svg>
  );
}

/** 暂停（Lucide pause）。 */
export function PauseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="14" y="4" width="4" height="16" rx="1" />
      <rect x="6" y="4" width="4" height="16" rx="1" />
    </Svg>
  );
}

/** 取消归档（Lucide archive-restore）：箱盖 + 向上箭头。 */
export function ArchiveRestoreIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect x="2" y="3" width="20" height="5" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h2" />
      <path d="M20 8v11a2 2 0 0 1-2 2h-2" />
      <path d="m9 15 3-3 3 3" />
      <path d="M12 12v9" />
    </Svg>
  );
}

export function SquareIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="5" y="5" width="14" height="14" rx="2" />
    </Svg>
  );
}

/** 通用统计用固定装饰弧，额度入口只显示真实的剩余比例。 */
export function CreditIcon({
  className,
  ratio = null,
  usageOnly = false,
}: {
  readonly className?: string;
  readonly ratio?: number | null;
  readonly usageOnly?: boolean;
}) {
  const fill = ratio === null ? null : Math.max(0, Math.min(1, ratio));
  const decorative = usageOnly && fill === null;
  const arc = decorative ? 58 : (fill ?? 0) * 100;
  return (
    <UiIcon className={className} viewBox="0 0 24 24" fill="none">
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="1.8"
        opacity={0.2}
      />
      {arc > 0 && (
        <circle
          data-credit-ring={decorative ? undefined : ""}
          cx="12"
          cy="12"
          r="10"
          pathLength="100"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeDasharray={`${arc} 100`}
          transform="rotate(-90 12 12)"
        />
      )}
      <rect
        x="8.6" y="8.6" width="6.8" height="6.8" rx="1.25"
        transform="rotate(45 12 12)" fill="currentColor" opacity="0.42"
      />
    </UiIcon>
  );
}

export function MoonIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M20.8 14.2A9 9 0 0 1 9.8 3.2a9 9 0 1 0 11 11Z" />
    </Svg>
  );
}

export function SunIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="4.5" />
      <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5" />
    </Svg>
  );
}

export function HardDriveIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m2 13 3-8a2 2 0 0 1 2-1h10a2 2 0 0 1 2 1l3 8" />
      <rect x="2" y="12" width="20" height="8" rx="2" />
      <path d="M6 16h.1M10 16h.1" />
    </Svg>
  );
}

export function DatabaseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <ellipse cx="12" cy="5" rx="9" ry="3" />
      <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
      <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
    </Svg>
  );
}

/** 任务看板（Lucide square-kanban）：方框里三列高低不一的卡片。 */
export function KanbanIcon(props: IconProps) {
  return (
    <Svg strokeWidth={2} {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M8 7v7" />
      <path d="M12 7v4" />
      <path d="M16 7v9" />
    </Svg>
  );
}

/** 日历（Lucide calendar）：任务的截止日、日期标签。 */
export function CalendarIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
    </Svg>
  );
}

/** 听诊器（Lucide stethoscope）：用于「打开诊断」等排查与诊断入口，与性能波形图区分。 */
export function StethoscopeIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M11 2v2" />
      <path d="M5 2v2" />
      <path d="M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1" />
      <path d="M8 15a6 6 0 0 0 12 0v-3" />
      <circle cx="20" cy="10" r="2" />
    </Svg>
  );
}
export function MicIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="7" y="2" width="10" height="12.5" rx="5" />
      <path d="M4 14a9 9 0 0 0 16 0M12 19v3" />
    </Svg>
  );
}

/** 收件箱（Lucide inbox）：Supervisor 独立汇报箱入口。 */
export function InboxIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </Svg>
  );
}

/** 撤回一次改动。 */
export function UndoIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </Svg>
  );
}
/** 定位：负责什么。 */
export function TargetIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1" />
    </Svg>
  );
}
