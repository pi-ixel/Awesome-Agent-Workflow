import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  FAMILY_META,
  WRAPPED_LOOKS,
  formatWrappedNumber,
  formatWrappedTokens,
  hasEnoughWrappedData,
  padHour,
  resolvePersona,
  slidesOf,
} from "../model/report.ts";
import {
  formatCityHoverSubtitle,
  mountCityCanvas,
  type CityHoverInfo,
} from "../slides/CityCanvas.ts";
import { mountHoursCanvas, type HoursHoverInfo } from "../slides/HoursCanvas.ts";
import { mountLapsCanvas, type LapsController } from "../slides/LapsCanvas.ts";
import {
  mountThreadCanvas,
  type ThreadHoverInfo,
} from "../slides/ThreadCanvas.ts";
import {
  copyCanvasPngToClipboard,
  drawShareCardCanvas,
  triggerBrowserPngDownload,
} from "../share/shareCard.ts";
import type {
  WrappedReport,
  WrappedShareLayout,
  WrappedShareTheme,
  WrappedSlideId,
} from "../types.ts";
import "./WrappedModal.css";

export interface WrappedModalProps {
  readonly year: number;
  readonly isLoading: boolean;
  readonly error: string;
  readonly report: WrappedReport | null;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly onSavePng?: (
    defaultFileName: string,
    dataUrl: string,
  ) => Promise<boolean>;
}

function usePrefersReducedMotion(): boolean {
  const [isReduced, setIsReduced] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const listener = (event: MediaQueryListEvent) =>
      setIsReduced(event.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);
  return isReduced;
}

function useCountUp(
  target: number,
  isReducedMotion: boolean,
  durationMs = 900,
): number {
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (isReducedMotion) return;
    const start = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 4);
      setValue(target * eased);
      if (t < 1) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [target, isReducedMotion, durationMs]);
  return isReducedMotion ? target : value;
}

function OverviewSlide({
  report,
  isReducedMotion,
}: {
  readonly report: WrappedReport;
  readonly isReducedMotion: boolean;
}) {
  const turns = useCountUp(report.totalTurns, isReducedMotion);
  const tokens = useCountUp(report.totalTokens, isReducedMotion);
  const days = useCountUp(report.daily.length, isReducedMotion);
  const sessions = useCountUp(report.settledSessions, isReducedMotion);
  const books = Math.max(1, Math.round(report.totalTokens / 2_100_000));

  return (
    <div className="wrapped-slide-body wrapped-slide-enter">
      <div>
        <div className="wrapped-eyebrow">01 · 年度总览</div>
        <div className="wrapped-headline">
          这一年，你和 Agent 完成了{" "}
          <span className="accent">{formatWrappedNumber(turns)}</span>{" "}
          轮深度协作。
        </div>
        <div className="wrapped-kpi-grid">
          <div className="wrapped-kpi-card">
            <div className="wrapped-kpi-val">{formatWrappedTokens(tokens)}</div>
            <div className="wrapped-kpi-label">累计消耗 Tokens</div>
          </div>
          <div className="wrapped-kpi-card">
            <div className="wrapped-kpi-val">
              {formatWrappedNumber(days)} 天
            </div>
            <div className="wrapped-kpi-label">年度活跃天数</div>
          </div>
          <div className="wrapped-kpi-card">
            <div className="wrapped-kpi-val">
              {formatWrappedNumber(sessions)} 个
            </div>
            <div className="wrapped-kpi-label">完整交付会话</div>
          </div>
        </div>
        <div className="wrapped-fun-fact">
          吞吐量约等于精读 <strong>{books}</strong> 套《三体》全集
        </div>
      </div>
      <div />
    </div>
  );
}

