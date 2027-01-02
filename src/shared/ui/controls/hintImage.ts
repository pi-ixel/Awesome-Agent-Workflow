import { useCallback } from "react";

interface HintImagePreview {
  kind: "image" | "text";
  mime: string;
  content: string;
  bytes: number;
}

export type ReadHintImage = (path: string) => Promise<HintImagePreview>;
type LoadHintImage = () => Promise<string | undefined>;
export const hintImages = new WeakMap<HTMLElement, LoadHintImage>();

export function useHintImage(path: string | undefined, read?: ReadHintImage) {
  return useCallback(
    (element: HTMLElement | null) => {
      if (
        !element ||
        !path ||
        !read ||
        !/\.(?:svg|png|apng|jpe?g|gif|webp|bmp|ico|avif)$/i.test(path)
      )
        return;
      const load = async () => thumbnailSource(path, await read(path));
      hintImages.set(element, load);
      return () => {
        hintImages.delete(element);
      };
    },
    [path, read],
  );
}

const imageMime =
  /^image\/(?:png|apng|jpeg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon|avif)$/i;

function thumbnailSource(
  path: string,
  result: HintImagePreview,
): string | undefined {
  if (
    result.kind === "image" &&
    imageMime.test(result.mime) &&
    result.bytes <= 4 * 1024 * 1024
  )
    return `data:${result.mime};base64,${result.content}`;
  // SVG 以图像模式加载，保留现有预览的内容隔离。
  if (
    result.kind === "text" &&
    /\.svg$/i.test(path) &&
    result.bytes <= 256 * 1024
  )
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.content)}`;
}
