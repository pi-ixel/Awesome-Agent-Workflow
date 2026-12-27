/** 事项页输入框上沿的 Supervisor 伏案形象：与项目小宠共享锚点。 */
import { memo, useEffect, useRef } from "react";
import { supervisorDockImages, type SupervisorDockPose } from "./assets.ts";
import "./SupervisorComposerFox.css";

let preloadedDockSprites = false;

/** 首次挂载事项页伏案形象时预热并预解码 4 张姿态图，避免切态时闪烁空白帧。 */
function preloadDockSprites() {
  if (preloadedDockSprites || typeof Image === "undefined") return;
  preloadedDockSprites = true;
  for (const src of Object.values(supervisorDockImages)) {
    const img = new Image();
    img.src = src;
    void img.decode?.().catch(() => {});
  }
}

export const SupervisorComposerFox = memo(function SupervisorComposerFox({
  pose,
}: {
  readonly pose: SupervisorDockPose;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const previousPose = useRef<SupervisorDockPose | null>(null);

  useEffect(() => {
    preloadDockSprites();
  }, []);

  useEffect(() => {
    const isPoseChange =
      previousPose.current !== null && previousPose.current !== pose;
    previousPose.current = pose;
    if (!isPoseChange) return;
    const node = imageRef.current;
    if (
      !node ||
      typeof node.animate !== "function" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const animation = node.animate(
      [
        { opacity: 0.76, transform: "translateY(2px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 180, easing: "ease-out" },
    );
    return () => animation.cancel();
  }, [pose]);

  return (
    <span
      aria-hidden="true"
      className="supervisor-dock-fox"
      data-supervisor-dock-fox={pose}
    >
      <img
        ref={imageRef}
        src={supervisorDockImages[pose]}
        width={168}
        height={216}
        decoding="async"
        alt=""
        draggable={false}
        className="supervisor-dock-fox-image"
      />
    </span>
  );
});
