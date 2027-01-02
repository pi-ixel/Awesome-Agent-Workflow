/** Supervisor 和各个 Bot 的头像：侧栏、标题、汇报箱和设置共用；有事在等用户时外圈变色。 */
import { memo } from "react";
import type { AvatarLayers, BotLook } from "../../bots/model.ts";
import { petFoxImages } from "../../../project/service.ts";
import {
  avatarBgBackground,
  faceImages,
  isPortrait,
  isSameLayers,
  isSameLook,
  tintClasses,
  usesChinHead,
} from "./faces.ts";
import { sandwichLayers } from "./layerAssets.ts";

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

const layerClass = "pointer-events-none absolute inset-0 size-full select-none";

const SandwichStack = memo(
  function SandwichStack({ layers }: { readonly layers: AvatarLayers }) {
    const head =
      sandwichLayers.heads[layers.expr] ?? sandwichLayers.heads.smile;
    const outfitSrc =
      sandwichLayers.outfits[layers.outfit] ?? sandwichLayers.outfits.vest;
    const headSrc = usesChinHead(layers.outfit) ? head.chin : head.full;
    const hasOpenEyes =
      layers.expr === "smile" ||
      layers.expr === "focus" ||
      layers.expr === "wink" ||
      layers.expr === "think";
    const irisSrc =
      hasOpenEyes && layers.iris !== "purple"
        ? (sandwichLayers.irises[layers.iris]?.[
            layers.expr === "wink" ? "left" : "both"
          ] ?? "")
        : "";
    const backProp =
      layers.prop !== "none" && layers.prop !== "magnifier"
        ? (sandwichLayers.propsBack[layers.prop] ?? "")
        : "";
    const frontProp =
      layers.prop === "magnifier" ? sandwichLayers.propsFront.magnifier : "";
    const eyewearSrc =
      layers.eyewear !== "none"
        ? (sandwichLayers.eyewear[layers.eyewear] ?? "")
        : "";
    const earpieceSrc =
      layers.earpiece !== "none"
        ? (sandwichLayers.earpieces[layers.earpiece] ?? "")
        : "";
    const hatSrc =
      layers.hat !== "none" ? (sandwichLayers.hats[layers.hat] ?? "") : "";

    return (
      <>
        {layers.tail && (
          <img
            src={sandwichLayers.tail}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            className={layerClass}
          />
        )}
        <img
          src={outfitSrc}
          width={256}
          height={256}
          decoding="async"
          alt=""
          draggable={false}
          className={layerClass}
        />
        <img
          src={headSrc}
          width={256}
          height={256}
          decoding="async"
          alt=""
          draggable={false}
          className={layerClass}
        />
        {irisSrc && (
          <img
            src={irisSrc}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            style={
              layers.expr === "think"
                ? { clipPath: "inset(56.5% 0 0 0)" }
                : undefined
            }
            className={layerClass}
          />
        )}
        {backProp && (
          <img
            src={backProp}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            className={layerClass}
          />
        )}
        {layers.prop !== "magnifier" && (
          <img
            src={sandwichLayers.pawLeft}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            className={layerClass}
          />
        )}
        <img
          src={sandwichLayers.pawRight}
          width={256}
          height={256}
          decoding="async"
          alt=""
          draggable={false}
          className={layerClass}
        />
        {frontProp && (
          <img
            src={frontProp}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            className={layerClass}
          />
        )}
        {eyewearSrc && (
          <img
            src={eyewearSrc}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            className={layerClass}
          />
        )}
        {earpieceSrc && (
          <img
            src={earpieceSrc}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            className={layerClass}
          />
        )}
        {hatSrc && (
          <img
            src={hatSrc}
            width={256}
            height={256}
            decoding="async"
            alt=""
            draggable={false}
            className={layerClass}
          />
        )}
      </>
    );
  },
  (prev, next) => isSameLayers(prev.layers, next.layers),
);

export const BotFace = memo(
  function BotFace({
    look: { face, tint, layers, picture },
    size,
    isLit = false,
  }: {
    readonly look: BotLook;
    readonly size: BotFaceSize;
    readonly isLit?: boolean;
  }) {
    const isCropped =
      !layers &&
      isPortrait(face) &&
      size !== "card" &&
      size !== "settings" &&
      size !== "hero";
    const ring = isLit ? "ring-2 ring-warn" : "ring-1 ring-line-strong";
    const isLayered = !picture && Boolean(layers);
    const tintBack = (tintClasses[tint] ?? tintClasses.lilac).back;
    const faceSrc = faceImages[face] ?? faceImages.suit;
    return (
      <span
        data-bot-face={picture ? "picture" : layers ? "layered" : face}
        data-bot-outfit={isLayered ? layers?.outfit : undefined}
        style={
          isLayered && layers
            ? { background: avatarBgBackground(layers.bg) }
            : undefined
        }
        className={`relative flex shrink-0 items-end justify-center overflow-hidden rounded-pill ${
          isLayered ? "" : `bg-linear-to-b to-surface ${tintBack}`
        } ${frames[size]}`}
      >
        {picture ? (
          <img
            src={picture}
            alt=""
            draggable={false}
            className="size-full object-cover select-none"
          />
        ) : layers ? (
          <SandwichStack layers={layers} />
        ) : (
          <span
            className={`relative aspect-square select-none ${isCropped ? "h-full scale-105" : "h-[94%]"}`}
          >
            <img
              src={faceSrc}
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
  },
  (prev, next) =>
    prev.size === next.size &&
    Boolean(prev.isLit) === Boolean(next.isLit) &&
    isSameLook(prev.look, next.look),
);
