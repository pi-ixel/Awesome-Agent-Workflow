import { useLayoutEffect, useRef } from "react";
import type { DefinitionTarget } from "../ui/javaDefinition.ts";
export function SearchContext({
  target,
  firstLine = 1,
}: {
  target: Pick<DefinitionTarget, "text" | "range">;
  firstLine?: number;
}) {
  const { start, end } = target.range;
  const from = Math.max(0, start.line - 10);
  const lines = target.text.split("\n").slice(from, start.line + 11);
  const mark = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    mark.current?.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [target]);
  return (
    <div
      aria-label="代码预览"
      className="min-h-0 flex-1 overflow-auto py-2 font-mono text-ui-sm leading-6"
    >
      {lines.map((raw, i) => {
        const line = from + i,
          text = raw.replace(/\r$/, ""),
          active = line === start.line;
        return (
          <div
            key={line}
            className={
              "flex w-max min-w-full whitespace-pre " +
              (active ? "bg-info-bg" : "")
            }
          >
            <span className="w-12 shrink-0 pr-3 text-right text-ink-faint select-none">
              {line + firstLine}
            </span>
            <code className="pr-4">
              {active &&
              end.line === start.line &&
              end.character > start.character ? (
                <>
                  {text.slice(0, start.character)}
                  <mark
                    ref={mark}
                    className="rounded-control bg-warn-bg text-warn-ink ring-1 ring-warn-line"
                  >
                    {text.slice(start.character, end.character)}
                  </mark>
                  {text.slice(end.character)}
                </>
              ) : (
                text
              )}
            </code>
          </div>
        );
      })}
    </div>
  );
}
