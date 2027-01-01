import {modelDisplay} from "../modelDisplay.ts";
import { BrandIcon } from "../../../../shared/ui/BrandIcon.tsx";
import { UiIcon } from "../../../../shared/ui/UiIcon.tsx";
import { isVisibleQueuedPrompt } from "../queuedPrompt.ts";
import { BotIcon } from "../../../../shared/ui/icons.tsx";
import { SegmentedControl } from "../../../../shared/ui/controls/SegmentedControl.tsx";
import type { ThoughtLevel } from "../../../agentRuntime/service.ts";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { SessionPerformanceBadge } from "./SessionPerformanceBadge.tsx";
import { HintSurface } from "../../../../shared/ui/controls/HintSurface.tsx";
import { HintNumber } from "../../../../shared/ui/controls/HintNumber.tsx";
import { UsageMeter } from "../../../../shared/ui/controls/UsageMeter.tsx";
import { RefreshButton } from "../../../../shared/ui/controls/RefreshButton.tsx";
import { formatTokenCount } from "../../../../shared/formatTokenCount.ts";
import { useSessionValue, useApprovalValue, useRuntimeValue } from "../../ui/bindings/conversationView.ts";
import { useSessionCommands } from "./useSessionCommands.ts";
/**
 * 输入区状态行（runtimeStatusStore 的消费端）：把 iCode 推过来、此前被
 * 丢弃的会话能力信息放到用户视线落点。
 *
 * 布局分工（状态行的左右两簇）：
 * - 右簇（InputStatusRight）：上下文用量**圆环**（最近一次调用占当前模型
 *   窗口的百分比，悬停弹「上下文容量」浮框；ZCode 工具栏同款几何与配色）+
 *   模型标识（模型名优先，回落 profile id）——「现在用什么模型、窗口还剩
 *   多少」是发送前的最后一眼，放在发送钮一侧。
 *
 * 模型标识在有可用清单时升级为切换器（session/set_model）。
 *
 * TurnStatusRow 是对话流末尾的相位行（思考中 / 工具运行中 n / 生成中）：
 * 状态长在消息流里而不是输入框上——用户盯着的是对话，不是输入条。
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { StatusChipMenu } from "./StatusChipMenu.tsx";

/** 模型标识短格式：裸 hash 只留前 12 位（悬停见全量）。 */
function shortModelLabel(label: string): string {
  return /^[0-9a-f]{16,}$/i.test(label) ? label.slice(0, 12) : label;
}

// 品牌图标来自 Lobe Icons 和 ZCode，许可证与资源一起保留。
const modelBrandIcons: readonly (readonly [string, string, "mono"?])[] = [
  ["claude", "/model-icons/claude-color.svg"],
  ["glm", "/model-icons/zcode.png"],
  ["deepseek", "/model-icons/deepseek-color.svg"],
  ["gemini", "/model-icons/gemini-color.svg"],
  ["gpt", "/model-icons/openai.svg", "mono"],
];

// Agent 报的档位名有英文也有中文，常见档位统一成中文。
const thoughtLevelNames: Readonly<Record<string, string>> = {
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  ultra: "超高",
  persistent: "持续",
};

function thoughtLevelName(level: ThoughtLevel, value: string): string {
  return (
    thoughtLevelNames[value] ??
    level.options.find((option) => option.value === value)?.name ??
    value
  );
}

function ThoughtLevelPicker({
  level,
  onChange,
}: {
  readonly level: ThoughtLevel;
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    // 菜单窄，标签放上面；档位排不下时整档换行，「极高」这类名字不断开。
    <div className="flex flex-col gap-1 px-2 pb-1.5 whitespace-nowrap">
      <span className="text-ui-sm text-ink-mute">推理强度</span>
      <SegmentedControl
        groupLabel="推理强度"
        value={level.current}
        fullWidth
        options={level.options.map(({ value }) => ({
          value,
          label: thoughtLevelName(level, value),
        }))}
        onChange={onChange}
      />
    </div>
  );
}

function ModelIcon({ label }: { readonly label: string }) {
  const name = label.toLowerCase();
  const brand = modelBrandIcons.find(([identifier]) => name.includes(identifier));
  if (!brand)
    return <BotIcon className="ui-icon-16 shrink-0 text-ink-mute" aria-hidden={true} />;
  const [, icon, mono] = brand;
  return <BrandIcon src={icon} mono={mono === "mono"} />;
}

/** 悬停明细的多行文本。 */
function hoverLines(lines: readonly string[]): string {
  return lines.filter((line) => line.length > 0).join("\n");
}

