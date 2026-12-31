/** 输入框上那只狐狸的几个姿势；别的插件做头像时用的是同一批图。 */
import completed from "./completed-fox.webp";
import goggles from "./goggles.webp";
import resting from "./resting-fox.webp";
import sleeping from "./sleeping-fox.webp";
import thinking from "./thinking-fox.webp";

export const petFoxImages = {
  completed,
  resting,
  sleeping,
  thinking,
  /** 叠在 resting 上的护目镜。 */
  goggles,
} as const;
