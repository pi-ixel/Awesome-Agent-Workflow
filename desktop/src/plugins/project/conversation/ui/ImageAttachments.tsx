import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { XIcon } from "../../../../shared/ui/icons.tsx";
import { useState } from "react";
import { ImagePreviewDialog } from "../../../../shared/ui/markdown/MarkdownImage.tsx";
import type { DraftImage } from "../../composer/types.ts";
import { ImageAttachmentThumbnail } from "./ImageAttachmentThumbnail.tsx";

export function ImageAttachments({
  images,
  onRemove,
  compact = false,
}: {
  readonly compact?: boolean;
  images: readonly DraftImage[];
  onRemove: (index: number) => void;
}) {
  const [preview, setPreview] = useState<number | null>(null);
  const items = images.map((image) => ({
    alt: image.name,
    filename: image.name,
    src:
      image.block.type === "image" &&
      typeof image.block.mimeType === "string" &&
      typeof image.block.data === "string"
        ? `data:${image.block.mimeType};base64,${image.block.data}`
        : "",
  }));
  return (
    <>
      {items.length > 0 && (
        <div
          className={
            compact
              ? "flex flex-wrap gap-2 px-3 pt-3"
              : `flex max-h-[260px] flex-wrap gap-2.5 overflow-y-auto px-[13px] pt-[13px] ${items.length === 1 ? "[--attachment-size:120px]" : "[--attachment-size:80px]"}`
          }
        >
          {items.map((item, index) => (
            <div key={index} className="group/image relative shrink-0">
              <ImageAttachmentThumbnail
                src={item.src}
                alt={item.alt}
                label={`预览 ${item.alt}`}
                onPreview={() => setPreview(index)}
              />
              <IconButton
                iconSize="compact"
                type="button"
                aria-label={`移除 ${item.alt}`}
                onClick={() => onRemove(index)}
                className="absolute -right-1 -top-1 flex items-center justify-center rounded-pill border border-line bg-surface text-ink opacity-0 group-hover/image:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
              >
                <XIcon />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      {preview !== null &&
        items[preview] &&
        (
          <ImagePreviewDialog
            items={items}
            initialIndex={preview}
            onClose={() => setPreview(null)}
          />
        )}
    </>
  );
}
