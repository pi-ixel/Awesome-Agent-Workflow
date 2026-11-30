import { useLayoutEffect, useRef, type CSSProperties } from "react";
import "./CapabilityCardEdge.css";

// 同心叠加的长短光段共享一个位移，转角处仍沿边框保持相同的光带长度。
const segmentLengths = Array.from(
  { length: 12 },
  (_, index) => (index + 1) * 9,
);
const speed = 80;

export function CapabilityCardEdge() {
  const trackRef = useRef<SVGRectElement>(null);
  useLayoutEffect(() => {
    const track = trackRef.current;
    const svg = track?.ownerSVGElement;
    if (!track || !svg || typeof track.getTotalLength !== "function") return;
    const measure = () => {
      const length = track.getTotalLength();
      if (!length) return;
      svg.style.setProperty("--edge-length", `${length}px`);
      svg.style.setProperty("--edge-duration", `${length / speed}s`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  return (
    <svg className="capability-card-edge" aria-hidden="true" focusable="false">
      <rect ref={trackRef} strokeOpacity=".14" />
      <g>
        {segmentLengths.map((length) => (
          <rect
            key={length}
            style={{ "--segment": `${length}px` } as CSSProperties}
          />
        ))}
      </g>
    </svg>
  );
}
