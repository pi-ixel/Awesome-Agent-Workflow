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
import { SparklesIcon } from "../../../shared/ui/icons.tsx";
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
  section = false,
}: {
  title: ReactNode;
  children: ReactNode;
  initial?: boolean;
  section?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <Disclosure
      defaultOpen={initial}
      onOpenChange={setOpen}
      summary={title}
      layout="row"
      className={
        section
          ? "border-t border-line"
          : "my-2 rounded-control border border-line bg-surface px-3"
      }
    >
      {open && <div className="border-t border-line px-3 py-2">{children}</div>}
    </Disclosure>
  );
}

export function RoundConversation({
  user,
  replies,
  reader,
  retries,
}: {
  user?: Ref;
  replies?: Ref[];
  reader: TraceReader;
  retries: DetailRetries;
}) {
  return (
    <>
      {user && (
        <Fold title="查看完整提问" section>
          <Content reader={reader} retries={retries} entry={user} />
        </Fold>
      )}
      {replies?.map((reply) => (
        <section key={reply.row.at} className="space-y-2">
          <h3 className="font-medium">回复</h3>
          <Content reader={reader} retries={retries} entry={reply} />
        </section>
      ))}
    </>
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
export function Metrics({ items }: { items: [string, string, string?][] }) {
  if (items.every(([, value]) => value === "未知")) return null;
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
              {extra && (
                <dd className="text-ui-caption text-ink-mute">{extra}</dd>
              )}
            </div>
          ))}
      </dl>
    </div>
  );
}
export function StepDetail({
  childUser,
  step,
  reader,
  retries,
  focus,
  onAgent,
  active,
  isChrys,
}: {
  isChrys?: boolean;
  active?: ReadonlySet<string>;
  childUser?: Ref;
  step: Step;
  reader: TraceReader;
  retries: DetailRetries;
  focus?: string;
  onAgent: (id: string) => void;
}) {
  const [mode, setMode] = useState("formatted");
  const cache = step.usage?.cache_read_input_tokens;
  const input = step.usage?.input_tokens;
  const blocks = step.rows.flatMap((ref) =>
    (ref.row.blocks ?? []).map((block) => ({ ref, block })),
  );
  const output = blocks.filter(({ block }) => block.type === "text");
  const failed = step.tools.find(
    (tool) => toolStatus(tool, active) === "failed",
  );
  const priority = focus ?? (failed ? toolLocation(failed) : undefined);
  const tools = step.tools.length > 0 && (
    <section aria-label="工具调用">
      {step.tools.length > 1 && <h4 className="mb-1 font-medium">工具调用</h4>}
      {step.tools.map((t) => {
        const status = toolStatus(t, active);
        const location = toolLocation(t);
        const isFocused = focus === location;
        const isOpen =
          priority === location ||
          (priority == null && !output.length && t === step.tools[0]);
        const result = t.result && (
          <Content
            reader={reader}
            retries={retries}
            entry={t.result.ref}
            index={t.result.block.index}
          />
        );
        return (
          <Fold
            key={location}
            initial={isOpen}
            section
            title={
              <>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{t.block.name ?? "工具"}</span>
                  {t.block.path && (
                    <code className="ml-2 break-all text-ui-caption text-ink-mute">
                      {t.block.path}
                    </code>
                  )}
                </span>
                <span className="shrink-0">
                  <StatusLabel status={status} />
                  {t.duration != null && " · " + duration(t.duration, t.approx)}
                </span>
              </>
            }
          >
            {result && status === "failed" && (
              <div className="mb-2 rounded-control bg-danger-bg px-2 py-1 text-danger-ink">
                {result}
              </div>
            )}
            {t.hasArgs !== false && (
              <Fold title="参数" initial={isFocused} section>
                <Content
                  reader={reader}
                  retries={retries}
                  entry={t.ref}
                  index={t.block.index}
                />
              </Fold>
            )}
            {result && status !== "failed" && (
              <Fold title="结果" initial={isOpen} section>
                {result}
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
  );
  const modelOutput = output.length > 0 && (
    <section aria-label="模型输出">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
        {!failed && (
          <h4 className="flex items-center gap-2 font-semibold">
            <SparklesIcon className="ui-icon-16 text-info-ink" />
            模型输出
          </h4>
        )}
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
      <div className="trace-output space-y-3 py-3">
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
  );
  return (
    <article
      className="min-w-0 space-y-3 text-ui-sm"
      aria-label={step.title + "详情"}
    >
      {priority != null && tools}
      {childUser && (
        <Fold title="子代理输入">
          <Content reader={reader} retries={retries} entry={childUser} />
        </Fold>
      )}
      {modelOutput &&
        (failed ? (
          <Fold title="模型输出" section>
            {modelOutput}
          </Fold>
        ) : (
          modelOutput
        ))}
      {priority == null && tools}
      {(step.metric || step.usage || step.model || step.provider) && (
        <Fold title="模型与指标" section>
          <Metrics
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
        </Fold>
      )}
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
    </article>
  );
}
