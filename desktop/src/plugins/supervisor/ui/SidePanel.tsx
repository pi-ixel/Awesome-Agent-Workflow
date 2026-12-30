/** 右侧可调宽的面板：拖左边的线调，双击恢复默认；宽度记着。 */
import { useRef, type ReactNode } from "react";
import { useStore } from "zustand";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { useSupervisor } from "./supervisorHooks.ts";

const bounds = {
  panelWidth: { default: 360, min: 320, max: 720 },
  previewWidth: { default: 288, min: 240, max: 560 },
} as const;

export function SidePanel({
  widthKey,
  label,
  className = "",
  children,
}: {
  /** 宽度各记各的。 */
  readonly widthKey: keyof typeof bounds;
  readonly label?: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { view } = useSupervisor();
  const saved = useStore(view, (state) => state[widthKey]);
  const paneRef = useRef<HTMLElement>(null);
  const { default: normal, min, max } = bounds[widthKey];
  const width = saved ?? normal;
  return (
    <>
      <ColumnResizer
        label="调整面板宽度"
        hint="拖动调整宽度，双击恢复默认"
        placement="seam"
        defaultWidthPx={normal}
        minPx={min}
        maxPx={max}
        growDirection="start"
        paneRef={paneRef}
        readWidth={() =>
          paneRef.current?.getBoundingClientRect().width ?? width
        }
        onPreviewWidth={(next) => {
          if (paneRef.current) paneRef.current.style.width = `${next}px`;
        }}
        onCommitWidth={(next) =>
          view.setState({ [widthKey]: Math.round(next) })
        }
        onReset={() => view.setState({ [widthKey]: undefined })}
      />
      <aside
        ref={paneRef}
        aria-label={label}
        style={{ width }}
        className={`flex h-full min-h-0 shrink-0 overflow-hidden ${className}`}
      >
        {children}
      </aside>
    </>
  );
}
