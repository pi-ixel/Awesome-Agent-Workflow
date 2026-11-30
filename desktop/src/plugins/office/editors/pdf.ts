import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFPageProxy,
} from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { OfficeEditor, OfficeEditorOptions } from "./editor.ts";
import { fileBytes } from "./bytes.ts";
GlobalWorkerOptions.workerSrc = worker;

interface Mark {
  page: number;
  kind: "highlight" | "ink";
  points: number[][];
}
export async function openEditor(
  options: OfficeEditorOptions,
): Promise<OfficeEditor> {
  const bytes = fileBytes(options.snapshot, "pdfBytes");
  const task = getDocument({
    data: bytes,
    useSystemFonts: true,
    cMapUrl: "/office-pdf/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/office-pdf/standard_fonts/",
    wasmUrl: "/office-pdf/wasm/",
    iccUrl: "/office-pdf/iccs/",
  });
  const abort = () => {
    void task.destroy();
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  const doc = await task.promise;
  const { container } = options;
  const toolbar = document.createElement("div");
  toolbar.className = "office-pdf-toolbar";
  const scroll = document.createElement("div");
  scroll.className = "office-pdf-scroll";
  container.append(toolbar, scroll);
  const marks: Mark[] = structuredClone(
    (options.snapshot.marks ?? []) as Mark[],
  );
  const undoStack: Mark[] = [];
  let mode: Mark["kind"] = "highlight";
  const redraw = new Map<number, () => void>();
  const controls = createRoot(toolbar);
  const showTools = () =>
    controls.render(
      createElement(SegmentedControl<Mark["kind"]>, {
        groupLabel: "PDF 标注工具",
        value: mode,
        options: [
          { value: "highlight", label: "高亮" },
          { value: "ink", label: "画笔" },
        ],
        onChange(next) {
          mode = next;
          showTools();
        },
      }),
    );
  if (!options.isReadOnly) showTools();
  const add = (mark: Mark) => {
    marks.push(mark);
    undoStack.push(mark);
    redraw.get(mark.page)?.();
    options.onChange();
  };
  const svgNS = "http://www.w3.org/2000/svg";
  const renderPage = async (
    page: PDFPageProxy,
    host: HTMLElement,
    signal: AbortSignal,
  ) => {
    if (signal.aborted) return;
    const viewport = page.getViewport({ scale: 1.5 });
    host.style.aspectRatio = viewport.width + " / " + viewport.height;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const overlay = document.createElementNS(svgNS, "svg");
    overlay.setAttribute(
      "viewBox",
      "0 0 " + viewport.width + " " + viewport.height,
    );
    overlay.style.pointerEvents = options.isReadOnly ? "none" : "auto";
    host.replaceChildren(canvas, overlay);
    function draw(mark: Mark) {
      const pts = mark.points.map(
        ([x, y]) => viewport.convertToViewportPoint(x!, y!) as number[],
      );
      const node = document.createElementNS(
        svgNS,
        mark.kind === "ink" ? "polyline" : "polygon",
      );
      node.setAttribute("points", pts.map((pair) => pair.join(",")).join(" "));
      node.setAttribute("fill", mark.kind === "ink" ? "none" : "#ffdf0080");
      if (mark.kind === "ink") {
        node.setAttribute("stroke", "#283c88");
        node.setAttribute("stroke-width", "3");
      }
      overlay.append(node);
    }
    const refresh = () => {
      overlay.replaceChildren();
      marks.filter((m) => m.page === page.pageNumber).forEach(draw);
    };
    redraw.set(page.pageNumber, refresh);
    refresh();
    let path: number[][] = [];
    const point = (event: PointerEvent) => {
      const box = overlay.getBoundingClientRect();
      return viewport.convertToPdfPoint(
        ((event.clientX - box.left) * viewport.width) / box.width,
        ((event.clientY - box.top) * viewport.height) / box.height,
      ) as number[];
    };
    const shape = (): Mark => {
      const first = path[0]!,
        last = path.at(-1)!;
      return {
        page: page.pageNumber,
        kind: mode,
        points:
          mode === "ink"
            ? path
            : [first, [last[0]!, first[1]!], last, [first[0]!, last[1]!]],
      };
    };
    overlay.onpointerdown = (event) => {
      if (options.isReadOnly || !event.isPrimary) return;
      path = [point(event)];
      overlay.setPointerCapture(event.pointerId);
    };
    overlay.onpointermove = (event) => {
      if (path.length) {
        path.push(point(event));
        refresh();
        draw(shape());
      }
    };
    overlay.onpointerup = (event) => {
      if (path.length) {
        path.push(point(event));
        add(shape());
        path = [];
      }
    };
    overlay.onpointercancel = () => {
      path = [];
      refresh();
    };
    const rendering = page.render({ canvas, viewport });
    signal.addEventListener(
      "abort",
      () => {
        rendering.cancel();
        redraw.delete(page.pageNumber);
        host.replaceChildren();
        canvas.width = canvas.height = 0;
        page.cleanup();
      },
      { once: true },
    );
    await rendering.promise;
  };
  const visible = new Map<Element, AbortController>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting && !visible.has(target)) {
          const controller = new AbortController();
          visible.set(target, controller);
          const host = target as HTMLElement;
          void doc
            .getPage(Number(host.dataset.page))
            .then((p) => renderPage(p, host, controller.signal))
            .catch((error: unknown) => {
              if (!controller.signal.aborted && host.isConnected)
                host.textContent = String(error);
            });
        } else if (!isIntersecting) {
          visible.get(target)?.abort();
          visible.delete(target);
        }
      }
    },
    { root: scroll, rootMargin: "500px" },
  );
  for (let page = 1; page <= doc.numPages; page++) {
    const host = document.createElement("div");
    host.dataset.page = String(page);
    host.className = "office-pdf-page";
    scroll.append(host);
    observer.observe(host);
  }
  return {
    snapshot: () => ({ ...options.snapshot, marks: structuredClone(marks) }),
    flush: async () => {},
    quote: () => "",
    setDarkMode: () => {},
    undo() {
      const mark = undoStack.pop();
      if (!mark) return Promise.resolve(false);
      marks.pop();
      redraw.get(mark.page)?.();
      options.onChange();
      return Promise.resolve(true);
    },
    target: () => ({
      description:
        "PDF 高亮。value 填入 [页码,距左,距顶,宽,高]，页码从 1 开始，单位 pt。",
      async apply(text) {
        const rect: unknown = JSON.parse(text);
        if (
          !Array.isArray(rect) ||
          rect.length !== 5 ||
          !rect.every(Number.isFinite)
        )
          throw new Error("无效的 PDF 标注位置");
        const [n, x, y, w, h] = rect as [
          number,
          number,
          number,
          number,
          number,
        ];
        if (
          !Number.isInteger(n) ||
          n < 1 ||
          n > doc.numPages ||
          x < 0 ||
          y < 0 ||
          w <= 0 ||
          h <= 0
        )
          throw new Error("无效的 PDF 标注范围");
        const viewport = (await doc.getPage(n)).getViewport({ scale: 1 });
        if (x + w > viewport.width || y + h > viewport.height)
          throw new Error("标注超出页面");
        add({
          page: n,
          kind: "highlight",
          points: [
            [x, y],
            [x + w, y],
            [x + w, y + h],
            [x, y + h],
          ].map(([px, py]) => viewport.convertToPdfPoint(px!, py!) as number[]),
        });
      },
    }),
    dispose() {
      controls.unmount();
      observer.disconnect();
      visible.forEach((controller) => controller.abort());
      visible.clear();
      options.signal?.removeEventListener("abort", abort);
      abort();
      container.replaceChildren();
    },
  };
}
