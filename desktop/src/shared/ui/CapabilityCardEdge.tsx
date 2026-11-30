import { useEffect, useRef } from "react";
import "./CapabilityCardEdge.css";

const speed = 80;

// 按边框中心线的实际弧长分配时间。圆角取四段弦，半径 10px 时最大偏差小于 0.2px。
function borderMotion(width: number, height: number, radius: number) {
  const points: { x: number; y: number; distance: number }[] = [];
  let distance = 0;
  function point(x: number, y: number, advance: number) {
    distance += advance;
    points.push({ x, y, distance });
  }
  const r = Math.max(0, Math.min(radius - 1, width / 2 - 1, height / 2 - 1));
  const horizontal = width - 2 - 2 * r,
    vertical = height - 2 - 2 * r;
  point(1 + r, 1, 0);
  for (const [cx, cy, angle, straight] of [
    [width - 1 - r, 1 + r, -Math.PI / 2, horizontal],
    [width - 1 - r, height - 1 - r, 0, vertical],
    [1 + r, height - 1 - r, Math.PI / 2, horizontal],
    [1 + r, 1 + r, Math.PI, vertical],
  ] as const) {
    for (let i = 0; i <= 4; i++) {
      const a = angle + (i * Math.PI) / 8;
      point(
        cx + r * Math.cos(a),
        cy + r * Math.sin(a),
        i === 0 ? straight : (r * Math.PI) / 8,
      );
    }
  }
  return {
    frames: points.map((p) => ({
      transform: `translate(${p.x}px,${p.y}px)`,
      offset: p.distance / distance,
    })),
    duration: (distance / speed) * 1000,
  };
}

// 同向的内外圆角矩形使用奇偶填充，只露出 2px 的边框。
function roundedRect(
  width: number,
  height: number,
  radius: number,
  inset: number,
) {
  const r = Math.max(0, radius - inset);
  const right = width - inset;
  const bottom = height - inset;
  const start = inset + r;
  return [
    `M ${start} ${inset} H ${right - r} a ${r} ${r} 0 0 1 ${r} ${r}`,
    `V ${bottom - r} a ${r} ${r} 0 0 1 ${-r} ${r}`,
    `H ${start} a ${r} ${r} 0 0 1 ${-r} ${-r}`,
    `V ${start} a ${r} ${r} 0 0 1 ${r} ${-r} Z`,
  ].join(" ");
}

function createEdgeMotion() {
  const tracked = new Map<HTMLElement, Animation | undefined>();
  const visible = new Set<HTMLElement>();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  function stop(edge: HTMLElement) {
    tracked.get(edge)?.cancel();
    tracked.set(edge, undefined);
    edge.firstElementChild?.remove();
    edge.style.removeProperty("clip-path");
  }
  const sizes = new ResizeObserver((entries) => {
    for (const {
      target,
      contentRect: { width, height },
    } of entries) {
      const edge = target as HTMLElement;
      if (!visible.has(edge) || document.hidden || reduced.matches) continue;
      if (width <= 4 || height <= 4) {
        stop(edge);
        continue;
      }
      const r = Math.min(
        parseFloat(getComputedStyle(edge).borderTopLeftRadius),
        width / 2,
        height / 2,
      );
      edge.style.clipPath = `path(evenodd, "${roundedRect(width, height, r, 0)} ${roundedRect(width, height, r, 2)}")`;
      const { frames, duration } = borderMotion(width, height, r);
      tracked.get(edge)?.cancel();
      const light =
        edge.firstElementChild ??
        edge.appendChild(document.createElement("span"));
      const animation = light.animate(frames, {
        duration,
        iterations: Infinity,
        easing: `steps(${Math.max(1, Math.floor((duration * 30) / 1000))},end)`,
      });
      animation.currentTime = duration * 0.13;
      tracked.set(edge, animation);
    }
  });
  function sync(edge: HTMLElement) {
    if (visible.has(edge) && !document.hidden && !reduced.matches)
      sizes.observe(edge);
    else {
      sizes.unobserve(edge);
      stop(edge);
    }
  }
  const intersections = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const edge = target as HTMLElement;
      if (!tracked.has(edge)) continue;
      if (isIntersecting) visible.add(edge);
      else visible.delete(edge);
      sync(edge);
    }
  });
  const syncVisible = () => visible.forEach(sync);
  document.addEventListener("visibilitychange", syncVisible);
  reduced.addEventListener("change", syncVisible);
  return (edge: HTMLElement) => {
    tracked.set(edge, undefined);
    intersections.observe(edge);
    return () => {
      intersections.unobserve(edge);
      sizes.unobserve(edge);
      stop(edge);
      tracked.delete(edge);
      visible.delete(edge);
      if (!tracked.size) {
        sizes.disconnect();
        intersections.disconnect();
        reduced.removeEventListener("change", syncVisible);
        document.removeEventListener("visibilitychange", syncVisible);
        watchEdge = undefined;
      }
    };
  };
}

let watchEdge: ReturnType<typeof createEdgeMotion> | undefined;
export function CapabilityCardEdge() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return;
    watchEdge ??= createEdgeMotion();
    return watchEdge(ref.current);
  }, []);
  return <span className="capability-card-edge" aria-hidden="true" ref={ref} />;
}
