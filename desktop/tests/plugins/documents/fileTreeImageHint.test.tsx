import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FilePreview } from "../../../src/plugins/host/types.ts";
import { FileTreeImageHint } from "../../../src/plugins/documents/ui/file-tree/FileTreeImageHint.tsx";

function setup(preview: (path: string) => Promise<FilePreview>) {
  const documents = { preview };
  function Tree() {
    const treeRef = useRef<HTMLDivElement>(null);
    return (
      <div ref={treeRef}>
        <span data-hint="icons/a.svg" data-file-thumbnail="/repo/icons/a.svg">
          SVG
        </span>
        <span data-hint="images/b.gif" data-file-thumbnail="/repo/images/b.gif">
          GIF
        </span>
        <FileTreeImageHint treeRef={treeRef} documents={documents} />
      </div>
    );
  }
  render(<Tree />);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("只在停留 160 ms 后读取，并在图片就绪前显示路径", async () => {
  let resolve!: (value: FilePreview) => void;
  const preview = vi.fn(
    () =>
      new Promise<FilePreview>((done) => {
        resolve = done;
      }),
  );
  setup(preview);
  const row = screen.getByText("SVG");
  fireEvent.pointerOver(row, { pointerType: "mouse" });
  act(() => {
    vi.advanceTimersByTime(159);
  });
  expect(preview).not.toHaveBeenCalled();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(preview).toHaveBeenCalledWith("/repo/icons/a.svg");
  expect(screen.getByRole("tooltip")).toHaveTextContent("icons/a.svg");
  await act(async () => {
    resolve({
      kind: "text",
      content: "<svg/>",
      mime: "image/svg+xml",
      bytes: 6,
    });
    await Promise.resolve();
  });
  expect(screen.getByRole("tooltip").querySelector("img")?.src).toContain(
    "data:image/svg+xml",
  );
  fireEvent.pointerOut(row);
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});

it("快速移走不读取，迟到的 SVG 不会覆盖当前 GIF", async () => {
  let resolve!: (value: FilePreview) => void;
  const preview = vi.fn((path: string) =>
    path.endsWith(".gif")
      ? Promise.resolve<FilePreview>({
          kind: "image",
          content: "R0lG",
          mime: "image/gif",
          bytes: 3,
        })
      : new Promise<FilePreview>((done) => {
          resolve = done;
        }),
  );
  setup(preview);
  const svg = screen.getByText("SVG");
  const gif = screen.getByText("GIF");
  fireEvent.pointerOver(svg);
  fireEvent.pointerOut(svg);
  act(() => {
    vi.advanceTimersByTime(160);
  });
  expect(preview).not.toHaveBeenCalled();

  fireEvent.pointerOver(svg);
  act(() => {
    vi.advanceTimersByTime(160);
  });
  fireEvent.pointerOut(svg, { relatedTarget: gif });
  fireEvent.pointerOver(gif, { relatedTarget: svg });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(160);
  });
  await act(async () => {
    resolve({
      kind: "text",
      content: "<svg/>",
      mime: "image/svg+xml",
      bytes: 6,
    });
    await Promise.resolve();
  });
  const hint = screen.getByRole("tooltip");
  expect(hint).toHaveTextContent("images/b.gif");
  expect(hint.querySelector("img")?.src).toBe("data:image/gif;base64,R0lG");
  fireEvent.error(hint.querySelector("img")!);
  expect(hint.querySelector("img")).toBeNull();
  expect(hint).toHaveTextContent("images/b.gif");
});
