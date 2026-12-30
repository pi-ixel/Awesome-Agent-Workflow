import type {
  WrappedPersona,
  WrappedReport,
  WrappedSlideId,
} from "../types.ts";

export const MIN_WRAPPED_TURNS = 20;

export interface WrappedSlideLook {
  readonly bg: string;
  readonly ink: string;
  readonly dim: string;
  readonly accent: string;
  readonly dark: boolean;
  readonly dur: number;
  readonly label: string;
}

export const WRAPPED_LOOKS: Readonly<Record<WrappedSlideId, WrappedSlideLook>> = {
  start: {
    bg: "#D5C4FF",
    ink: "#1C1036",
    dim: "rgba(28,16,54,0.70)",
    accent: "#3B1A9E",
    dark: false,
    dur: 6500,
    label: "开场",
  },
  overview: {
    bg: "#F3F0E8",
    ink: "#0E1015",
    dim: "rgba(14,16,21,0.66)",
    accent: "#153CC6",
    dark: false,
    dur: 7000,
    label: "总览",
  },
  city: {
    bg: "#3D1BA8",
    ink: "#F6F1FF",
    dim: "rgba(246,241,255,0.78)",
    accent: "#DDFB4B",
    dark: true,
    dur: 8500,
    label: "3D城市",
  },
  models: {
    bg: "#0F1117",
    ink: "#FFFFFF",
    dim: "rgba(255,255,255,0.68)",
    accent: "#F08A5D",
    dark: true,
    dur: 7500,
    label: "模型",
  },
  code: {
    bg: "#082A20",
    ink: "#F7F3E8",
    dim: "rgba(247,243,232,0.72)",
    accent: "#6EE7B7",
    dark: true,
    dur: 7500,
    label: "代码",
  },
  workflows: {
    bg: "#0B2545",
    ink: "#F4F8FF",
    dim: "rgba(244,248,255,0.76)",
    accent: "#7CF3C2",
    dark: true,
    dur: 7500,
    label: "工作流",
  },
  hours: {
    bg: "#FFF3E2",
    ink: "#191412",
    dim: "rgba(25,20,18,0.68)",
    accent: "#C2410C",
    dark: false,
    dur: 7500,
    label: "作息",
  },
  workday: {
    bg: "#FFB8DA",
    ink: "#2B0A1E",
    dim: "rgba(43,10,30,0.74)",
    accent: "#C4005F",
    dark: false,
    dur: 8500,
    label: "超频",
  },
  thread: {
    bg: "#F2541B",
    ink: "#2A0B02",
    dim: "rgba(42,11,2,0.78)",
    accent: "#FFF3E2",
    dark: false,
    dur: 8000,
    label: "长会话",
  },
  title: {
    bg: "#153CC6",
    ink: "#FFFFFF",
    dim: "rgba(255,255,255,0.80)",
    accent: "#7DE3FF",
    dark: true,
    dur: 7000,
    label: "人设",
  },
  finale: {
    bg: "#D5C4FF",
    ink: "#1C1036",
    dim: "rgba(28,16,54,0.72)",
    accent: "#3B1A9E",
    dark: false,
    dur: 999999,
    label: "分享卡",
  },
};

export const FAMILY_META: Readonly<
  Record<string, { readonly name: string; readonly color: string }>
> = {
  claude: { name: "Claude", color: "#F08A5D" },
  gemini: { name: "Gemini", color: "#60A5FA" },
  codex: { name: "Codex", color: "#34D399" },
  other: { name: "其他", color: "#A78BFA" },
};

export function formatWrappedNumber(value: number): string {
  return Math.round(value).toLocaleString("zh-CN");
}

