import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { HintSurface } from "../../../../shared/ui/controls/HintSurface.tsx";
import {
  positionTextHint,
  textHintClassName,
} from "../../../../shared/ui/controls/textHint.ts";
import type { FilePreview } from "../../../host/types.ts";
import type { DocumentsService } from "../../service.ts";

const hoverDelay = 160;
const imageMime =
  /^image\/(?:png|apng|jpeg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon|avif)$/i;

function thumbnailSource(
  path: string,
  result: FilePreview,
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

export function FileTreeImageHint({
  treeRef,
  documents,
}: {
  readonly treeRef: RefObject<HTMLDivElement | null>;
  readonly documents: Pick<DocumentsService, "preview">;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState<{
    anchor: HTMLElement;
    label: string;
    src?: string;
  } | null>(null);

  useLayoutEffect(() => {
    if (!hint || !surface.current) return;
    const { left, width, top, bottom } = hint.anchor.getBoundingClientRect();
    positionTextHint(surface.current, left + width / 2, top, bottom);
  }, [hint]);

  useEffect(() => {
    const tree = treeRef.current;
    if (!tree) return;
    let anchor: HTMLElement | null = null;
    let timer: number | undefined;
    let generation = 0;
    const dismiss = () => {
      generation++;
      window.clearTimeout(timer);
      anchor = null;
      setHint(null);
    };
    const rowOf = (target: EventTarget | null) =>
      target instanceof Element
        ? target.closest<HTMLElement>("[data-file-thumbnail]")
        : null;
    const enter = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.buttons) return;
      const row = rowOf(event.target);
      if (!row || row === anchor || row === rowOf(event.relatedTarget)) return;
      dismiss();
      anchor = row;
      const request = generation;
      const show = async () => {
        const path = row.dataset.fileThumbnail;
        const label = row.dataset.hint;
        if (!row.isConnected || !path || !label) return;
        setHint({ anchor: row, label });
        try {
          const src = thumbnailSource(path, await documents.preview(path));
          if (
            src &&
            generation === request &&
            row.isConnected &&
            row.dataset.fileThumbnail === path
          )
            setHint({ anchor: row, label, src });
        } catch {
          // 读图失败时继续显示路径。
        }
      };
      timer = window.setTimeout(() => void show(), hoverDelay);
    };
    const leave = (event: PointerEvent) => {
      if (
        anchor &&
        rowOf(event.target) === anchor &&
        rowOf(event.relatedTarget) !== anchor
      )
        dismiss();
    };
    const observer = new MutationObserver(() => {
      if (anchor && !tree.contains(anchor)) dismiss();
    });
    observer.observe(tree, { childList: true, subtree: true });
    tree.addEventListener("pointerover", enter);
    tree.addEventListener("pointerout", leave);
    tree.addEventListener("pointerdown", dismiss);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      dismiss();
      observer.disconnect();
      tree.removeEventListener("pointerover", enter);
      tree.removeEventListener("pointerout", leave);
      tree.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [documents, treeRef]);

  if (!hint) return null;
  return createPortal(
    <HintSurface open ref={surface} className={textHintClassName}>
      {hint.src && (
        <img
          src={hint.src}
          alt=""
          className="mx-auto mb-1.5 block h-28 max-w-full object-contain"
          onError={() =>
            setHint((current) =>
              current === hint ? { ...hint, src: undefined } : current,
            )
          }
        />
      )}
      {hint.label}
    </HintSurface>,
    document.body,
  );
}
