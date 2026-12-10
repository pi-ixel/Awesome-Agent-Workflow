const margin = 8;
const gap = 6;

export const textHintClassName =
  "pointer-events-none fixed z-[110] w-max max-w-[min(20rem,calc(100vw_-_1rem))] whitespace-pre-wrap wrap-anywhere px-3 py-1.5 text-xs leading-snug";

export function positionTextHint(
  card: HTMLElement,
  x: number,
  top: number,
  bottom: number,
) {
  const { width, height } = card.getBoundingClientRect();
  const above = top - height - gap;
  card.style.left = `${Math.max(margin, Math.min(x - width / 2, window.innerWidth - width - margin))}px`;
  card.style.top = `${Math.max(margin, Math.min(above >= margin ? above : bottom + gap, window.innerHeight - height - margin))}px`;
}
