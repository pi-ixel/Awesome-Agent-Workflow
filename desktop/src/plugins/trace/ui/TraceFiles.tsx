import { useState } from "react";
import {
  type TraceModel,
  type Step,
  toolLocation,
  toolStatus,
} from "../model/index.ts";
import { StatusLabel } from "./TraceStatus.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { duration } from "./StepDetail.tsx";
export function TraceFiles({
  model,
  active,
  agentId,
  choose,
  roundName,
  stepNumber,
}: {
  model: TraceModel;
  active?: ReadonlySet<string>;
  agentId: string;
  choose: (step: Step, focus: string) => void;
  roundName: (id: string) => string;
  stepNumber: (s: Step) => number;
}) {
  const fileList = model.files;
  const [limit, setLimit] = useState(100);
  const hasLines = fileList.some((f) => f.tool.result?.block.added != null);
  const hasBytes = fileList.some(
    (f) => f.op === "读取" && f.tool.result?.block.bytes != null,
  );
  const hasTime = fileList.some((f) => !!f.tool.ref.row.timestamp);
  const hasDuration = fileList.some((f) => f.tool.duration != null);
  return (
    <section className="p-3">
      <h3 className="text-ui-base font-semibold">
        全部文件 {new Set(fileList.map((f) => f.path)).size}
        {agentId === "chrys" && fileList.length > 0 && (
          <span className="ml-2 text-ui-caption font-normal text-ink-mute">
            已变更{" "}
            {
              new Set(
                fileList.filter((f) => f.confirmedChange).map((f) => f.path),
              ).size
            }
          </span>
        )}
      </h3>
      {fileList.length === 0 ? (
        <p className="py-2 text-ui-sm text-ink-mute">暂无文件操作记录。</p>
      ) : (
        <div className="overflow-auto">
          <table className="w-full text-left text-ui-sm">
            <thead>
              <tr>
                {[
                  ...(hasTime ? ["时间"] : []),
                  "操作",
                  "文件",
                  ...(hasLines ? ["变更行"] : []),
                  ...(hasBytes ? ["读取量"] : []),
                  ...(hasDuration ? ["耗时"] : []),
                  "轨迹步骤",
                ].map((h) => (
                  <th key={h} className="whitespace-nowrap p-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {fileList.slice(0, limit).map((f) => {
                const t = f.tool,
                  b = t.result?.block;
                return (
                  <tr
                    key={
                      f.path +
                      ":" +
                      f.step.id +
                      ":" +
                      t.ref.row.at +
                      ":" +
                      t.block.index
                    }
                    className="border-t border-line hover:bg-surface"
                    onClick={() => choose(f.step, toolLocation(t))}
                  >
                    {hasTime && (
                      <td className="whitespace-nowrap p-2">
                        {t.ref.row.timestamp
                          ? new Date(t.ref.row.timestamp).toLocaleTimeString()
                          : "—"}
                      </td>
                    )}
                    <td className="whitespace-nowrap">
                      {f.op} · <StatusLabel status={toolStatus(t, active)} />
                    </td>
                    <td className="break-all p-2">{f.path}</td>
                    {hasLines && (
                      <td className="whitespace-nowrap">
                        {b?.added != null
                          ? "+" + b.added + " −" + b.removed
                          : "—"}
                      </td>
                    )}
                    {hasBytes && (
                      <td>
                        {f.op === "读取" && b?.bytes != null
                          ? (b.bytes / 1024).toFixed(1) + " KB"
                          : "—"}
                      </td>
                    )}
                    {hasDuration && (
                      <td className="whitespace-nowrap">
                        {t.duration != null
                          ? duration(t.duration, t.approx)
                          : "—"}
                      </td>
                    )}
                    <td>
                      <TextLink
                        className="whitespace-nowrap p-1 text-ui-sm underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          choose(f.step, toolLocation(t));
                        }}
                      >
                        {roundName(f.step.round)} · 步骤 {stepNumber(f.step)}
                      </TextLink>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {limit < fileList.length && (
            <TextLink
              className="p-2 text-ui-sm underline"
              onClick={() => setLimit((n) => n + 100)}
            >
              显示更多操作
            </TextLink>
          )}
        </div>
      )}
    </section>
  );
}
