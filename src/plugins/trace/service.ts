import type {
  TraceHost,
  TraceRange,
  TraceTarget,
} from "../../contracts/trace/types.ts";
import { buildTrace, type Stream } from "./model/index.ts";
const FILE_LIMIT = 64 * 1024 * 1024,
  ROW_LIMIT = 50000,
  SESSION_LIMIT = 128 * 1024 * 1024;
export function openTrace(host: TraceHost, target: TraceTarget) {
  type Indexed = Stream & { ranges: TraceRange[] };
  let streams = new Map<string, Indexed>();
  let signature: string | undefined;
  let cached:
    | {
        missing: boolean;
        partial: boolean;
        model: ReturnType<typeof buildTrace>;
      }
    | undefined;
  return {
    async refresh(current: () => boolean = () => true) {
      const manifest = await host.sources(target);
      if (!current()) return;
      const revision = JSON.stringify(manifest);
      if (cached && revision === signature) return cached;
      let retry = false;
      const next = new Map<string, Indexed>();
      let count = 0,
        bytes = 0,
        partial = Boolean(manifest.partial);
      // Reserve every reusable stream before spending the remaining session budget.
      for (const file of manifest.sources ?? []) {
        if (!current()) return;
        const old = streams.get(file.name);
        let reusable: Indexed | undefined;
        if (old && old.file.created === file.created) {
          if (
            file.size === old.file.size &&
            file.modified === old.file.modified
          )
            reusable = old;
          else if (file.size > old.file.size && old.ranges.length) {
            try {
              const fingerprint = await host.verify(
                target,
                file.name,
                old.ranges,
              );
              if (!current()) return;
              if (fingerprint)
                reusable = {
                  ...old,
                  ranges: [{ end: old.offset, fingerprint }],
                };
            } catch (error) {
              if (file.name === "main") throw error;
              retry = true;
            }
          }
        }
        const stream: Indexed = reusable
          ? {
              ...reusable,
              file,
              rows: [...reusable.rows],
              ranges: [...reusable.ranges],
            }
          : { file, rows: [], ranges: [], offset: 0, partial: false };
        next.set(file.name, stream);
        bytes += stream.offset;
        count += stream.rows.length;
      }
      for (const s of next.values()) {
        const { file } = s;
        const end = Math.min(
          file.size,
          FILE_LIMIT,
          s.offset + SESSION_LIMIT - bytes,
        );
        try {
          while (s.offset < end && count < ROW_LIMIT) {
            if (!current()) return;
            const maxRows = Math.min(256, ROW_LIMIT - count);
            const page = await host.page(target, file.name, s.offset, {
              end,
              maxRows,
            });
            if (!current()) return;
            if (page.missing) throw Error("轨迹文件已移动");
            if (
              page.next < s.offset ||
              page.next > end ||
              page.rows.length > maxRows
            )
              throw Error("轨迹页超出读取边界");
            s.partial ||= page.partial;
            const delta = page.next - s.offset;
            if (delta === 0) break;
            s.offset = page.next;
            s.ranges.push({ end: page.next, fingerprint: page.fingerprint });
            s.rows.push(...page.rows);
            count += page.rows.length;
            bytes += delta;
            if (page.pending) break;
          }
        } catch (error) {
          if (file.name === "main") throw error;
          partial = true;
          retry = true;
        }
        partial ||=
          s.partial ||
          end < file.size ||
          (count >= ROW_LIMIT && s.offset < file.size);
      }
      if (!current()) return;
      streams = next;
      signature = retry ? undefined : revision;
      cached = {
        missing: !!manifest.missing,
        partial,
        model: buildTrace(next),
      };
      return cached;
    },
    detail: (source: string, offset: number, hash: string, block?: number) =>
      host.detail(target, source, offset, hash, block),
  };
}
export type TraceReader = ReturnType<typeof openTrace>;
export type TraceView = NonNullable<
  Awaited<ReturnType<TraceReader["refresh"]>>
>;
export interface TraceService {
  open(target: TraceTarget): TraceReader | undefined;
}
declare module "cordis" {
  interface Context {
    trace: TraceService;
  }
}
