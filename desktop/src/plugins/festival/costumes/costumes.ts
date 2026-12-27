/** 每个节日的一身打扮。配色和静态头饰的位置在 festival.css 里按 id 写。 */
import type { ComposerCostume } from "../../project/types.ts";
import type { FestivalId } from "../types.ts";
import newYearHat from "./assets/new-year-hat.webp";
import santaHat from "./assets/santa-hat.webp";
import { garland } from "./Garland.tsx";
import "./festival.css";

export const costumes: Readonly<Record<FestivalId, ComposerCostume>> = {
  christmas: {
    id: "christmas",
    greeting: "圣诞快乐 🎄",
    hat: { src: santaHat, dx: 0, dy: 0, pivotX: 0.42, tilt: 0 },
    particle: "flake",
    Garland: garland([
      "primary",
      "secondary",
      "primary",
      "tertiary",
      "primary",
      "secondary",
    ]),
  },
  "new-year": {
    id: "new-year",
    greeting: "元旦快乐 🎆",
    hat: { src: newYearHat, dx: -3, dy: 1, pivotX: 0.5, tilt: 3 },
    particle: "confetti",
    Garland: garland([
      "primary",
      "secondary",
      "tertiary",
      "primary",
      "secondary",
      "primary",
    ]),
  },
};