/** 百分比短格式（ZCode 口径：92.7% 一位小数，0% 整数）。 */
function formatPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

/** 悬停浮框常量：宽 320（ZCode !w-80）、贴触发器上缘 2px、贴视口边距 8px。 */
const POPOVER_WIDTH_PX = 320;
const POPOVER_GAP_PX = 2;
const POPOVER_MARGIN_PX = 8;

/** 明细色阶（ZCode AJ 同式：主色对 surface 逐级 color-mix 淡出）。 */
const USAGE_CHART_COLORS = [
  "var(--color-info)",
  "color-mix(in oklab, var(--color-info) 78%, var(--color-surface))",
  "color-mix(in oklab, var(--color-info) 58%, var(--color-surface))",
  "color-mix(in oklab, var(--color-info) 42%, var(--color-surface))",
  "color-mix(in oklab, var(--color-info) 28%, var(--color-surface))",
  "color-mix(in oklab, var(--color-info) 16%, var(--color-surface))",
];

/** 圆环几何（ZCode 聊天工具栏 kJt 像素对齐）：14px 视口（viewBox 24）、
 *  半径 10、4px 描边（渲染后 ≈2.33px）、圆头进度弧 12 点起顺时针。 */
const RING_RADIUS = 10;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** 上下文用量圆环（ZCode 同款：无行内百分比，悬停弹「上下文容量」浮框；
 *  轨道 opacity 0.25 / 进度弧 0.7，颜色随文字 currentColor）。 */
