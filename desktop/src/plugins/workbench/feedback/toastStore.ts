import { createStore } from "zustand";
import type { ToastInput, ToastItem, ToastSnapshot } from "./types.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";

import { createLogger } from "../../../shared/logging/logger.ts";

export function createToastStore(logger = createLogger("ui")) {
  let active = true;
  let nextId = 1;
  const store = createStore<ToastSnapshot>(() => ({ items: [] }));
  const view = createSnapshotView(store, (state) => state);
  return {
    view: view.snapshot,
    push: (input: ToastInput) => {
      if (!active) return;
      const variant = input.variant ?? "info";
      const long = input.message.length > 72 || /[\r\n]/.test(input.message);
      const message = long
        ? {
            danger: "操作失败",
            warn: "请注意",
            ok: "操作已完成",
            info: "提示",
          }[variant]
        : input.message;
      const details = long
        ? [input.message, input.details].filter(Boolean).join("\n")
        : input.details;
      const summary =
        input.summary ??
        (long ? input.message.split(/\r?\n/)[0]?.slice(0, 72) : undefined);
      const key = input.dedupeKey ?? null;
      const items = store.getState().items;
      const previous = items.find((i) =>
        key !== null
          ? i.dedupeKey === key
          : !i.dedupeKey &&
            (variant === "warn" || variant === "danger") &&
            i.variant === variant &&
            i.message === message &&
            i.details === details &&
            i.summary === summary &&
            i.action?.run === input.action?.run,
      );
      const repeated =
        previous &&
        previous.variant === variant &&
        previous.message === message &&
        previous.details === details &&
        previous.summary === summary;
      const id = nextId++;
      const item: ToastItem = {
        ...input,
        message,
        details,
        summary,
        variant,
        id,
        renderId: repeated ? previous.renderId : id,
        dedupeKey: key,
        count: repeated ? previous.count + 1 : 1,
        durationMs:
          input.durationMs ??
          { danger: 8000, warn: 5000, info: 3000, ok: 3000 }[variant],
      };
      const next = items.filter((i) => i !== previous);
      if (repeated) next.splice(items.indexOf(previous), 0, item);
      else next.push(item);
      if (next.length > 3) {
        const oldest = next.findIndex((i) => i.durationMs !== 0 && i !== item);
        next.splice(oldest < 0 ? 0 : oldest, 1);
      }
      store.setState({ items: next });
      logger.debug("toast", { variant, count: item.count });
    },

    dismiss: (id: number) => {
      if (!active) return;
      store.setState((state) => ({
        items: state.items.filter((item) => item.id !== id),
      }));
    },
    dispose() {
      active = false;
      store.setState({ items: [] });
      view.dispose();
    },
  };
}