function CitySlide({
  report,
  isReducedMotion,
}: {
  readonly report: WrappedReport;
  readonly isReducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<CityHoverInfo | null>(null);
  const peak = useMemo(
    () =>
      report.daily.reduce((best, cur) => (cur.turns > best.turns ? cur : best)),
    [report.daily],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return mountCityCanvas(canvas, report.daily, {
      isReducedMotion,
      onHover: setHover,
    });
  }, [report.daily, isReducedMotion]);

  return (
    <div className="wrapped-slide-body wrapped-slide-enter">
      <div>
        <div className="wrapped-eyebrow">02 · 3D 年度活跃城市</div>
        <div className="wrapped-headline">
          <span className="accent">{peak.day}</span> 是你今年最火力全开的一天。
        </div>
        <div className="wrapped-subline">
          你在 {report.daily.length} 个活跃日里建起了一座研发之城 · 当天发起{" "}
          {peak.turns} 轮协作 · 悬停任意大楼查看详情
        </div>
      </div>
      <div className="wrapped-viz-box">
        <canvas
          ref={canvasRef}
          className="wrapped-viz-canvas"
          role="img"
          aria-label="3D 年度活跃城市柱状图"
        />
        {hover && (
          <div
            className="wrapped-viz-tooltip"
            style={{ left: hover.x, top: hover.y }}
          >
            <div>
              {hover.day}
              {hover.isPeak ? " · 年度峰值" : ""}
            </div>
            <div>{formatCityHoverSubtitle(hover)}</div>
          </div>
        )}
      </div>
    </div>
  );
}

function ModelsSlide({ report }: { readonly report: WrappedReport }) {
  const mainModel = report.models.mainModel ?? report.models.ranking[0];
  if (!mainModel) return null;

  return (
    <div className="wrapped-slide-body wrapped-slide-enter">
      <div>
        <div className="wrapped-eyebrow">03 · 主力模型与演变</div>
        <div className="wrapped-headline">
          <span className="accent">{mainModel.name}</span>{" "}
          陪你走过了 {mainModel.days} 个主力日。
        </div>
        <div className="wrapped-subline">
          按时间维度统计各模型家族调用占比与年度主力排名。
        </div>
        <div className="wrapped-model-chart">
          {report.models.monthly.map((row) => (
            <div key={row.label} className="wrapped-month-col">
              <div className="wrapped-month-stack">
                {row.claude > 0 && (
                  <div
                    className="wrapped-month-seg"
                    style={{
                      height: `${Math.round(row.claude * 100)}%`,
                      background: FAMILY_META.claude!.color,
                    }}
                    data-hint={`${row.label} Claude ${Math.round(row.claude * 100)}%`}
                  />
                )}
                {row.gemini > 0 && (
                  <div
                    className="wrapped-month-seg"
                    style={{
                      height: `${Math.round(row.gemini * 100)}%`,
                      background: FAMILY_META.gemini!.color,
                    }}
                    data-hint={`${row.label} Gemini ${Math.round(row.gemini * 100)}%`}
                  />
                )}
                {row.codex > 0 && (
                  <div
                    className="wrapped-month-seg"
                    style={{
                      height: `${Math.round(row.codex * 100)}%`,
                      background: FAMILY_META.codex!.color,
                    }}
                    data-hint={`${row.label} Codex ${Math.round(row.codex * 100)}%`}
                  />
                )}
                {row.other > 0 && (
                  <div
                    className="wrapped-month-seg"
                    style={{
                      height: `${Math.round(row.other * 100)}%`,
                      background: FAMILY_META.other!.color,
                    }}
                    data-hint={`${row.label} 其他 ${Math.round(row.other * 100)}%`}
                  />
                )}
              </div>
              <div className="wrapped-month-lbl">{row.label}</div>
            </div>
          ))}
        </div>
        <div className="wrapped-legend-row">
          {(["claude", "gemini", "codex", "other"] as const).map((key) => (
            <span key={key} className="wrapped-legend-item">
              <i
                className="wrapped-legend-dot"
                style={{ background: FAMILY_META[key]!.color }}
              />
              {FAMILY_META[key]!.name}
            </span>
          ))}
        </div>
        <div className="wrapped-ext-chips">
          {report.models.ranking.slice(0, 4).map((item, idx) => (
            <div key={item.name} className="wrapped-ext-chip">
              #{idx + 1} {item.name} <span>{item.days} 天</span>
            </div>
          ))}
        </div>
      </div>
      <div />
    </div>
  );
}

