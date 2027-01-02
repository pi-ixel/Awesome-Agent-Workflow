import { useLayoutEffect, useRef, useState } from "react";
export function useNarrowPanel(limit: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, resize] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      if (element.clientWidth) resize(element.clientWidth < limit);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [limit]);
  return { ref, narrow };
}
