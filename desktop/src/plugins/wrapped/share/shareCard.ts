import {
  FAMILY_META,
  formatWrappedNumber,
  formatWrappedTokens,
  padHour,
} from "../model/report.ts";
import type {
  WrappedPersona,
  WrappedReport,
  WrappedShareLayout,
  WrappedShareTheme,
} from "../types.ts";

const FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

/**
 * 绘制几何折纸风格小狐狸矢量标识（严格对齐评审原型）。
 */
function drawFoxMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  fill: string,
  eyeCutFill: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 32;
  ctx.scale(s, s);
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(4, 5);
  ctx.lineTo(12, 11);
  ctx.lineTo(20, 11);
  ctx.lineTo(28, 5);
  ctx.lineTo(29, 17);
  ctx.lineTo(16, 28);
  ctx.lineTo(3, 17);
  ctx.closePath();
  ctx.fill();

  // 双眼几何镂空（使用背景色填充，避免 destination-out 穿透底框）
  ctx.fillStyle = eyeCutFill;
  ctx.beginPath();
  ctx.moveTo(11, 16);
  ctx.lineTo(13.5, 16);
  ctx.lineTo(12.2, 18.5);
  ctx.closePath();
  ctx.moveTo(21, 16);
  ctx.lineTo(18.5, 16);
  ctx.lineTo(19.8, 18.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxSize: number,
  weight: number,
  maxW: number,
): number {
  let size = maxSize;
  while (size > 16) {
    ctx.font = `${weight} ${size}px ${FONT_FAMILY}`;
    if (ctx.measureText(text).width <= maxW) return size;
    size -= 2;
  }
  return size;
}

/**
 * 脱敏高清 Bento 分享卡绘制引擎。
 * - 支持横版（1600×1000）与竖版（1080×1480）
 * - 支持深色框与浅色框切换
 * - 严格脱敏：绝不引用 report.threadTitles、项目名或任何本地文件路径
 */