function CodeSlide({
  report,
  isReducedMotion,
}: {
  readonly report: WrappedReport;
  readonly isReducedMotion: boolean;
}) {
  const code = report.codeChanges;
  const files = useCountUp(code?.filesTouched ?? 0, isReducedMotion);
  const added = useCountUp(code?.linesAdded ?? 0, isReducedMotion);
  const removed = useCountUp(code?.linesRemoved ?? 0, isReducedMotion);
  if (!code) return null;

  const net = code.linesAdded - code.linesRemoved;
  const total = Math.max(1, code.linesAdded + code.linesRemoved);
  const addPct = Math.round((code.linesAdded / total) * 100);

  return (
    <div className="wrapped-slide-body wrapped-slide-enter">
      <div>
        <div className="wrapped-eyebrow">04 · AAW 专属 · 代码协作产出</div>
        <div className="wrapped-headline">
          今年一起改写了{" "}
          <span className="accent">{formatWrappedNumber(files)}</span> 个文件。
        </div>
        <div className="wrapped-subline">
          来自本机 Turn Changes 审计记录：新增与重构并进，净沉淀{" "}
          {net >= 0 ? "+" : ""}
          {formatWrappedNumber(net)} 行。
        </div>
        <div className="wrapped-code-hero">
          <div>
            <div className="wrapped-code-stat" style={{ color: "#6EE7B7" }}>
              +{formatWrappedNumber(added)}
            </div>
            <div className="wrapped-kpi-label">新增代码行</div>
          </div>
          <div>
            <div className="wrapped-code-stat" style={{ color: "#FB7185" }}>
              -{formatWrappedNumber(removed)}
            </div>
            <div className="wrapped-kpi-label">精简/重构行</div>
          </div>
        </div>
        <div className="wrapped-code-track">
          <div className="wrapped-code-add" style={{ width: `${addPct}%` }} />
          <div
            className="wrapped-code-del"
            style={{ width: `${100 - addPct}%` }}
          />
        </div>
        <div className="wrapped-ext-chips">
          {code.topExts.map((ext) => (
            <div key={ext.ext} className="wrapped-ext-chip">
              <span>{ext.ext}</span> {ext.files} 文件
            </div>
          ))}
        </div>
      </div>
      <div />
    </div>
  );
}

function HoursSlide({
  report,
  isReducedMotion,
}: {
  readonly report: WrappedReport;
  readonly isReducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<HoursHoverInfo | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return mountHoursCanvas(canvas, report.hours, {
      isReducedMotion,
      onHover: setHover,
    });
  }, [report.hours, isReducedMotion]);

  return (
    <div className="wrapped-slide-body wrapped-slide-enter">
      <div>
        <div className="wrapped-eyebrow">05 · 24 小时研发节律</div>
        <div className="wrapped-headline">
          <span className="accent">{padHour(report.hours.busiest)}</span>{" "}
          是你灵感最密集的黄金一小时。
        </div>
        <div className="wrapped-subline">
          {padHour(report.hours.quietFrom)} ~{" "}
          {padHour(report.hours.quietFrom + report.hours.quietLen)}{" "}
          是你最安静的休息窗口 · 悬停曲线查看每小时轮次
        </div>
      </div>
      <div className="wrapped-viz-box">
        <canvas
          ref={canvasRef}
          className="wrapped-viz-canvas"
          role="img"
          aria-label="24 小时研发节律曲线"
        />
        {hover && (
          <div
            className="wrapped-viz-tooltip"
            style={{ left: hover.x, top: hover.y }}
          >
            <div>
              {padHour(hover.hour)} ~ {padHour(hover.hour + 1)}
            </div>
            <div>{hover.turns} 轮对话</div>
          </div>
        )}
      </div>
    </div>
  );
}

