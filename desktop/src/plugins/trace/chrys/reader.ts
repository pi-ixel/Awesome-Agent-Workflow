import type { TraceHost, TraceTarget } from "../../../contracts/trace/types.ts";
import type { TraceReader } from "../service.ts";
import { parseChrysTrace } from "./model.ts";

export function openChrysTrace(
  read: NonNullable<TraceHost["archive"]>,
  target: TraceTarget,
): TraceReader {
  let revision = 0;
  let details: unknown[] = [];
  return {
    async refresh(current = () => true) {
      const archive = await read(target);
      if (!current()) return;
      const parsed = parseChrysTrace(archive, String(revision + 1));
      revision++;
      details = parsed.details;
      return {
        model: parsed.model,
        missing: !archive.snapshot,
        partial: archive.partial,
      };
    },
    detail(_source, offset, fingerprint) {
      if (
        fingerprint !== String(revision) ||
        offset < 0 ||
        offset >= details.length
      )
        return Promise.reject(new Error("轨迹已变化，请刷新"));
      const raw = details[offset];
      const value =
        typeof raw === "string" ? raw : (JSON.stringify(raw, null, 2) ?? "");
      return Promise.resolve({
        text: value.slice(0, 65536),
        truncated: value.length > 65536,
      });
    },
  };
}
