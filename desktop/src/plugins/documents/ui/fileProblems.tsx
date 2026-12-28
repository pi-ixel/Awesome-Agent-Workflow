import { useEffect, useRef, useState } from "react";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { CircleInfoIcon } from "../../../shared/ui/icons.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { problemSourceKey } from "../editor/workbenchBindings.ts";
import type { Shortcuts } from "../../workbench/service.ts";
import type { EditorIntelligence } from "../editor/intelligence.ts";
import {
  NavigationPopup,
  LocationButton,
} from "../codeNavigation/NavigationPopup.tsx";
import type { DiagnosticReport } from "./editorAssistance.ts";
import { providerReason } from "./assistancePopups.ts";
import type { DocumentEditor } from "../types.ts";
import { useProjectCheck } from "./projectCheck.tsx";

const pageSize = 40;
export function useFileProblems(
  provider: EditorIntelligence | undefined,
  shortcuts: Shortcuts | undefined,
  view: HTMLElement | null,
  editor?: DocumentEditor,
  path?: string,
  onOpen?: (path: string, line?: number) => void,
) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [data, report] = useState<DiagnosticReport>();
  const [panel, setPanel] = useState<{
    x: number;
    y: number;
    start: number;
    owner: EditorIntelligence;
  }>();
  const enabled =
    provider?.operations.includes("diagnostics") && provider.current();
  const active = enabled && data?.current() ? data : undefined;
  const total = active?.items.length ?? 0;
  const reason =
    active && !active.complete
      ? providerReason(active.reason) || "当前文件仅完成部分检查"
      : undefined;
  const close = () => setPanel(undefined);
  const project = useProjectCheck(provider, editor, path, onOpen, close, shortcuts, panel);
  const source = (index: number, fix = false) => {
    if (active?.open(index, fix)) close();
  };
  useEffect(() => {
    if (!enabled || !provider || !shortcuts || !view) return;
    const disable = shortcuts.enable("global.problems", "problems.source");
    const unbind = shortcuts.bind("global.problems", (event) => {
      if (
        !(event.target instanceof Node) ||
        !view.contains(event.target) ||
        !provider.current() ||
        event.isComposing
      )
        return false;
      const rect = view.getBoundingClientRect();
      setPanel({ x: rect.left, y: rect.top, start: 0, owner: provider });
      return true;
    });
    return () => {
      disable();
      unbind();
    };
  }, [enabled, provider, shortcuts, view]);
  const label = total ? "当前文件有 " + total + " 个问题" : "当前文件仅完成部分检查";
  const expanded = !!panel && panel.owner === provider;
  const hint = expanded ? undefined : [label, shortcuts?.label("global.problems")].filter(Boolean).join(" · ");
  function toggle(event: React.MouseEvent<HTMLButtonElement>) {
    if (!provider || expanded) return close();
    const rect = event.currentTarget.getBoundingClientRect();
    setPanel({ x: rect.left, y: rect.bottom, start: 0, owner: provider });
  }
  const start = panel && panel.start < total ? panel.start : 0;
  const button =
    enabled && provider ? (
      <>
        {/* Diagnostics are cleared and recomputed on each change. Keep the
            save target stable while the result is in flight. */}
        <span className="inline-flex w-10 shrink-0 justify-center">
          {total > 0 ? (
            <ActionButton
              tone="ghost"
              size="compact"
              type="button"
              className="text-warn-ink"
              aria-label={reason ? label + "，检查不完整" : label}
              ref={trigger}
              aria-expanded={expanded}
              data-hint={hint}
              onClick={toggle}
            >
              {total > 99 ? "99+" : String(total) + (reason ? "+" : "")}
            </ActionButton>
          ) : reason ? (
            <IconButton
              iconSize="compact"
              aria-label={label}
              ref={trigger}
              aria-expanded={expanded}
              data-hint={hint}
              onClick={toggle}
            >
              <CircleInfoIcon />
            </IconButton>
          ) : null}
        </span>
        {panel?.owner === provider && (
          <NavigationPopup
            label="当前文件问题"
            anchor={panel}
            trigger={trigger}
            view={view}
            close={close}
            reason={reason}
          >
            <div data-shortcut-scope="problems">
              {project}
              {!active && <div role="status">尚无有效的检查结果</div>}
              {active?.complete && !total && (
                <div role="status">当前文件未发现问题</div>
              )}
              {active?.items.slice(start, start + pageSize).map((item, i) => (
                <div
                  className="route-hit"
                  key={item.id}
                  onKeyDown={(event) => {
                    if (
                      !problemSourceKey(shortcuts, event.nativeEvent) ||
                      !active?.current()
                    )
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    source(start + i);
                  }}
                >
                  <LocationButton
                    data-hint={item.message + " · " + item.rule}
                    onClick={() => source(start + i)}
                  >
                    <span className="route-file">
                      {item.location.range.start.line + 1}:
                      {item.location.range.start.character + 1}
                    </span>
                    <code>{item.message}</code>
                  </LocationButton>
                  {item.fixIds.length > 0 &&
                    provider.operations.includes("codeActions") && (
                      <ActionButton
                        type="button"
                        size="compact"
                        tone="ghost"
                        onClick={() => source(start + i, true)}
                      >
                        快速修复
                      </ActionButton>
                    )}
                </div>
              ))}
              {total > pageSize && (
                <div className="flex items-center justify-between">
                  <ActionButton
                    tone="ghost"
                    disabled={!start}
                    onClick={() =>
                      setPanel({ ...panel, start: start - pageSize })
                    }
                  >
                    上一页
                  </ActionButton>
                  <span>
                    {start + 1}–{Math.min(total, start + pageSize)} / {total}
                  </span>
                  <ActionButton
                    tone="ghost"
                    disabled={start + pageSize >= total}
                    onClick={() =>
                      setPanel({ ...panel, start: start + pageSize })
                    }
                  >
                    下一页
                  </ActionButton>
                </div>
              )}
            </div>
          </NavigationPopup>
        )}
      </>
    ) : null;
  return { button, report };
}
