import type { WrappedReport } from "./types.ts";

import type {} from "cordis";

export type {
  WrappedCodeChanges,
  WrappedDay,
  WrappedHours,
  WrappedLongestThread,
  WrappedModelPeriod,
  WrappedModelRank,
  WrappedModels,
  WrappedPersona,
  WrappedPersonaId,
  WrappedReport,
  WrappedShareLayout,
  WrappedShareTheme,
  WrappedSlideId,
  WrappedWorkday,
} from "./types.ts";

declare module "cordis" {
  interface Context {
    wrapped: WrappedService;
  }
}

export interface WrappedService {
  /** 打开年度回顾全屏故事流；默认读取当前年份。 */
  open(year?: number): Promise<void>;
  /** 关闭年度回顾全屏故事流。 */
  close(): void;
  /** 读取指定年份的本地年度回顾报告（60s 内存缓存由 Rust 侧提供）。 */
  readReport(year?: number): Promise<WrappedReport | null>;
  /** 当前是否处于年底/年初限定展示期（12 月 15 日 ~ 次年 1 月 31 日）。 */
  isSeason(now?: Date): boolean;
  /** 是否存在未读小红点（仅在限定期内且当年未看过时为 true）。 */
  hasUnread(now?: Date): boolean;
  /** 订阅未读/打开状态变化。 */
  subscribe(listener: () => void): () => void;
}
