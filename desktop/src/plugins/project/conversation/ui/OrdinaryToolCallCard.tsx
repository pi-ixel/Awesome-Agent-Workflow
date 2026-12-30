import { useMemo, useState } from "react";
import { TextLink } from "../../../../shared/ui/TextLink.tsx";
import { detailLocations, formatPayload } from "./toolAction.ts";
import { Disclosure } from "../../../../shared/ui/Disclosure.tsx";
import type { ToolCallItem } from "../types.ts";
import { ActionRow } from "./ActionRow.tsx";
import { ToolContent } from "./ToolContent.tsx";
import { FilePathButton } from "../../ui/FilePathButton.tsx";
import { CopyButton } from "../../../../shared/ui/CopyButton.tsx";
import { EditDiffView } from "./EditDiffView.tsx";
import { TerminalOutput } from "./TerminalOutput.tsx";
import { useExpansionState } from "./useExpansionState.ts";

export function OrdinaryToolCallCard({
  item,
}: {
  readonly item: ToolCallItem;
}) {
  const [isOpen, setIsOpen] = useExpansionState(`tool:${item.id}`);
  // edit 类的改动载荷：展开区输入段让位给 diff 视图，否则回落 JSON
  const [limit, setLimit] = useState(100);
  const locations = useMemo(
    () => (isOpen ? detailLocations(item) : []),
    [isOpen, item],
  );
  const hasStandardDiff =
    Array.isArray(item.content) &&
    item.content.some(
      (block: unknown) =>
        block !== null &&
        typeof block === "object" &&
        (block as Record<string, unknown>).type === "diff",
    );
  const editPayload = hasStandardDiff ? null : (item.edit ?? null);

  return (
    <div
      className="w-full min-w-0"
      data-item-kind="tool"
      data-item-id={item.id}
    >
      <ActionRow
        item={item}
        shimmer={!item.cancelled && item.status === "in_progress"}
        expanded={isOpen}
        toggle={() => setIsOpen((c) => !c)}
      />
      {isOpen ? (
        <div className="mt-2 ml-2 space-y-3 border-line border-l py-1 pl-3.5">
          <div className="text-xs text-ink-soft">
            {item.toolName || item.title} ·{" "}
            {item.cancelled
              ? "已取消"
              : item.status === "failed"
                ? "执行失败"
                : item.status === "completed"
                  ? "调用完成"
                  : item.status === "pending"
                    ? "等待结果"
                    : "执行中"}
          </div>
          {locations.length > 0 ? (
            <section
              aria-label="工具文件位置"
              className="flex flex-col gap-1 text-xs"
            >
              {locations.slice(0, limit).map((location) => (
                <FilePathButton
                  key={JSON.stringify(location)}
                  path={location.path}
                  line={location.line}
                />
              ))}
              {locations.length > limit && (
                <TextLink onClick={() => setLimit((n) => n + 100)}>
                  显示更多文件位置
                </TextLink>
              )}
            </section>
          ) : null}
          {editPayload !== null ? (
            // edit 类：输入段由 diff/新内容预览替代（批准前一眼看到改成什么）
            <section aria-label="工具改动" className="group">
              <div className="mb-1 flex items-center justify-between text-xs text-ink-faint">
                <p>改动</p>
                <CopyButton
                  getText={() => formatPayload(item.rawInput)}
                  label="复制输入"
                  iconOnly={true}
                  revealOnHover={true}
                />
              </div>
              <EditDiffView payload={editPayload} />
            </section>
          ) : (
            <section aria-label="工具输入" className="group">
              <div className="mb-1 flex items-center justify-between text-xs text-ink-faint">
                <p>
                  输入
                  {item.inputFallback != null
                    ? " · 操作描述（Agent 未提供输入参数）"
                    : ""}
                </p>
                <CopyButton
                  getText={() =>
                    item.inputFallback != null
                      ? item.inputFallback || "Agent 未提供输入参数"
                      : formatPayload(item.rawInput)
                  }
                  label="复制输入"
                  iconOnly={true}
                  revealOnHover={true}
                />
              </div>
              <pre className="max-h-72 overflow-auto rounded-control border border-line bg-surface p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-ink-soft">
                {item.inputFallback != null
                  ? item.inputFallback || "Agent 未提供输入参数"
                  : formatPayload(item.rawInput)}
              </pre>
            </section>
          )}
          <section aria-label="工具输出" className="group">
            <div className="mb-1 flex items-center justify-between text-xs text-ink-faint">
              <p>输出</p>
              <CopyButton
                getText={() => formatPayload(item.content ?? item.rawOutput)}
                label="复制输出"
                iconOnly={true}
                revealOnHover={true}
              />
            </div>
            {item.content !== undefined ? (
              <>
                <ToolContent content={item.content} />
                {item.rawOutput !== undefined ? (
                  <Disclosure summary="原始输出">
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap">
                      {formatPayload(item.rawOutput)}
                    </pre>
                  </Disclosure>
                ) : null}
              </>
            ) : item.toolKind === "execute" ? (
              // execute 类：终端输出视图（5 行窗口 + 吸底跟随 + 上滚冻结）
              <TerminalOutput
                text={formatPayload(item.rawOutput)}
                failed={item.status === "failed"}
              />
            ) : (
              <pre
                className={`max-h-72 overflow-auto rounded-control border border-line bg-surface p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words ${item.status === "failed" ? "text-danger-ink" : "text-ink-soft"}`}
              >
                {formatPayload(item.rawOutput)}
              </pre>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