export function drawShareCardCanvas(
  canvas: HTMLCanvasElement,
  report: WrappedReport,
  persona: WrappedPersona,
  theme: WrappedShareTheme,
  layout: WrappedShareLayout = "land",
): void {
  const isPortrait = layout === "port";
  const W = isPortrait ? 1080 : 1600;
  const H = isPortrait ? 1480 : 1000;
  const edge = isPortrait ? 42 : 44;
  const gap = 18;
  const radius = 26;
  const pad = 36;

  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const isDark = theme === "dark";
  const frameBg = isDark ? "#07080B" : "#F4F2EC";

  const drawTile = (
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
  ) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
  };

  // 1. 外框底色
  ctx.fillStyle = frameBg;
  ctx.fillRect(0, 0, W, H);

  // 2. 顶部品牌栏
  const bandH = isPortrait ? 84 : 74;
  const brandInk = isDark ? "#F4EFE6" : "#0B0D12";
  const brandDim = isDark ? "rgba(244,239,230,0.62)" : "rgba(11,13,18,0.58)";

  drawFoxMark(
    ctx,
    edge + 2,
    edge + 14,
    40,
    isDark ? "#DDFB4B" : "#3B1A9E",
    frameBg,
  );
  ctx.fillStyle = brandInk;
  ctx.font = `800 36px ${FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("AAW Desktop", edge + 54, edge + 46);

  ctx.fillStyle = brandDim;
  ctx.font = `700 32px ${FONT_FAMILY}`;
  ctx.textAlign = "right";
  ctx.fillText(`Wrapped ${report.year}`, W - edge - 4, edge + 45);
  ctx.textAlign = "left";

  // 3. 主卡（主力模型 + 人设胶囊 + 月度堆叠演变图）
  const hero = isPortrait
    ? { x: edge, y: edge + bandH, w: W - edge * 2, h: 520 }
    : { x: edge, y: edge + bandH, w: 690, h: H - edge * 2 - bandH };
  drawTile(hero.x, hero.y, hero.w, hero.h, "#12151E");

  const heroW = hero.w - pad * 2;
  const mainModel = report.models.mainModel ?? {
    name: "AI Agent",
    family: "claude",
    days: report.daily.length,
    turns: report.totalTurns,
  };
  const mainColor = FAMILY_META[mainModel.family]?.color ?? "#F08A5D";

  ctx.fillStyle = "rgba(244,239,230,0.66)";
  ctx.font = `600 24px ${FONT_FAMILY}`;
  ctx.fillText("我的年度主力模型", hero.x + pad, hero.y + pad + 22);

  // 右上角人设胶囊
  const personaText = `✦ ${persona.title}`;
  ctx.font = `700 22px ${FONT_FAMILY}`;
  const pillW = ctx.measureText(personaText).width + 32;
  ctx.fillStyle = "rgba(221,251,75,0.14)";
  ctx.beginPath();
  ctx.roundRect(hero.x + hero.w - pad - pillW, hero.y + pad - 6, pillW, 40, 999);
  ctx.fill();
  ctx.fillStyle = "#DDFB4B";
  ctx.textAlign = "center";
  ctx.fillText(
    personaText,
    hero.x + hero.w - pad - pillW / 2,
    hero.y + pad + 22,
  );
  ctx.textAlign = "left";

  const titleSz = fitFontSize(
    ctx,
    mainModel.name,
    isPortrait ? 72 : 68,
    800,
    heroW,
  );
  ctx.fillStyle = mainColor;
  ctx.font = `800 ${titleSz}px ${FONT_FAMILY}`;
  const titleY = hero.y + pad + 44 + titleSz;
  ctx.fillText(mainModel.name, hero.x + pad, titleY);

  ctx.fillStyle = "#F4EFE6";
  ctx.font = `600 28px ${FONT_FAMILY}`;
  ctx.fillText(`全年霸榜主力 ${mainModel.days} 天`, hero.x + pad, titleY + 46);

  // 模型家族图例
  const legY = titleY + 96;
  let lx = hero.x + pad;
  const legendKeys = ["claude", "gemini", "codex"] as const;
  for (const key of legendKeys) {
    const meta = FAMILY_META[key]!;
    ctx.fillStyle = meta.color;
    ctx.beginPath();
    ctx.roundRect(lx, legY - 15, 18, 18, 5);
    ctx.fill();
    ctx.fillStyle = "rgba(244,239,230,0.84)";
    ctx.font = `600 22px ${FONT_FAMILY}`;
    ctx.fillText(meta.name, lx + 26, legY + 1);
    lx += 26 + ctx.measureText(meta.name).width + 30;
  }

  // 月度/周度堆叠演变图
  const chartTop = legY + 26;
  const chartBottom = hero.y + hero.h - pad - 34;
  const chartH = Math.max(40, chartBottom - chartTop);
  const periods = report.models.monthly;
  if (periods.length > 0) {
    const step = (heroW + 10) / periods.length;
    const barW = Math.max(14, step - 10);
    periods.forEach((period, idx) => {
      const x = hero.x + pad + idx * step;
      let y = chartBottom;
      const entries: readonly [string, number][] = [
        ["claude", period.claude],
        ["gemini", period.gemini],
        ["codex", period.codex],
        ["other", period.other],
      ];
      for (const [familyKey, share] of entries) {
        const h = share * chartH;
        if (h < 2) continue;
        y -= h;
        ctx.fillStyle = FAMILY_META[familyKey]?.color ?? "#A78BFA";
        ctx.beginPath();
        ctx.roundRect(x, y + 2, barW, Math.max(2, h - 4), 7);
        ctx.fill();
      }
      if (periods.length <= 6 || idx % 2 === 0 || idx === periods.length - 1) {
        ctx.fillStyle = "rgba(244,239,230,0.56)";
        ctx.font = `600 18px ${FONT_FAMILY}`;
        ctx.textAlign = "center";
        ctx.fillText(period.label, x + barW / 2, chartBottom + 28);
        ctx.textAlign = "left";
      }
    });
  }

  // 4. 右侧/下方 4 行 Bento 网格
  const right = isPortrait
    ? {
        x: edge,
        y: hero.y + hero.h + gap,
        w: hero.w,
        h: H - edge - (hero.y + hero.h + gap),
      }
    : {
        x: hero.x + hero.w + gap,
        y: hero.y,
        w: W - edge * 2 - hero.w - gap,
        h: hero.h,
      };

  const rows = 4;
  const rowH = (right.h - gap * (rows - 1)) / rows;
  const rowY = (idx: number) => right.y + idx * (rowH + gap);
  const halfW = (right.w - gap) / 2;

  const drawStatTile = (
    rect: { x: number; y: number; w: number; h: number },
    fill: string,
    value: string,
    unit: string,
    fg: string,
    dim: string,
    badge?: { readonly text: string; readonly color: string },
  ) => {
    drawTile(rect.x, rect.y, rect.w, rect.h, fill);
    const room = rect.w - pad * 2;
    const valSz = fitFontSize(
      ctx,
      value,
      Math.min(84, Math.floor(rect.h * 0.48)),
      900,
      room,
    );
    const baseY = rect.y + rect.h * 0.56;
    ctx.fillStyle = fg;
    ctx.font = `900 ${valSz}px ${FONT_FAMILY}`;
    ctx.fillText(value, rect.x + pad, baseY);

    const unitSz = fitFontSize(ctx, unit, 24, 600, room);
    ctx.fillStyle = dim;
    ctx.font = `600 ${unitSz}px ${FONT_FAMILY}`;
    ctx.fillText(unit, rect.x + pad, rect.y + rect.h - 26);

    if (badge) {
      ctx.fillStyle = badge.color;
      ctx.font = `700 22px ${FONT_FAMILY}`;
      ctx.textAlign = "right";
      ctx.fillText(badge.text, rect.x + rect.w - pad, rect.y + 38);
      ctx.textAlign = "left";
    }
  };

  // Row 0: 总轮次/会话（电光蓝） + 单日超频工时或交付会话（樱花粉）
  const r0LeftW = report.workday ? Math.round(halfW * 1.06) : halfW;
  drawStatTile(
    { x: right.x, y: rowY(0), w: r0LeftW, h: rowH },
    "#153CC6",
    formatWrappedNumber(report.totalTurns),
    "年度深度协作轮次",
    "#FFFFFF",
    "rgba(255,255,255,0.82)",
    { text: `${formatWrappedNumber(report.settledSessions)} 会话交付`, color: "#7DE3FF" },
  );
  const r0RightX = right.x + r0LeftW + gap;
  if (report.workday) {
    drawStatTile(
      { x: r0RightX, y: rowY(0), w: right.x + right.w - r0RightX, h: rowH },
      "#FFB8DA",
      `${report.workday.agentHours.toFixed(1)}h`,
      "单日最高 Agent 累计工时",
      "#2B0A1E",
      "rgba(43,10,30,0.74)",
      { text: "超频日", color: "#C4005F" },
    );
  } else {
    drawStatTile(
      { x: r0RightX, y: rowY(0), w: right.x + right.w - r0RightX, h: rowH },
      "#FFB8DA",
      formatWrappedNumber(report.settledSessions),
      "年度完整交付会话",
      "#2B0A1E",
      "rgba(43,10,30,0.74)",
    );
  }

  // Row 1: 荧光青柠 — 最高峰时刻 + 24h 柱状图
  const r1 = { x: right.x, y: rowY(1), w: right.w, h: rowH };
  drawTile(r1.x, r1.y, r1.w, r1.h, "#DDFB4B");
  const hrLabel = padHour(report.hours.busiest);
  const leftTextW = r1.w * 0.3;
  const hrSz = fitFontSize(
    ctx,
    hrLabel,
    Math.min(78, Math.floor(rowH * 0.48)),
    900,
    leftTextW,
  );
  ctx.fillStyle = "#111214";
  ctx.font = `900 ${hrSz}px ${FONT_FAMILY}`;
  ctx.fillText(hrLabel, r1.x + pad, r1.y + rowH * 0.56);
  ctx.fillStyle = "rgba(17,18,20,0.72)";
  ctx.font = `600 22px ${FONT_FAMILY}`;
  ctx.fillText("灵感最燃一小时", r1.x + pad, r1.y + rowH - 26);

  const hx0 = r1.x + pad + leftTextW + 20;
  const hAreaW = r1.x + r1.w - pad - hx0;
  const hStep = (hAreaW + 5) / 24;
  const hRoom = Math.max(20, rowH - 48);
  const counts = Array.from({ length: 24 }, (_, idx) => report.hours.counts[idx] ?? 0);
  const maxHr = Math.max(1, ...counts);
  counts.forEach((cnt, hr) => {
    const bh = Math.max(6, (cnt / maxHr) * hRoom);
    ctx.fillStyle =
      hr === report.hours.busiest ? "#3D1BA8" : "rgba(17,18,20,0.82)";
    ctx.beginPath();
    ctx.roundRect(
      hx0 + hr * hStep,
      r1.y + 24 + (hRoom - bh),
      Math.max(4, hStep - 5),
      bh,
      4,
    );
    ctx.fill();
  });

  // Row 2: 绯红（总 Token） + 薄荷绿（净增代码行或年度人设）
  const books = Math.max(1, Math.round(report.totalTokens / 2_100_000));
  drawStatTile(
    { x: right.x, y: rowY(2), w: halfW, h: rowH },
    "#B81D0C",
    formatWrappedTokens(report.totalTokens),
    `累计 Tokens · 约 ${books} 套《三体》`,
    "#FFF6EC",
    "rgba(255,246,236,0.84)",
  );
  if (report.codeChanges) {
    const net = report.codeChanges.linesAdded - report.codeChanges.linesRemoved;
    drawStatTile(
      {
        x: right.x + halfW + gap,
        y: rowY(2),
        w: right.w - halfW - gap,
        h: rowH,
      },
      "#CFF3E1",
      `${net >= 0 ? "+" : ""}${formatWrappedNumber(net)}`,
      `净增代码行 · ${formatWrappedNumber(report.codeChanges.filesTouched)} 个文件`,
      "#04261C",
      "rgba(4,38,28,0.74)",
    );
  } else {
    drawStatTile(
      {
        x: right.x + halfW + gap,
        y: rowY(2),
        w: right.w - halfW - gap,
        h: rowH,
      },
      "#CFF3E1",
      persona.title,
      `${report.year} 年度研发人设`,
      "#04261C",
      "rgba(4,38,28,0.74)",
    );
  }

  // Row 3: 暖杏 — 活跃天数 + 4 阶年度热力图方阵
  const r3 = { x: right.x, y: rowY(3), w: right.w, h: rowH };
  drawTile(r3.x, r3.y, r3.w, r3.h, "#FFF3E2");
  const daysStr = formatWrappedNumber(report.daily.length);
  const dTextW = r3.w * 0.26;
  const dSz = fitFontSize(
    ctx,
    daysStr,
    Math.min(78, Math.floor(rowH * 0.48)),
    900,
    dTextW,
  );
  ctx.fillStyle = "#191412";
  ctx.font = `900 ${dSz}px ${FONT_FAMILY}`;
  ctx.fillText(daysStr, r3.x + pad, r3.y + rowH * 0.56);
  ctx.fillStyle = "rgba(25,20,18,0.72)";
  ctx.font = `600 22px ${FONT_FAMILY}`;
  ctx.fillText("年度活跃天数", r3.x + pad, r3.y + rowH - 26);

  if (report.daily.length > 0) {
    const dayOf = (s: string) =>
      Math.round(Date.parse(`${s}T00:00:00Z`) / 86_400_000);
    const firstD = dayOf(report.daily[0]!.day);
    const monday = firstD - ((firstD + 3) % 7);
    const lastD = dayOf(report.daily[report.daily.length - 1]!.day);
    const weeks = Math.max(20, Math.floor((lastD - monday) / 7) + 1);
    const hmX0 = r3.x + pad + dTextW + 18;
    const hmAvailW = r3.x + r3.w - pad - hmX0;
    const pitch = Math.min(hmAvailW / weeks, (rowH - 44) / 7);
    const hmLeft = r3.x + r3.w - pad - pitch * weeks;
    const hmTop = r3.y + (rowH - pitch * 7) / 2;

    const byDay = new Map(report.daily.map((d) => [dayOf(d.day), d.turns]));
    const sorted = report.daily.map((d) => d.turns).sort((a, b) => a - b);
    const shades = ["#FFC98A", "#FB923C", "#DC4A0B", "#7C2408"] as const;

    for (let i = 0; i < weeks * 7; i++) {
      const val = byDay.get(monday + i);
      let fill = "rgba(25,20,18,0.08)";
      if (val !== undefined) {
        const rank = sorted.findIndex((x) => x >= val) + 1;
        const lvl = Math.min(3, Math.floor((rank / sorted.length) * 4));
        fill = shades[lvl]!;
      }
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.roundRect(
        hmLeft + Math.floor(i / 7) * pitch,
        hmTop + (i % 7) * pitch,
        pitch * 0.82,
        pitch * 0.82,
        Math.max(2, pitch * 0.22),
      );
      ctx.fill();
    }
  }
}

export async function copyCanvasPngToClipboard(
  canvas: HTMLCanvasElement,
): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof ClipboardItem === "undefined"
  ) {
    return false;
  }
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) return false;
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  return true;
}

export function triggerBrowserPngDownload(
  canvas: HTMLCanvasElement,
  filename: string,
): void {
  const link = document.createElement("a");
  link.download = filename;
  link.href = canvas.toDataURL("image/png");
  link.click();
}
