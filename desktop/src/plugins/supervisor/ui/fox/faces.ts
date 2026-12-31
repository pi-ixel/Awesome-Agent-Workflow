/** Bot 的形象：一张图加一个主色，换色就是另一个。图都是应用里现有的狐狸。 */
import type { CSSProperties } from "react";
import { petFoxImages } from "../../../project/service.ts";
import type { BotLook, FaceId, Tint } from "../../bots/model.ts";
import { supervisorPortraitImages } from "./assets.ts";

export const faceImages: Readonly<Record<FaceId, string>> = {
  suit: supervisorPortraitImages.ready,
  smile: supervisorPortraitImages.settled,
  consult: supervisorPortraitImages.consult,
  wave: petFoxImages.completed,
  goggles: petFoxImages.resting,
  think: petFoxImages.thinking,
  calm: petFoxImages.resting,
  nap: petFoxImages.sleeping,
};
export const faceNames: Readonly<Record<FaceId, string>> = {
  suit: "正装",
  smile: "微笑",
  consult: "记录",
  wave: "招手",
  goggles: "护目镜",
  think: "思考",
  calm: "安静",
  nap: "打盹",
};
export const tintNames: Readonly<Record<Tint, string>> = {
  lilac: "紫色",
  rose: "玫红",
  blue: "蓝色",
  green: "绿色",
  yellow: "橙色",
  cyan: "青色",
};
/** 半身的几张，小尺寸时只取上半截。 */
export const isPortrait = (face: FaceId) =>
  face === "suit" || face === "smile" || face === "consult";

export const tintClasses: Readonly<
  Record<Tint, { readonly back: string; readonly dot: string }>
> = {
  lilac: {
    back: "from-skill-reference-lilac/20",
    dot: "bg-skill-reference-lilac/50",
  },
  rose: {
    back: "from-skill-reference-rose/55",
    dot: "bg-skill-reference-rose",
  },
  blue: { back: "from-info/35", dot: "bg-info/60" },
  green: { back: "from-ok/35", dot: "bg-ok/60" },
  yellow: { back: "from-subagent-yellow/45", dot: "bg-subagent-yellow/70" },
  cyan: { back: "from-subagent-cyan/40", dot: "bg-subagent-cyan/70" },
};

/** 狐狸身上的紫色转成这个主色。 */
const turns: Readonly<Record<Tint, number>> = {
  lilac: 0,
  rose: 45,
  blue: -55,
  green: -120,
  yellow: 125,
  cyan: -88,
};
export const recolor = (tint: Tint): CSSProperties | undefined =>
  turns[tint]
    ? { filter: `hue-rotate(${turns[tint]}deg) saturate(1.15)` }
    : undefined;

/** 挑形象时列出来的几个。 */
export const looks: readonly BotLook[] = [
  { face: "wave", tint: "rose" },
  { face: "goggles", tint: "blue" },
  { face: "think", tint: "green" },
  { face: "calm", tint: "yellow" },
  { face: "nap", tint: "cyan" },
  { face: "smile", tint: "lilac" },
  { face: "consult", tint: "blue" },
];
/** 给新的挑一个还没人用的。 */
export const freeLook = (used: readonly BotLook[]): BotLook =>
  looks.find(({ face }) => !used.some((look) => look.face === face)) ??
  looks[used.length % looks.length]!;
