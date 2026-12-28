/** Supervisor 职业肖像徽章：侧栏头像、首页主视觉与设置页身份卡共用。 */
import { memo } from "react";
import {
  supervisorPortraitImages,
  type SupervisorPortraitPose,
} from "./assets.ts";

export type SupervisorPortraitSize = "avatar" | "inbox" | "settings" | "hero";

const frameClass: Record<SupervisorPortraitSize, string> = {
  avatar: "size-8",
  inbox: "size-10",
  settings: "size-20",
  hero: "size-28",
};

const imageClass: Record<SupervisorPortraitSize, string> = {
  avatar: "size-full scale-105 object-cover object-top",
  inbox: "size-full scale-105 object-cover object-top",
  settings: "size-full object-contain pt-1",
  hero: "size-full object-contain pt-1",
};

export const SupervisorPortrait = memo(function SupervisorPortrait({
  pose,
  size,
}: {
  readonly pose: SupervisorPortraitPose;
  readonly size: SupervisorPortraitSize;
}) {
  // 递上简报就是在等用户，外圈用柔和暖描边提醒。
  const ring = pose === "consult" ? "ring-warn-line/80" : "ring-line-strong";
  return (
    <span
      data-supervisor-portrait={pose}
      className={`relative flex shrink-0 items-end justify-center overflow-hidden rounded-pill bg-linear-to-b from-skill-reference-lilac/12 to-surface ring-1 ring-inset ${ring} ${frameClass[size]}`}
    >
      <img
        src={supervisorPortraitImages[pose]}
        width={256}
        height={256}
        decoding="async"
        alt=""
        draggable={false}
        className={`select-none ${imageClass[size]}`}
      />
    </span>
  );
});