function WorkdaySlide({
  report,
  isReducedMotion,
}: {
  readonly report: WrappedReport;
  readonly isReducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctrlRef = useRef<LapsController | null>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const wd = report.workday;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !wd) return;
    const ctrl = mountLapsCanvas(canvas, wd.threads, {
      isReducedMotion,
      onHoverThread: setActiveIdx,
    });
    ctrlRef.current = ctrl;
    return () => {
      ctrl.dispose();
      ctrlRef.current = null;
    };
  }, [wd, isReducedMotion]);

  if (!wd) return null;

  return (
    <div className="wrapped-slide-body wrapped-slide-enter">
      <div>
        <div className="wrapped-eyebrow">06 · 螺旋 24 小时表盘 · 单日超频</div>
        <div className="wrapped-headline">
          <span className="accent">{wd.day}</span>，Agent 替你工作了{" "}
          <span className="accent">{wd.agentHours.toFixed(1)} 小时</span>。
        </div>
        <div className="wrapped-subline">
          内圈是普通人的 24 小时，外圈玫红是你通过多会话并行拓展出的超额工时（单轮超过 3h 等待人工已自动剔除）。
        </div>
      </div>
      <div className="wrapped-workday-grid">
        <div className="wrapped-clock-wrap">
          <canvas
            ref={canvasRef}
            style={{ width: 260, height: 260, display: "block" }}
            role="img"
            aria-label="螺旋 24 小时超频表盘"
          />
          <div className="wrapped-clock-center">
            <div style={{ fontSize: 28, fontWeight: 900, color: "#C4005F" }}>
              {wd.agentHours.toFixed(1)}h
            </div>
            <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.7 }}>
              超越 24h 表盘
            </div>
          </div>
        </div>
        <div className="wrapped-workday-list">
          {wd.threads.map((thread, idx) => {
            const localTitle =
              report.threadTitles[thread.id] ?? `会话 #${idx + 1}`;
            return (
              <div
                key={thread.id}
                className={`wrapped-workday-item${activeIdx === idx ? " active" : ""}`}
                onMouseEnter={() => {
                  setActiveIdx(idx);
                  ctrlRef.current?.setHighlightedThread(idx);
                }}
                onMouseLeave={() => {
                  setActiveIdx(null);
                  ctrlRef.current?.setHighlightedThread(null);
                }}
              >
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    marginRight: 10,
                  }}
                >
                  {localTitle}
                </span>
                <span style={{ color: "#C4005F", flexShrink: 0 }}>
                  {thread.hours.toFixed(1)}h
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function ThreadSlide({
  report,
  isReducedMotion,
}: {
  readonly report: WrappedReport;
  readonly isReducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<ThreadHoverInfo | null>(null);
  const lt = report.longestThread;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !lt) return;
    return mountThreadCanvas(canvas, lt, {
      isReducedMotion,
      onHover: setHover,
    });
  }, [lt, isReducedMotion]);

  if (!lt) return null;
  const localTitle = report.threadTitles[lt.id];

  return (
    <div className="wrapped-slide-body wrapped-slide-enter">
      <div>
        <div className="wrapped-eyebrow">07 · 最长马拉松会话</div>
        <div className="wrapped-headline">
          单次会话连聊 <span className="accent">{lt.prompts} 轮</span>，跨越{" "}
          {lt.days.length} 天。
        </div>
        <div className="wrapped-subline">
          {localTitle
            ? `本机标题：《${localTitle}》（导出分享图时自动隐藏）· 悬停色块看每日分布`
            : "每块代表一次深度对话，按天交替着色 · 悬停色块看每日分布"}
        </div>
      </div>
      <div className="wrapped-viz-box">
        <canvas
          ref={canvasRef}
          className="wrapped-viz-canvas"
          role="img"
          aria-label="蛇形折叠最长会话丝带"
        />
        {hover && (
          <div
            className="wrapped-viz-tooltip"
            style={{ left: hover.x, top: hover.y }}
          >
            <div>
              {hover.day} · 当天推进 {hover.dayPrompts} 轮
            </div>
            <div>
              第 {hover.promptIndex} / {hover.totalPrompts} 轮
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function FinaleSlide({
  report,
  onReplay,
  onSavePng,
}: {
  readonly report: WrappedReport;
  readonly onReplay: () => void;
  readonly onSavePng?: (
    defaultFileName: string,
    dataUrl: string,
  ) => Promise<boolean>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [layout, setLayout] = useState<WrappedShareLayout>("land");
  const [theme, setTheme] = useState<WrappedShareTheme>("dark");
  const [feedback, setFeedback] = useState("");
  const persona = useMemo(() => resolvePersona(report), [report]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawShareCardCanvas(canvas, report, persona, theme, layout);
  }, [report, persona, theme, layout]);

  const handleDownload = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const filename = `AAW-Desktop-Wrapped-${report.year}-${layout}-${theme}.png`;
    try {
      const dataUrl = canvas.toDataURL("image/png");
      if (onSavePng) {
        const saved = await onSavePng(filename, dataUrl);
        if (saved) setFeedback("已保存高清 PNG");
        return;
      }
      triggerBrowserPngDownload(canvas, filename);
      setFeedback("已导出高清 PNG");
    } catch (error) {
      setFeedback(`导出失败：${String(error)}`);
    }
  };

  const handleCopy = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const ok = await copyCanvasPngToClipboard(canvas);
      setFeedback(ok ? "已复制到剪贴板" : "当前环境不支持直接复制图片");
    } catch {
      setFeedback("复制失败，请使用导出 PNG");
    }
  };

  return (
    <div
      className="wrapped-slide-body"
      style={{ paddingTop: 54, paddingBottom: 62 }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div>
          <div className="wrapped-eyebrow">终章 · 高清脱敏 Bento 分享卡</div>
          <div className="wrapped-headline" style={{ fontSize: 22 }}>
            明年继续并肩。
          </div>
        </div>
        <div
          style={{
            fontSize: 11,
            fontWeight: 600,
            color: "var(--wr-dim)",
          }}
        >
          1600×1000 / 1080×1480 高清导出 · 零项目/路径/标题泄露
        </div>
      </div>

      <div className="wrapped-finale-wrap">
        <div className="wrapped-card-preview-box">
          <canvas
            ref={canvasRef}
            className="wrapped-card-preview-canvas"
            aria-label="脱敏年度回顾分享卡预览"
          />
        </div>
        <div className="wrapped-finale-actions">
          <div className="wrapped-seg-pair" role="group" aria-label="版式切换">
            <button
              type="button"
              className={layout === "land" ? "active" : ""}
              onClick={() => setLayout("land")}
            >
              横版
            </button>
            <button
              type="button"
              className={layout === "port" ? "active" : ""}
              onClick={() => setLayout("port")}
            >
              竖版
            </button>
          </div>
          <div className="wrapped-seg-pair" role="group" aria-label="外框配色">
            <button
              type="button"
              className={theme === "dark" ? "active" : ""}
              onClick={() => setTheme("dark")}
            >
              深色框
            </button>
            <button
              type="button"
              className={theme === "light" ? "active" : ""}
              onClick={() => setTheme("light")}
            >
              浅色框
            </button>
          </div>
          <button
            type="button"
            className="wrapped-action-btn primary"
            onClick={() => {
              void handleDownload();
            }}
          >
            导出高清 PNG
          </button>
          <button
            type="button"
            className="wrapped-action-btn secondary"
            onClick={() => {
              void handleCopy();
            }}
          >
            复制分享图
          </button>
          <button
            type="button"
            className="wrapped-action-btn secondary"
            onClick={onReplay}
          >
            从头重播
          </button>
          {feedback && (
            <div
              role="status"
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: "var(--wr-accent)",
                textAlign: "center",
              }}
            >
              {feedback}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function WrappedModal({
  year,
  isLoading,
  error,
  report,
  onClose,
  onRetry,
  onSavePng,
}: WrappedModalProps) {
  const isReducedMotion = usePrefersReducedMotion();
  const activeReport = report;
  const slides = useMemo<WrappedSlideId[]>(
    () => (activeReport ? slidesOf(activeReport) : ["start"]),
    [activeReport],
  );
  const persona = useMemo(
    () => (activeReport ? resolvePersona(activeReport) : null),
    [activeReport],
  );

  const [slideIdx, setSlideIdx] = useState(0);
  const [isPaused, setIsPaused] = useState(isReducedMotion);
  const [curtain, setCurtain] = useState<{
    readonly key: number;
    readonly bg: string;
    readonly isPrev: boolean;
  } | null>(null);
  const [progressPct, setProgressPct] = useState(0);

  const slideStartRef = useRef(0);
  const elapsedBeforePauseRef = useRef(0);
  const curtainSeqRef = useRef(0);
  const safeSlideIdx = Math.min(slideIdx, Math.max(0, slides.length - 1));

  const goTo = useCallback(
    (nextIdx: number) => {
      const clamped = Math.max(0, Math.min(slides.length - 1, nextIdx));
      if (clamped === safeSlideIdx) return;
      if (!isReducedMotion) {
        const prevLook = WRAPPED_LOOKS[slides[safeSlideIdx]!];
        curtainSeqRef.current += 1;
        setCurtain({
          key: curtainSeqRef.current,
          bg: prevLook.bg,
          isPrev: clamped < safeSlideIdx,
        });
      }
      setSlideIdx(clamped);
      setProgressPct(0);
      elapsedBeforePauseRef.current = 0;
      slideStartRef.current = performance.now();
    },
    [slides, safeSlideIdx, isReducedMotion],
  );

  // 清除幕布
  useEffect(() => {
    if (!curtain) return;
    const timer = window.setTimeout(() => setCurtain(null), 440);
    return () => window.clearTimeout(timer);
  }, [curtain]);

  const togglePlay = useCallback(() => {
    if (slideIdx >= slides.length - 1) {
      setIsPaused(false);
      goTo(0);
      return;
    }
    setIsPaused((prev) => {
      if (!prev) {
        elapsedBeforePauseRef.current +=
          performance.now() - slideStartRef.current;
        return true;
      }
      slideStartRef.current = performance.now();
      return false;
    });
  }, [slideIdx, slides.length, goTo]);

  // 键盘导航：Esc 关闭、←/→ 翻页、Space 暂停/继续
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goTo(slideIdx + 1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        goTo(slideIdx - 1);
      } else if (event.key === " ") {
        event.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, goTo, slideIdx, togglePlay]);

  const isEligible = Boolean(activeReport && hasEnoughWrappedData(activeReport));
  const currentId: WrappedSlideId = slides[safeSlideIdx] ?? "start";
  const look = WRAPPED_LOOKS[currentId];
  const displayProgressPct =
    safeSlideIdx >= slides.length - 1 ? 100 : progressPct;

  // 自动播放进度条循环
  useEffect(() => {
    if (
      !isEligible ||
      isPaused ||
      isReducedMotion ||
      safeSlideIdx >= slides.length - 1
    ) {
      return;
    }
    slideStartRef.current = performance.now();
    let rafId = 0;
    const dur = look.dur;
    const tick = (now: number) => {
      const elapsed =
        elapsedBeforePauseRef.current + (now - slideStartRef.current);
      const pct = Math.min(100, (elapsed / dur) * 100);
      setProgressPct(pct);
      if (elapsed >= dur) {
        goTo(safeSlideIdx + 1);
        return;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    isEligible,
    isPaused,
    isReducedMotion,
    safeSlideIdx,
    slides.length,
    look.dur,
    goTo,
  ]);

  const stageVars = {
    "--wr-bg": look.bg,
    "--wr-ink": look.ink,
    "--wr-dim": look.dim,
    "--wr-accent": look.accent,
    "--wr-chrome": look.dark ? "#F5F6F8" : "#111318",
  } as CSSProperties;

  const modalNode = (
    <div
      className="wrapped-backdrop"
      data-modal-layer="wrapped"
      role="dialog"
      aria-modal="true"
      aria-label={`${year} 年度回顾`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="wrapped-stage" style={stageVars}>
        {/* 顶部进度条 */}
        {isEligible && (
          <div className="wrapped-progress-row">
            {slides.map((id, idx) => (
              <button
                key={id}
                type="button"
                className="wrapped-progress-seg"
                data-hint={WRAPPED_LOOKS[id].label}
                aria-label={`跳转到第 ${idx + 1} 章：${WRAPPED_LOOKS[id].label}`}
                onClick={() => goTo(idx)}
              >
                <div
                  className="wrapped-progress-fill"
                  style={{
                    width:
                      idx < safeSlideIdx
                        ? "100%"
                        : idx === safeSlideIdx
                          ? `${displayProgressPct}%`
                          : "0%",
                  }}
                />
              </button>
            ))}
          </div>
        )}

        {/* 顶部品牌栏与关闭按钮 */}
        <div className="wrapped-top-meta">
          <div className="wrapped-brand-chip">
            AAW Desktop · Wrapped {activeReport?.year ?? year}
          </div>
          <div className="wrapped-top-right">
            {isEligible && (
              <span className="wrapped-slide-counter">
                {slideIdx + 1} / {slides.length}
              </span>
            )}
            <button
              type="button"
              className="wrapped-close-btn"
              aria-label="关闭年度回顾"
              data-hint="关闭 (Esc)"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>

        {/* 翻页幕布 */}
        {curtain && (
          <div
            key={curtain.key}
            className={`wrapped-curtain${curtain.isPrev ? " prev" : ""}`}
            style={{ background: curtain.bg }}
          />
        )}

        {/* 加载态 */}
        {isLoading && (
          <div className="wrapped-empty-screen">
            <div className="wrapped-eyebrow">正在整理年度记忆</div>
            <div className="wrapped-headline">正在读取本机用量与协作记录…</div>
            <div className="wrapped-subline">
              全部计算仅在本机完成，零网络上传。
            </div>
          </div>
        )}

        {/* 错误态 */}
        {!isLoading && error && (
          <div className="wrapped-empty-screen">
            <div className="wrapped-eyebrow">读取失败</div>
            <div className="wrapped-headline">暂时无法生成年度回顾</div>
            <div className="wrapped-subline">{error}</div>
            <button
              type="button"
              className="wrapped-action-btn primary"
              onClick={onRetry}
            >
              重新读取
            </button>
          </div>
        )}

        {/* 纯零记录迎新页：不造假数据，温和预告即将点亮的专属年度画卷 */}
        {!isLoading && !error && activeReport && !isEligible && (
          <div className="wrapped-empty-screen wrapped-slide-enter">
            <div className="wrapped-eyebrow">
              AAW Desktop · {activeReport.year} 研发记忆
            </div>
            <div className="wrapped-headline">
              你的 <span className="accent">{activeReport.year}</span>{" "}
              故事，正等待第一行 Prompt 落笔。
            </div>
            <div className="wrapped-subline">
              这台电脑暂时还没有记入年度协作记录。只要开始第一轮对话或运行一次工作流，你的专属年度画卷就会自动开始生长——无需额外配置，全部数据仅留在本地。
            </div>
            <div className="wrapped-preview-chips">
              <span className="wrapped-preview-chip">✦ 3D 活跃城市</span>
              <span className="wrapped-preview-chip">✦ 主力模型演变</span>
              <span className="wrapped-preview-chip">✦ 代码产出与工作流战绩</span>
              <span className="wrapped-preview-chip">✦ 专属 Bento 分享卡</span>
            </div>
            <button
              type="button"
              className="wrapped-action-btn primary"
              style={{ marginTop: 6 }}
              onClick={onClose}
            >
              开启第一轮协作 →
            </button>
          </div>
        )}

        {/* 正常故事流 */}
        {!isLoading && !error && activeReport && isEligible && (
          <>
            {currentId === "start" && (
              <div className="wrapped-start-stage wrapped-slide-enter">
                <div className="wrapped-start-top">
                  <div>
                    <div className="wrapped-eyebrow">
                      AAW Desktop · 本地年度回顾
                    </div>
                    <div className="wrapped-headline" style={{ fontSize: 36 }}>
                      你的 <span className="accent">{activeReport.year}</span>，
                      <br />
                      和 Agent 并肩的一年。
                    </div>
                    <div className="wrapped-subline">
                      基于本机 usage.sqlite 与代码变更日志生成，全程零上传。
                    </div>
                  </div>
                  <div className="wrapped-start-wordmark">
                    AAW {String(activeReport.year).slice(-2)}
                  </div>
                </div>
                <div className="wrapped-start-bottom">
                  <div className="wrapped-start-mirror">
                    AAW {String(activeReport.year).slice(-2)}
                  </div>
                  <div
                    style={{
                      zIndex: 2,
                      fontSize: 13,
                      fontWeight: 700,
                      color: "#1C1036",
                    }}
                  >
                    {activeReport.since ? `起始于 ${activeReport.since} · ` : ""}共{" "}
                    {slides.length} 章专属故事
                  </div>
                  <button
                    type="button"
                    className="wrapped-action-btn primary"
                    style={{ zIndex: 2, padding: "10px 20px" }}
                    onClick={() => goTo(1)}
                  >
                    开启回顾 →
                  </button>
                </div>
              </div>
            )}

            {currentId === "overview" && (
              <OverviewSlide
                report={activeReport}
                isReducedMotion={isReducedMotion}
              />
            )}

            {currentId === "city" && (
              <CitySlide
                report={activeReport}
                isReducedMotion={isReducedMotion}
              />
            )}

            {currentId === "models" && <ModelsSlide report={activeReport} />}

            {currentId === "code" && (
              <CodeSlide
                report={activeReport}
                isReducedMotion={isReducedMotion}
              />
            )}

            {currentId === "workflows" && activeReport.workflows && (
              <div className="wrapped-slide-body wrapped-slide-enter">
                <div>
                  <div className="wrapped-eyebrow">
                    AAW 专属 · SDD 工作流战绩
                  </div>
                  <div className="wrapped-headline">
                    这一年启动了{" "}
                    <span className="accent">
                      {formatWrappedNumber(activeReport.workflows.totalRuns)}
                    </span>{" "}
                    次工程工作流，完整交付{" "}
                    <span className="accent">
                      {formatWrappedNumber(
                        activeReport.workflows.completedRuns,
                      )}
                    </span>{" "}
                    次。
                  </div>
                  <div className="wrapped-subline">
                    来自本机工作流引擎记录：累计推进{" "}
                    {formatWrappedNumber(activeReport.workflows.completedSteps)}{" "}
                    个自动化研发节点。
                  </div>
                  <div className="wrapped-kpi-grid">
                    <div className="wrapped-kpi-card">
                      <div className="wrapped-kpi-val">
                        {formatWrappedNumber(activeReport.workflows.totalRuns)}
                      </div>
                      <div className="wrapped-kpi-label">年度启动工作流</div>
                    </div>
                    <div className="wrapped-kpi-card">
                      <div className="wrapped-kpi-val">
                        {formatWrappedNumber(
                          activeReport.workflows.completedRuns,
                        )}
                      </div>
                      <div className="wrapped-kpi-label">完整交付通关</div>
                    </div>
                    <div className="wrapped-kpi-card">
                      <div className="wrapped-kpi-val">
                        {formatWrappedNumber(
                          activeReport.workflows.completedSteps,
                        )}
                      </div>
                      <div className="wrapped-kpi-label">完成研发节点数</div>
                    </div>
                  </div>
                  {activeReport.workflows.topWorkflows.length > 0 && (
                    <div className="wrapped-ext-chips" style={{ marginTop: 18 }}>
                      {activeReport.workflows.topWorkflows.map((wf) => (
                        <div key={wf.name} className="wrapped-ext-chip">
                          <span>{wf.name}</span> {wf.runs} 次
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div />
              </div>
            )}

            {currentId === "hours" && (
              <HoursSlide
                report={activeReport}
                isReducedMotion={isReducedMotion}
              />
            )}

            {currentId === "workday" && (
              <WorkdaySlide
                report={activeReport}
                isReducedMotion={isReducedMotion}
              />
            )}

            {currentId === "thread" && (
              <ThreadSlide
                report={activeReport}
                isReducedMotion={isReducedMotion}
              />
            )}

            {currentId === "title" && persona && (
              <div
                className="wrapped-slide-body wrapped-slide-enter"
                style={{ justifyContent: "center" }}
              >
                <div>
                  <div className="wrapped-persona-badge">
                    {activeReport.year} 年度研发人设 · {persona.tag}
                  </div>
                  <div className="wrapped-persona-title">{persona.title}</div>
                  <div
                    className="wrapped-subline"
                    style={{ fontSize: 16, marginTop: 14 }}
                  >
                    {persona.desc}
                  </div>
                  <div className="wrapped-reason-row">
                    {persona.reasons.map((reason) => (
                      <div key={reason} className="wrapped-reason-chip">
                        ✦ {reason}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {currentId === "finale" && (
              <FinaleSlide
                report={activeReport}
                onReplay={() => {
                  setIsPaused(false);
                  goTo(0);
                }}
                onSavePng={onSavePng}
              />
            )}

            {/* 底部播放控制条 */}
            {currentId !== "start" && (
              <div className="wrapped-transport">
                <div className="wrapped-transport-group">
                  <button
                    type="button"
                    className="wrapped-t-btn"
                    disabled={slideIdx === 0}
                    onClick={() => goTo(slideIdx - 1)}
                  >
                    ← 上一页
                  </button>
                  <button
                    type="button"
                    className="wrapped-t-btn"
                    onClick={togglePlay}
                  >
                    {slideIdx >= slides.length - 1
                      ? "↻ 重播"
                      : isPaused
                        ? "▶ 继续"
                        : "⏸ 暂停"}
                  </button>
                  <button
                    type="button"
                    className="wrapped-t-btn"
                    disabled={slideIdx >= slides.length - 1}
                    onClick={() => goTo(slideIdx + 1)}
                  >
                    下一页 →
                  </button>
                </div>
                <span className="wrapped-kbd-hint">
                  支持方向键 ← → / 空格暂停 / Esc 关闭
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(modalNode, document.body)
    : modalNode;
}
