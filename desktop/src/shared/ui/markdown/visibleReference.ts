let observer: IntersectionObserver | undefined;
const callbacks = new Map<Element, () => void>();

/** 同一 WebView 共用观察器，只在引用首次进入视口时启动检查。 */
export function observeReference(
  node: Element,
  onVisible: () => void,
): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onVisible();
    return () => {};
  }
  const stop = () => {
    observer?.unobserve(node);
    callbacks.delete(node);
    if (callbacks.size === 0) {
      observer?.disconnect();
      observer = undefined;
    }
  };
  observer ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries)
      if (isIntersecting) callbacks.get(target)?.();
  });
  callbacks.set(node, () => {
    stop();
    onVisible();
  });
  observer.observe(node);
  return () => {
    if (callbacks.has(node)) stop();
  };
}
