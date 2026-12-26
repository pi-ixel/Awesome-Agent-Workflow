/** Keep wrapped rows at their current line breaks while the panel edge moves. */
export function holdCodeWidth(panel: HTMLElement | null) {
  if (!panel) return;
  const rows = Array.from(panel.querySelectorAll<HTMLElement>("[data-wrap-source]"))
    .map(node => ({ node, width: node.offsetWidth, previous: node.style.width }))
    .filter(row => row.width > 0);
  for (const { node, width } of rows) node.style.width = width + "px";
  return () => {
    for (const { node, previous } of rows) node.style.width = previous;
  };
}
