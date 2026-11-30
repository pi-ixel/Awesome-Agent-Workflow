import { useEffect, useState, type ReactNode } from "react";
import {
  toolStatus,
  toolLocation,
  type Ref,
  type Step,
} from "../model/index.ts";
import type { TraceReader } from "../service.ts";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";

import { StatusLabel } from "./TraceStatus.tsx";

type DetailRetries = Set<() => Promise<void>>;

export function duration(ms: number | undefined, approx = false) {
  return ms == null
    ? "未知"
    : (approx ? "约 " : "") +
        (ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(2) + " s");
}
export function Fold({
  title,
  children,
  initial = false,
}: {
  title: ReactNode;
  children: ReactNode;
  initial?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <Disclosure
      defaultOpen={initial}
      onOpenChange={setOpen}
      summary={title}
      layout="row"
      className="my-2 rounded-control border border-line bg-surface px-2"
    >
      {open && <div className="border-t border-line px-3 py-2">{children}</div>}
    </Disclosure>
  );
}
function Content({
  entry,
  index,
  reader,
  retries,
}: {
  entry: Ref;
  index?: number;
  reader: TraceReader;
  retries: DetailRetries;
}) {
  const {
    source,
    row: { at, fingerprint },
  } = entry;
  const [record, setRecord] = useState<{ key: string; text: string }>();
  const key = JSON.stringify([source, at, fingerprint, index]);
  const value = record?.key === key ? record.text : undefined;
  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const result = await reader.detail(source, at, fingerprint, index);
        if (current) {
          retries.delete(load);
          setRecord({
            key,
            text: result.text + (result.truncated ? "\n…（内容已截断）" : ""),
          });
        }
      } catch (error) {
        if (current) {
          retries.add(load);
          setRecord({ key, text: "详情不可用，请刷新轨迹。" });
          throw error;
        }
      }
    }
    void load().catch(() => {});
    return () => {
      current = false;
      retries.delete(load);
    };
  }, [key, source, at, fingerprint, index, reader, retries]);
  return (
    <div>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-sm">
        {value ?? "正在读取…"}
      </pre>
      {value && <CopyButton iconOnly getText={() => value} />}
    </div>
  );
}
export function Metrics({ items }: { items: [string, string, string?][] }) {
  if (items.every(([, value]) => value === "未知")) return null;
  return (
    <dl className="my-3 grid grid-cols-2 gap-2 @min-[40rem]/trace:grid-cols-4">
      {items
        .filter(([, value]) => value !== "未知")
        .map(([name, value, extra]) => (
          <div
            key={name}
            className="min-w-0 rounded-control border border-line p-2"
          >
            <dt className="text-ui-caption text-ink-mute">{name}</dt>
            <dd className="break-words text-ui-base font-semibold">{value}</dd>
            {extra && (
              <dd className="text-ui-caption text-ink-mute">{extra}</dd>
            )}
          </div>
        ))}
    </dl>
  );
}
export function StepDetail({
  user,
  step,
  reader,
  retries,
  focus,
  onAgent,
  active,
  replies,
}: {
  replies?: Ref[];
  active?: ReadonlySet<string>;
  user?: Ref;
  step?: Step;
  reader: TraceReader;
  retries: DetailRetries;
  focus?: string;
  onAgent: (id: string) => void;
}) {
  return (
    <article className="min-w-0 space-y-3 p-3 text-ui-sm">
      {step && (
        <>
          <h3 className="text-ui-base font-semibold">{step.title}</h3>
          {step.status && <StatusLabel status={step.status} />}
          <Metrics
            items={[
              ["调用耗时", duration(step.metric?.duration_ms)],
              ["首 Token", duration(step.metric?.ttft_ms)],
              [
                "Token 用量",
                step.usage?.input_tokens != null &&
                step.usage?.output_tokens != null
                  ? (
                      step.usage.input_tokens + step.usage.output_tokens
                    ).toLocaleString()
                  : "未知",
                [
                  ["输入", step.usage?.input_tokens],
                  ["输出", step.usage?.output_tokens],
                  ["缓存读", step.usage?.cache_read_input_tokens],
                  ["缓存写", step.usage?.cache_creation_input_tokens],
                ]
                  .filter(([, v]) => v != null)
                  .map(([label, v]) => label + " " + v)
                  .join(" / "),
              ],
              [
                "模型 / 提供方",
                step.model ?? step.provider ?? "未知",
                step.model ? step.provider : undefined,
              ],
            ]}
          />
        </>
      )}
      {user && (
        <section>
          <h4 className="font-medium">
            LLM Input ·{" "}
            {step?.source.startsWith("agent-") ? "子代理输入" : "本轮用户输入"}
          </h4>
          <Content reader={reader} retries={retries} entry={user} />
        </section>
      )}
      {replies?.map((r) => (
        <section key={r.row.at}>
          <h4 className="font-medium">回复</h4>
          <Content reader={reader} retries={retries} entry={r} />
        </section>
      ))}
      {step && (
        <>
          {step.rows.some((r) =>
            r.row.blocks?.some(
              (b) => b.type === "text" || b.type === "thinking",
            ),
          ) && (
            <section>
              <h4 className="font-medium">LLM Output</h4>
              {step.rows.flatMap((ref) =>
                (ref.row.blocks ?? []).map((b) => {
                  const key = ref.source + ref.row.at + ":" + b.index;
                  if (b.type === "text")
                    return (
                      <Content
                        key={key}
                        reader={reader}
                        retries={retries}
                        entry={ref}
                        index={b.index}
                      />
                    );
                  if (b.type === "thinking")
                    return (
                      <Fold key={key} title="思考">
                        <Content
                          reader={reader}
                          retries={retries}
                          entry={ref}
                          index={b.index}
                        />
                      </Fold>
                    );
                  return null;
                }),
              )}
            </section>
          )}
          {step.tools.length > 0 && (
            <section>
              <h4 className="font-medium">Tool Calls</h4>
              {step.tools.map((t) => {
                const status = toolStatus(t, active);
                return (
                  <Fold
                    key={toolLocation(t)}
                    initial={focus === toolLocation(t)}
                    title={
                      <>
                        {t.block.name ?? "工具"} ·{" "}
                        <StatusLabel status={status} />
                        {t.duration != null &&
                          " · " + duration(t.duration, t.approx)}
                      </>
                    }
                  >
                    {t.hasArgs !== false && (
                      <Fold title="ARGS" initial={focus === toolLocation(t)}>
                        <Content
                          reader={reader}
                          retries={retries}
                          entry={t.ref}
                          index={t.block.index}
                        />
                      </Fold>
                    )}
                    {t.result && (
                      <Fold title="RESULT" initial={focus === toolLocation(t)}>
                        <Content
                          reader={reader}
                          retries={retries}
                          entry={t.result.ref}
                          index={t.result.block.index}
                        />
                      </Fold>
                    )}
                    {t.agent && (
                      <TextLink
                        className="text-ui-sm text-ink underline"
                        onClick={() => onAgent(t.agent!)}
                      >
                        查看子代理
                      </TextLink>
                    )}
                  </Fold>
                );
              })}
            </section>
          )}
        </>
      )}
    </article>
  );
}