export function ContextRing(): React.JSX.Element {
  const usage = useRuntimeValue((state) => state.usage);
  const sessionUsageAsOf = useRuntimeValue((state) => state.usage?.sessionUsageAsOf ?? null);
  const reportedCapacity = useRuntimeValue(
    (state) => state.usage?.maxContextTokens ?? state.runtime.maxContextTokens,
  );
  const cachedContext = useRuntimeValue((state) => state.cachedContext);
  const hasReportedCapacity =
    reportedCapacity !== null && Number.isFinite(reportedCapacity) && reportedCapacity > 0;
  const modelCapacity = useSessionValue((state) => {
    const id = state.pendingModelId ?? state.currentModelId;
    return id ? (state.refreshedModels ?? state.availableModels)
      .find((model) => model.modelId === id)?.maxContextTokens : undefined;
  });
  const maxContextTokens = hasReportedCapacity
    ? reportedCapacity
    : cachedContext?.capacity ?? modelCapacity ?? null;
  const [open, setOpen] = useState(false);
  const [cardPos, setCardPos] = useState<{
    readonly left: number;
    readonly bottom: number;
  } | null>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keepOpen = () => clearTimeout(closeTimer.current);
  const closeSoon = () => {
    keepOpen();
    closeTimer.current = setTimeout(() => setOpen(false), 150);
  };
  // 打开期间视口滚动/缩放会让 fixed 定位失准，直接收卡（HintTooltip 同策略）
  useEffect(() => {
    if (!open) {
      return;
    }
    const close = (): void => {
      setOpen(false);
    };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      keepOpen();
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);
  // 上下文口径与会话累计消耗严格分离。
  const used = !hasReportedCapacity && cachedContext
    ? cachedContext.used
    : usage?.contextUsed ??
      (cachedContext?.capacity === maxContextTokens ? cachedContext.used : null);
  const capacityKnown =
    maxContextTokens !== null &&
    Number.isFinite(maxContextTokens) &&
    maxContextTokens > 0;
  const usedKnown = used !== null && Number.isFinite(used) && used >= 0;
  const pct =
    capacityKnown && usedKnown
      ? Math.round((used / maxContextTokens) * 1000) / 10
      : null;
  const invalidUsage =
    (used !== null && !usedKnown) ||
    (capacityKnown && usedKnown && used > maxContextTokens);
  const clamped =
    invalidUsage || pct === null ? 0 : Math.min(100, Math.max(0, pct));
  const cacheReadTokens = usage?.totalSessionCacheHitTokens;
  const cacheDenominator = usage?.basis === "prompt-total"
    ? usage.totalSessionTokens
    : usage?.totalSessionInputTokens;
  const hasSessionUsage = usage?.basis === "prompt-total" ||
    [usage?.totalSessionTokens, usage?.totalSessionInputTokens, usage?.totalSessionOutputTokens, cacheReadTokens]
      .some((value) => value != null);
  const cacheRate = cacheReadTokens != null && cacheDenominator != null && cacheDenominator > 0
    ? (cacheReadTokens / cacheDenominator) * 100
    : null;
  const tokens = (value: number | null | undefined) => value == null
    ? "未知" : `${value.toLocaleString("en-US")} tok`;
  // 构成明细（消息/系统工具/MCP 工具/技能/系统提示词/其他）：chrys 的
  // _chrys/usage_update 尚不推送分类数据，接上后填充此数组即出明细区
  const breakdown: readonly {
    readonly label: string;
    readonly percent: number;
  }[] = [];
  const openCard = (): void => {
    keepOpen();
    const rect = anchorRef.current?.getBoundingClientRect();
    if (rect === undefined) {
      return;
    }
    // ZCode side=top sideOffset=2：贴触发器上方 2px；浮框右缘对齐触发器
    //（环贴着发送钮在行尾，居中会溢出视口），左缘夹进可视区
    const left = Math.max(
      POPOVER_MARGIN_PX,
      Math.min(
        rect.right - POPOVER_WIDTH_PX,
        window.innerWidth - POPOVER_WIDTH_PX - POPOVER_MARGIN_PX,
      ),
    );
    setCardPos({
      left,
      bottom: window.innerHeight - rect.top + POPOVER_GAP_PX,
    });
    setOpen(true);
  };
  return (
    <>
    <IconButton
      iconSize="compact"
      ref={anchorRef}
      className="flex shrink-0 items-center justify-center rounded-control text-ink-mute hover:bg-hover"
      data-status="context"
      aria-label={pct === null ? "上下文用量：容量或用量未知" : "上下文用量"}
      onClick={openCard}
      onFocus={openCard}
      onBlur={closeSoon}
      onMouseEnter={openCard}
      onMouseLeave={closeSoon}
    >
      <UiIcon viewBox="0 0 24 24" className="ui-icon-14 shrink-0">
        {/* 轨道：currentColor @ 0.25（ZCode kJt 同款） */}
        <circle
          cx="12"
          cy="12"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="4"
          className="stroke-current opacity-25"
        />
        {/* 进度弧：currentColor @ 0.7，dashoffset = C×(1−占比) */}
        <circle
          cx="12"
          cy="12"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - clamped / 100)}
          className={`stroke-current ${clamped > 0 ? "opacity-70" : "opacity-0"}`}
          style={{ transform: "rotate(-90deg)", transformOrigin: "center" }}
        />
      </UiIcon>
    </IconButton>
      {createPortal(
            <HintSurface
              open={open && cardPos !== null}
              unfoldFrom="bottom"
              role="dialog"
              aria-label="上下文容量"
              onMouseEnter={keepOpen}
              onMouseLeave={closeSoon}
              className="fixed z-[60] w-80 overflow-hidden"
              style={cardPos ?? undefined}
            >
              <div className="w-full space-y-3 p-3">
                {/* 头部保留用量，百分比固定在进度条内右侧。 */}
                <div className="space-y-2">
                  <div className="mb-3 flex min-w-0 items-baseline gap-3">
                    <span className="shrink-0 text-ui-base font-medium text-ink">
                      上下文容量
                    </span>
                    <span className="ml-auto shrink-0 text-right text-ui-sm text-ink-mute">
                      <HintNumber value={usedKnown ? formatTokenCount(used) : "未知"} />/
                      <HintNumber value={capacityKnown
                        ? formatTokenCount(maxContextTokens)
                        : "容量未知"} />
                      {(invalidUsage || pct === null) && (
                        <>（{invalidUsage ? "上报异常" : "未知"}）</>
                      )}
                    </span>
                  </div>
                  {pct !== null && !invalidUsage ? (
                    <UsageMeter label="上下文占用" percent={pct} />
                  ) : null}
                </div>
                {/* 构成明细：色块 + 名称 + 占比（ZCode 同款行式） */}
                {breakdown.length > 0 ? (
                  <div className="grid gap-1.5" aria-label="上下文构成">
                    {breakdown.map((item, index) => (
                      <div
                        key={item.label}
                        className="flex min-w-0 items-center gap-2 text-ui-sm"
                      >
                        <span
                          aria-hidden={true}
                          className="size-2 shrink-0 rounded-control border border-line"
                          style={{
                            backgroundColor:
                              USAGE_CHART_COLORS[
                                Math.min(index, USAGE_CHART_COLORS.length - 1)
                              ],
                          }}
                        />
                        <span className="min-w-0 truncate text-ink-mute">
                          {item.label}
                        </span>
                        <span className="ml-auto min-w-10 shrink-0 text-right text-ui-sm text-ink">
                          <HintNumber value={formatPercent(item.percent)} />
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
                {usage && (
                  <>
                    <div className="flex items-baseline justify-between gap-3 text-ui-sm">
                      <span className="text-ink-mute">缓存命中率</span>
                      <span className="shrink-0 text-right text-ink"><HintNumber value={cacheRate === null ? "未知" : formatPercent(cacheRate)} /></span>
                    </div>
                    <div className="flex items-baseline justify-between gap-3 text-ui-sm">
                      <span className="text-ink-mute">缓存读取</span>
                      <span className="shrink-0 text-right text-ink"><HintNumber value={tokens(cacheReadTokens)} /></span>
                    </div>
                    <div className="space-y-3 border-t border-line pt-3">
                      {hasSessionUsage && (
                        <div className="space-y-1">
                          <div className="flex items-baseline justify-between gap-3 text-ui-sm">
                            <span className="text-ink-mute">会话总用量</span>
                            <span className="shrink-0 text-right text-ink"><HintNumber value={tokens(usage.totalSessionTokens)} /></span>
                          </div>
                          {sessionUsageAsOf !== null && (
                            <p className="text-right text-ui-caption text-ink-mute">截至第 {sessionUsageAsOf} 轮，最新轮未上报</p>
                          )}
                        </div>
                      )}
                      <div className="flex items-baseline justify-between gap-3 text-ui-sm">
                        <span className="text-ink-mute">输入累计</span>
                        <span className="shrink-0 text-right text-ink"><HintNumber value={tokens(usage.totalSessionInputTokens)} /></span>
                      </div>
                      <div className="flex items-baseline justify-between gap-3 text-ui-sm">
                        <span className="text-ink-mute">输出累计</span>
                        <span className="shrink-0 text-right text-ink"><HintNumber value={tokens(usage.totalSessionOutputTokens)} /></span>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </HintSurface>,
            document.body,
          )}
    </>
  );
}

/**
 * 模型菜单优先显示下一条消息所选模型，保留 ACP 报告的当前模型作回退。
 */
export function ModelTag(): React.JSX.Element {
  const sessionModelLabel = useSessionValue((state) => state.modelLabel);
  const sessionModels = useSessionValue((state) => state.availableModels);
  const catalogState = useSessionValue((state) => state.modelCatalogState);
  const refreshedModels = useSessionValue((state) => state.refreshedModels);
  const availableModels = refreshedModels ?? sessionModels;
  const currentModelId = useSessionValue((state) => state.currentModelId);
  const { switchModel, switchThoughtLevel, refreshModels } = useSessionCommands();
  const thoughtLevel = useSessionValue((state) => state.thoughtLevel);
  const pendingModelId = useSessionValue((state) => state.pendingModelId);
  const isBound = useSessionValue((state) => state.isBound);
  const modelSelectionError = useSessionValue(
    (state) => state.modelSelectionError,
  );
  const runtime = useRuntimeValue((state) => state.runtime);
  const selectedModelId = pendingModelId ?? currentModelId;
  const visibleModels=availableModels.map(m=>({...m,name:catalogState?modelDisplay(m.modelId,m.name):m.name}));
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const model of visibleModels) {
    if (names.has(model.name)) repeated.add(model.name);
    names.add(model.name);
  }
  const label =
    (selectedModelId !== null
      ? (availableModels.find((model) => model.modelId === selectedModelId)
          ?.name ??
        sessionModels.find((model) => model.modelId === selectedModelId)
          ?.name ??
        selectedModelId)
      : null) ??
    (catalogState ? "选择模型" : null) ??
    runtime.modelName ??
    runtime.modelProfileId ??
    sessionModelLabel;
  const effectiveCurrentId =
    selectedModelId ??
    (label !== null
      ? (availableModels.find(
          (model) => model.modelId === label || model.name === label,
        )?.modelId ?? null)
      : null);
  if (availableModels.length === 0 && !isBound) {
    return (
      <span
        className="flex min-w-0 items-center gap-1 px-1.5 py-0.5 text-sm text-ink-mute"
        data-hint={hoverLines([label ?? "", selectedModelId ?? runtime.modelProvider ?? ""])}
      >
        {label !== null && <ModelIcon label={label} />}
        <span className="truncate">
          {label === null ? "—" : shortModelLabel(catalogState ? modelDisplay(selectedModelId ?? label,label) : label)}
        </span>
      </span>
    );
  }
  return (
    <StatusChipMenu
      title={
        modelSelectionError
          ? `模型切换失败：${modelSelectionError}`
          : hoverLines([
              `模型：${label ?? "—"}（此 Agent 的新会话会优先使用上次确认的模型）`,
              thoughtLevel
                ? `推理强度：${thoughtLevelName(thoughtLevel, thoughtLevel.current)}`
                : "",
              selectedModelId && selectedModelId !== label ? selectedModelId : "",
              catalogState === "failed" ? "模型清单未刷新" : "",
            ])
      }
      menuLabel="模型选择"
      // 窄窗里审批先收成图标，模型名至少留几个字。
      minWidthClass="min-w-[4.5rem]"
      leadingIcon={label === null ? undefined : <ModelIcon label={label} />}
      search={{
        label: "搜索模型",
        emptyLabel: catalogState === "failed" ? "模型清单读取失败，请刷新" : catalogState === "pending" ? "正在读取模型" : "暂无可用模型",
        noMatchesLabel: "未找到匹配的模型",
        action: isBound ? <RefreshButton label="刷新模型" onRefresh={refreshModels} /> : undefined,
      }}
      header={
        modelSelectionError ||
        (catalogState === "failed" && availableModels.length > 0) ||
        thoughtLevel ? (
          <>
            {modelSelectionError ? (
              <p role="status" className="px-2 pb-1 text-ui-sm text-danger-ink">
                模型切换失败：{modelSelectionError}
              </p>
            ) : catalogState === "failed" && availableModels.length > 0 ? (
              <p role="status" className="px-2 pb-1 text-ui-sm text-ink-mute">
                模型清单未刷新，显示上次结果
              </p>
            ) : null}
            {thoughtLevel && (
              <ThoughtLevelPicker level={thoughtLevel} onChange={switchThoughtLevel} />
            )}
          </>
        ) : undefined
      }
      label={
        <span className="block max-w-40 truncate">
          {label === null ? "—" : shortModelLabel(catalogState ? modelDisplay(selectedModelId ?? label,label) : label)}
        </span>
      }
      entries={visibleModels.map((model) => ({
        id: model.modelId,
        label: model.name,
        description:repeated.has(model.name)?model.modelId.split("/")[0]:undefined,
        icon: <ModelIcon label={model.name} />,
        isLabelSingleLine: true,
        radio: true,
        selected: model.modelId === effectiveCurrentId,
        onSelect: () => { switchModel(model.modelId); },
      }))}
    />
  );
}

/** 右簇：上下文圆环 + 模型（ZCode 工具栏同序：环在模型名前）。单一
 *  items-center 容器——外层工具栏行是 items-end，拆散成兄弟会被贴底
 *  对齐，环和模型文字就错位了。 */
export function InputStatusRight(): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <SessionPerformanceBadge />
      <ContextRing />
      {/* 模型比统计多 0.5 单位内边距，抵消差值让圆环两侧等距。 */}
      <div className="-ms-0.5 min-w-0">
        <ModelTag />
      </div>
    </div>
  );
}

/**
 * 对话流末尾显示执行状态提示和排队计数。
 */
export function TurnStatusRow(): React.JSX.Element | null {
  const isAgentRunning = useSessionValue((state) => state.isAgentRunning);
  const turnState = useSessionValue((state) => state.turnState);
  const isWaitingForActivity = useSessionValue(
    (state) => state.isWaitingForActivity,
  );
  const queuedCount = useSessionValue(
    (state) => state.queuedPrompts.filter((item) => isVisibleQueuedPrompt(item, state)).length,
  );
  // 等你回答/审批时轮次还开着（Promise 未 resolve），但相位不是
  // 「思考中/生成中」——是「在等你」，本行退场让位给问答面板
  const pendingCount = useApprovalValue((state) => state.pending.length);
  const hasNotice =
    turnState === "unknown" ||
    turnState === "cancelling" ||
    isWaitingForActivity;
  if (
    !isAgentRunning ||
    (!hasNotice && queuedCount === 0) ||
    (pendingCount > 0 && turnState !== "cancelling" && turnState !== "unknown")
  ) {
    return null;
  }
  return (
    <li
      aria-live="polite"
      data-turn-status=""
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-1 py-1.5 text-ui-sm"
    >
      {turnState === "unknown" ? (
        <span className="text-ink-faint">
          执行状态未确认，请检查连接；当前轮次仍被保留
        </span>
      ) : turnState === "cancelling" ? (
        <span className="text-ink-faint">
          {isWaitingForActivity ? "仍在等待取消确认…" : "正在取消，等待确认…"}
        </span>
      ) : isWaitingForActivity ? (
        <span className="text-ink-faint">暂未收到新进度，仍在等待响应…</span>
      ) : null}
      {queuedCount > 0 ? (
        <span className="text-ink-ghost">（{queuedCount} 条排队待发）</span>
      ) : null}
    </li>
  );
}
