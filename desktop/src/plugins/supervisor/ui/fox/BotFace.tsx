/** Supervisor 和各个 Bot 的头像：侧栏、标题、汇报箱和设置共用；有事在等用户时外圈变色。 */
import { memo } from "react";
import type { BotLook } from "../../bots/model.ts";
import { petFoxImages } from "../../../project/service.ts";
import { faceImages, isPortrait, recolor, tintClasses } from "./faces.ts";

const frames = {
  tiny: "size-5",
  small: "size-6",
  avatar: "size-8",
  shelf: "size-9",
  picker: "size-12",
  card: "size-16",
  settings: "size-20",
  hero: "size-28",
} as const;
export type BotFaceSize = keyof typeof frames;

export const BotFace = memo(function BotFace({
  look: { face, tint, picture },
  size,
  isLit = false,
}: {
  readonly look: BotLook;
  readonly size: BotFaceSize;
  readonly isLit?: boolean;
}) {
  const isCropped =
    isPortrait(face) &&
    size !== "card" &&
    size !== "settings" &&
    size !== "hero";
  const ring = isLit ? "ring-2 ring-warn" : "ring-1 ring-line-strong";
  return (
    <span
      data-bot-face={picture ? "picture" : face}
      className={`relative flex shrink-0 items-end justify-center overflow-hidden rounded-pill bg-linear-to-b to-surface ${tintClasses[tint].back} ${frames[size]}`}
    >
      {picture ? (
        <img
          src={picture}
          alt=""
          draggable={false}
          className="size-full object-cover select-none"
        />
      ) : (
        <span
          style={recolor(tint)}
          className={`relative aspect-square select-none ${isCropped ? "h-full scale-105" : "h-[94%]"}`}
        >
          <img
            src={faceImages[face]}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            className={
              isCropped
                ? "size-full object-cover object-top"
                : "size-full object-contain"
            }
          />
          {face === "goggles" && (
            <img
              src={petFoxImages.goggles}
              alt=""
              draggable={false}
              className="absolute top-[26%] left-[19%] w-[59%]"
            />
          )}
        </span>
      )}
      {/* 描边画在图的上面，不被图盖住。 */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 rounded-pill ring-inset ${ring}`}
      />
    </span>
  );
});
