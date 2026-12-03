import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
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
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { SparklesIcon, MessageCircleIcon } from "../../../shared/ui/icons.tsx";
import { StatusLabel } from "./TraceStatus.tsx";

const Markdown = lazy(() => import("react-markdown"));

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
      className="my-2 rounded-popover border border-line bg-surface px-3"
    >
      {open && <div className="border-t border-line px-3 py-2">{children}</div>}
    </Disclosure>
  );
}
function Content({
  entry,
  index,
  formatted = false,
  reader,
  retries,
}: {
  entry: Ref;
  index?: number;
  formatted?: boolean;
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
    <div className="trace-value group flex min-w-0 flex-1 items-start gap-2">
      {formatted && value != null ? (
        <div className="min-w-0 flex-1 space-y-2 break-words leading-relaxed [&_code]:rounded-control [&_code]:px-1 [&_code:not(pre_code)]:bg-inline-code [&_li]:ml-4 [&_ol]:list-decimal [&_pre]:overflow-auto [&_pre_code]:bg-raised [&_ul]:list-disc">
          <Suspense
            fallback={<pre className="whitespace-pre-wrap">{value}</pre>}
          >
            <Markdown
              skipHtml
              disallowedElements={["img", "a"]}
              unwrapDisallowed
            >
              {value}
            </Markdown>
          </Suspense>
        </div>
      ) : (
        <pre className="min-w-0 flex-1 max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-sm">
          {value ?? "正在读取…"}
        </pre>
      )}
      {value && (
        <CopyButton iconOnly revealOnHover={formatted} getText={() => value} />
      )}
    </div>
  );
}
export function Metrics({
  items,
  action,
}: {
  items: [string, string, string?][];
  action?: ReactNode;
}) {
  if (!action && items.every(([, value]) => value === "未知")) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-popover border border-line bg-surface px-3 py-2">
      <dl className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        {items
          .filter(([, value]) => value !== "未知")
          .map(([name, value, extra]) => (
            <div
              key={name}
              data-hint={extra}
              className="flex min-w-0 flex-wrap items-baseline gap-1.5"
            >
              <dt className="text-ui-caption text-ink-mute">{name}</dt>
              <dd className="break-words text-ui-base font-semibold">
                {value}
              </dd>
              {extra &&
                (!action ||
                  items.filter(([, v]) => v !== "未知").length < 4) && (
                  <dd className="text-ui-caption text-ink-mute">{extra}</dd>
                )}
            </div>
          ))}
      </dl>
      {action}
    </div>
  );
}
export function StepDetail({
  user,
  childUser,
  step,
  reader,
  retries,
  focus,
  onAgent,
  active,
  onTimeline,
  isChrys,
  replies,
}: {
  replies?: Ref[];
  onTimeline?: () => void;
  isChrys?: boolean;
  active?: ReadonlySet<string>;
  user?: Ref;
  childUser?: Ref;
  step?: Step;
  reader: TraceReader;
  retries: DetailRetries;
  focus?: string;
  onAgent: (id: string) => void;
}) {
  const [mode, setMode] = useState("formatted");
  const cache = step?.usage?.cache_read_input_tokens;
  const input = step?.usage?.input_tokens;
  const blocks =
    step?.rows.flatMap((ref) =>
      (ref.row.blocks ?? []).map((block) => ({ ref, block })),
    ) ?? [];
  const output = blocks.filter(({ block }) => block.type === "text");
  const hasOutput = output.length > 0;
  return (
    <article className="min-w-0 space-y-3 text-ui-base">
      {step && (
        <>
          <h3 className="text-ui-settings-title font-semibold leading-tight tracking-tight">
            {step.title}
          </h3>

          <Metrics
            action={
              onTimeline && (
                <TextLink
                  className="ml-auto text-info-ink"
                  onClick={onTimeline}
                >
                  查看时间线 ↗
                </TextLink>
              )
            }
            items={[
              ["调用耗时", duration(step.metric?.duration_ms)],
              ["首 Token", duration(step.metric?.ttft_ms)],
              [
                "缓存命中率",
                isChrys && input && cache != null && cache <= input
                  ? ((100 * cache) / input).toFixed(1) + "%"
                  : "未知",
              ],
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
        <section className="trace-query flex items-start gap-2 rounded-popover border border-info-line bg-info-bg px-3 py-2.5">
          <MessageCircleIcon className="ui-icon-14 mt-1 shrink-0 text-info-ink" />
          <h4 className="mt-0.5 shrink-0 font-medium text-ink">用户提问</h4>
          <Content reader={reader} retries={retries} entry={user} />
        </section>
      )}
      {childUser && (
        <section className="rounded-popover border border-line bg-surface p-3">
          <h4 className="font-medium">子代理输入</h4>
          <Content reader={reader} retries={retries} entry={childUser} />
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
          {blocks
            .filter(({ block }) => block.type === "thinking")
            .map(({ ref, block }) => (
              <Fold
                key={JSON.stringify([ref.source, ref.row.at, block.index])}
                title="思考过程"
              >
                <Content
                  reader={reader}
                  retries={retries}
                  entry={ref}
                  index={block.index}
                />
              </Fold>
            ))}
          {hasOutput && (
            <section className="overflow-hidden rounded-popover border border-line bg-surface">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
                <h4 className="flex items-center gap-2 font-semibold">
                  <SparklesIcon className="ui-icon-16 text-info-ink" />
                  核心输出
                </h4>
                <SegmentedControl
                  groupLabel="输出视图"
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: "formatted", label: "排版视图" },
                    { value: "raw", label: "原文视图" },
                  ]}
                />
              </div>
              <div className="trace-output space-y-3 p-4">
                {output.map(({ ref, block }) => (
                  <Content
                    key={JSON.stringify([ref.source, ref.row.at, block.index])}
                    reader={reader}
                    retries={retries}
                    entry={ref}
                    index={block.index}
                    formatted={mode === "formatted"}
                  />
                ))}
              </div>
            </section>
          )}
          {step.tools.length > 0 && (
            <section>
              <h4 className="font-medium">工具调用</h4>
              {step.tools.map((t) => {
                const status = toolStatus(t, active);
                return (
                  <Fold
                    key={toolLocation(t)}
                    initial={
                      focus === toolLocation(t) ||
                      status === "failed" ||
                      (!hasOutput && t === step.tools[0])
                    }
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
                      <Fold title="参数" initial={focus === toolLocation(t)}>
                        <Content
                          reader={reader}
                          retries={retries}
                          entry={t.ref}
                          index={t.block.index}
                        />
                      </Fold>
                    )}
                    {t.result && (
                      <Fold
                        title="结果"
                        initial={
                          focus === toolLocation(t) ||
                          status === "failed" ||
                          (!hasOutput && t === step.tools[0])
                        }
                      >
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
