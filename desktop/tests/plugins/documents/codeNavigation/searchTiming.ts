import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, vi } from "vitest";

// jsdom does not implement User Timing. Run the real measurement calls in Node.
beforeEach(() => {
  vi.stubGlobal("performance", performance);
});
afterEach(() => {
  for (const name of ["search.files.first", "search.symbols.first", "search.text.first"])
    performance.clearMeasures(name);
  vi.unstubAllGlobals();
});