export function formatWrappedTokens(value: number): string {
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(1)} 万`;
  return formatWrappedNumber(value);
}

export function padHour(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  return `${String(normalized).padStart(2, "0")}:00`;
}

/** 只要有任意真实协作记录（对话轮次、工作流运行或代码变更）即可开启真实年度回顾。 */
export function hasEnoughWrappedData(report: WrappedReport): boolean {
  return (
    report.totalTurns > 0 ||
    (report.workflows?.totalRuns ?? 0) > 0 ||
    (report.codeChanges?.filesTouched ?? 0) > 0
  );
}

/**
 * 按数据充分度动态裁剪故事流章节：
 * 数据不足的章节自动跳过，绝不展示空页面，也不造假数据。
 */
export function slidesOf(report: WrappedReport): WrappedSlideId[] {
  const list: WrappedSlideId[] = ["start", "overview"];
  if (report.daily.length >= 7) {
    list.push("city");
  }
  if (report.models.ranking.length >= 1) {
    list.push("models");
  }
  if (report.codeChanges && report.codeChanges.filesTouched > 0) {
    list.push("code");
  }
  if (report.workflows && report.workflows.totalRuns > 0) {
    list.push("workflows");
  }
  if (report.totalTurns >= 5) {
    list.push("hours");
  }
  if (report.workday && report.workday.agentHours > 24) {
    list.push("workday");
  }
  if (report.longestThread && report.longestThread.prompts >= 30) {
    list.push("thread");
  }
  if (hasEnoughWrappedData(report)) {
    list.push("title");
  }
  list.push("finale");
  return list;
}

/**
 * 纯本地确定性年度人设判定规则（按稀有度从高到低匹配第一个命中的称号）。
 */
export function resolvePersona(report: WrappedReport): WrappedPersona {
  const totalHourTurns = report.hours.counts.reduce((acc, v) => acc + v, 0);
  const nightTurns = [22, 23, 0, 1, 2, 3].reduce(
    (acc, h) => acc + (report.hours.counts[h] ?? 0),
    0,
  );
  const earlyTurns = [5, 6, 7, 8].reduce(
    (acc, h) => acc + (report.hours.counts[h] ?? 0),
    0,
  );
  const nightShare = totalHourTurns > 0 ? nightTurns / totalHourTurns : 0;
  const earlyShare = totalHourTurns > 0 ? earlyTurns / totalHourTurns : 0;
  const weekendShare =
    report.totalTurns > 0 ? report.weekendTurns / report.totalTurns : 0;

  const netLines = report.codeChanges
    ? report.codeChanges.linesAdded - report.codeChanges.linesRemoved
    : 0;
  const mainModelName = report.models.mainModel?.name ?? "AI 搭档";
  const busiestLabel = padHour(report.hours.busiest);

  const commonTail = (): string[] => {
    const out: string[] = [];
    if (report.codeChanges && report.codeChanges.linesAdded > 0) {
      out.push(
        `协作净增 ${netLines >= 0 ? "+" : ""}${formatWrappedNumber(netLines)} 行代码`,
      );
    } else if (report.models.mainModel) {
      out.push(`主力模型 ${mainModelName}`);
    }
    out.push(`${busiestLabel} 灵感效率峰值`);
    if (out.length < 2) {
      out.push(`${formatWrappedNumber(report.settledSessions)} 个完整会话落地`);
    }
    return out;
  };

  // 1. 多线指挥官：单日 Agent 累计工时 >= 36h 或并发会话峰值 >= 4
  if (
    (report.workday && report.workday.agentHours >= 36) ||
    report.peakConcurrent >= 4
  ) {
    const firstReason =
      report.workday && report.workday.agentHours >= 36
        ? `单日 Agent 累计 ${report.workday.agentHours.toFixed(1)} 小时`
        : `最高 ${report.peakConcurrent} 路 Agent 并行协作`;
    return {
      id: "multiThreadCommander",
      title: "多线指挥官",
      tag: firstReason,
      desc: "你把单线程写代码变成了多 Agent 并行编排，真正跑出了超越 24 小时的研发效率。",
      reasons: [firstReason, ...commonTail()].slice(0, 3),
    };
  }

  // 2. 代码收割机：年度协作新增代码行 >= 50,000 行
  if (report.codeChanges && report.codeChanges.linesAdded >= 50_000) {
    const addedStr = formatWrappedNumber(report.codeChanges.linesAdded);
    return {
      id: "codeHarvester",
      title: "代码收割机",
      tag: `年度新增 +${addedStr} 行代码`,
      desc: "高密度产出与大刀阔斧的重构并行，你的键盘和 Agent 一起收割了整片代码森林。",
      reasons: [
        `年度新增 +${addedStr} 行代码`,
        `改写 ${formatWrappedNumber(report.codeChanges.filesTouched)} 个文件`,
        `${busiestLabel} 产出最密集`,
      ],
    };
  }

  // 3. 深夜架构师：22:00 ~ 04:00 之间的轮次占比 >= 30%
  if (nightShare >= 0.3) {
    const pct = Math.round(nightShare * 100);
    return {
      id: "nightArchitect",
      title: "深夜架构师",
      tag: `22:00~04:00 占比 ${pct}%`,
      desc: "当城市安静下来，你的架构灵感与 Agent 算力才刚刚进入全速巡航状态。",
      reasons: [`深夜轮次占比 ${pct}%`, ...commonTail()].slice(0, 3),
    };
  }

  // 4. 早鸟极客：05:00 ~ 09:00 之间的轮次占比 >= 22%
  if (earlyShare >= 0.22) {
    const pct = Math.round(earlyShare * 100);
    return {
      id: "earlyBird",
      title: "早鸟极客",
      tag: `05:00~09:00 占比 ${pct}%`,
      desc: "在大多数人还没打开编辑器之前，你已经和 Agent 推完了当天的第一波关键改动。",
      reasons: [`清晨轮次占比 ${pct}%`, ...commonTail()].slice(0, 3),
    };
  }

  // 5. 周末战神：周六/周日轮次占比 >= 32%
  if (weekendShare >= 0.32) {
    const pct = Math.round(weekendShare * 100);
    return {
      id: "weekendWarrior",
      title: "周末战神",
      tag: `周末协作占比 ${pct}%`,
      desc: "周末是你最沉浸的创作黄金档，灵感一到就能和 Agent 一起把想法直接落地。",
      reasons: [`周末轮次占比 ${pct}%`, ...commonTail()].slice(0, 3),
    };
  }

  // 6. 深度马拉松手：单会话最长轮次 >= 120 轮
  if (report.longestThread && report.longestThread.prompts >= 120) {
    const prompts = report.longestThread.prompts;
    return {
      id: "marathonRunner",
      title: "深度马拉松手",
      tag: `单会话连聊 ${prompts} 轮`,
      desc: "面对复杂硬骨头，你擅长和 Agent 持续深挖上下文，直到把整件事彻底打穿。",
      reasons: [
        `最长单会话 ${prompts} 轮`,
        `跨越 ${report.longestThread.days.length} 天持续推进`,
        `${busiestLabel} 专注峰值`,
      ],
    };
  }

  // 7. 全栈探索者：全年使用 >= 4 个不同模型家族且主力占比 < 55%
  if (report.models.familyCount >= 4 && report.models.mainFamilyShare < 0.55) {
    const pct = Math.round(report.models.mainFamilyShare * 100);
    return {
      id: "modelExplorer",
      title: "全栈探索者",
      tag: `横跨 ${report.models.familyCount} 大模型家族`,
      desc: "你不被单一模型束缚，总能按场景切换最趁手的工具，把每个模型的长处用到极致。",
      reasons: [
        `覆盖 ${report.models.familyCount} 个模型家族`,
        `主力家族占比 ${pct}%`,
        `${formatWrappedNumber(report.daily.length)} 个活跃日`,
      ],
    };
  }

  // 8. 稳健长期主义者：默认兜底称号
  return {
    id: "steadyBuilder",
    title: "稳健长期主义者",
    tag: `高效节奏 · ${busiestLabel} 黄金时段`,
    desc: "节奏清晰克制、步步为营，你已经找到了和 AI 搭档最舒适、可持续的研发节拍。",
    reasons: [
      `${busiestLabel} 效率峰值`,
      `主力模型 ${mainModelName}`,
      `${formatWrappedNumber(report.settledSessions)} 个完整会话落地`,
    ],
  };
}

/**
 * 判断是否处于年底/年初限定可见期（12 月 25 日 ~ 次年 1 月 5 日）。
 */
export function isWrappedSeason(now: Date = new Date()): boolean {
  const month = now.getMonth() + 1;
  const day = now.getDate();
  return (month === 12 && day >= 25) || (month === 1 && day <= 5);
}

/**
 * 获取限定期对应的回顾年份（1 月回顾上一年，其余月份回顾当年）。
 */
export function defaultWrappedYear(now: Date = new Date()): number {
  const month = now.getMonth() + 1;
  return month === 1 ? now.getFullYear() - 1 : now.getFullYear();
}
