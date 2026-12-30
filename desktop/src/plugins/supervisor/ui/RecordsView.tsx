/** 记录：Supervisor 每次为什么开始、看了什么、做了什么；和账本。可以按事项、时间导出。 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import {
  ActionButton,
  Badge,
  Checkbox,
  Listbox,
} from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ActivityIcon,
  ArrowLeftIcon,
  ArrowUpFromLineIcon,
} from "../../../shared/ui/icons.tsx";
import { exportRuns, type RunRecord } from "../runs/runs.ts";
import { mainThread } from "../threads/threads.ts";
import { LedgerHistory } from "./LedgerView.tsx";
import { iconClass } from "./parts.tsx";
import { timeText, useRun, useSupervisor } from "./supervisorHooks.ts";

const pageSize = 50;
const exportLimit = 2000;
const dayMs = 86_400_000;
const spans = [
  { value: "1", label: "今天" },
  { value: "7", label: "最近 7 天" },
  { value: "30", label: "最近 30 天" },
  { value: "0", label: "全部时间" },
] as const;
type Span = (typeof spans)[number]["value"];

const fromOf = (span: Span) =>
  span === "0"
    ? undefined
    : new Date().setHours(0, 0, 0, 0) - (Number(span) - 1) * dayMs;

export function RecordsView() {
  const { view } = useSupervisor();
  const error = useStore(view, (state) => state.error);
  const [tab, setTab] = useState<"runs" | "ledger">("runs");
  return (
    <section
      aria-label="运行记录"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <PageHeader
        className="shrink-0 px-6 pt-5 pb-4"
        title="运行记录"
        leading={
          <IconButton
            iconSize="compact"
            aria-label="返回设置"
            data-hint="返回设置"
            className={iconClass}
            onClick={() =>
              view.setState({
                page: "settings",
                settingsTab: "general",
                recordsOf: null,
              })
            }
          >
            <ArrowLeftIcon className="ui-icon-16" />
          </IconButton>
        }
        actions={
          <SegmentedControl
            tabs
            groupLabel="看哪种记录"
            value={tab}
            onChange={setTab}
            options={[
              { value: "runs", label: "每次运行" },
              { value: "ledger", label: "账本" },
            ]}
          />
        }
      />
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mx-6 mb-3"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        {tab === "runs" ? <RunList /> : <LedgerHistory />}
      </div>
    </section>
  );
}

function RunList() {
  const { runs, runsVersion, matters, bots, view } = useSupervisor();
  const run = useRun();
  const version = useStore(runsVersion);
  const items = useStore(matters.store, (state) => state.items);
  const all = useStore(bots.store, (state) => state.bots);
  const threadId = useStore(view, (state) => state.recordsOf) ?? "";
  const [span, setSpan] = useState<Span>("7");
  const [limit, setLimit] = useState(pageSize);
  const [found, setFound] = useState<{
    readonly runs: readonly RunRecord[];
    readonly total: number;
  } | null>(null);
  const [isExporting, setExporting] = useState(false);
  useEffect(() => {
    let isCurrent = true;
    const from = fromOf(span);
    void run(
      runs
        .list({
          ...(threadId ? { threadId } : {}),
          ...(from === undefined ? {} : { from }),
          limit,
        })
        .then((next) => {
          if (isCurrent) setFound(next);
        }),
    );
    return () => {
      isCurrent = false;
    };
    // run 每次渲染都是新的，不跟着它重读。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs, threadId, span, limit, version]);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Listbox
          label="哪段对话"
          value={threadId}
          onChange={(next) => view.setState({ recordsOf: next || null })}
          options={[
            { value: "", label: "全部对话" },
            { value: mainThread, label: "主对话" },
            ...all
              .filter(({ id }) => id !== mainThread)
              .map(({ id, name }) => ({ value: id, label: `${name}（Bot）` })),
            ...items.map(({ id, title }) => ({ value: id, label: title })),
          ]}
        />
        <Listbox
          label="什么时候的"
          value={span}
          onChange={(next) => {
            const found = spans.find((item) => item.value === next);
            if (found) setSpan(found.value);
          }}
          options={spans}
        />
        <div className="ml-auto">
          <ActionButton
            tone="secondary"
            size="compact"
            leadingIcon={<ArrowUpFromLineIcon className="ui-icon-14" />}
            disabled={!found?.total}
            onClick={() => setExporting(true)}
          >
            导出
          </ActionButton>
        </div>
      </div>
      {found && !found.runs.length && (
        <EmptyState
          icon={<ActivityIcon />}
          title="这段时间没有运行"
          className="pt-16"
        />
      )}
      <ol className="flex flex-col gap-2">
        {found?.runs.map((record) => (
          <RunCard key={record.id} record={record} />
        ))}
      </ol>
      {found && found.total > found.runs.length && (
        <div className="mt-3 flex justify-center">
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() => setLimit(limit + pageSize)}
          >
            更早的记录
          </ActionButton>
        </div>
      )}
      {isExporting && found && (
        <ExportDialog
          total={found.total}
          threadId={threadId}
          span={span}
          onClose={() => setExporting(false)}
        />
      )}
    </>
  );
}

const triggerText = {
  user: "你说",
  work: "会话有变化",
  schedule: "定时任务",
  program: "应用",
} as const;

function RunCard({ record }: { readonly record: RunRecord }) {
  const seconds = Math.max(
    1,
    Math.round((record.endedAt - record.startedAt) / 1000),
  );
  return (
    <li className="rounded-popover border border-line bg-surface px-3.5 py-0.5">
      <Disclosure
        layout="row"
        summary={
          <span className="flex min-w-0 flex-1 items-baseline gap-2 text-ui-caption">
            <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
              {timeText(record.startedAt)}
            </span>
            <span className="min-w-0 flex-1 truncate text-ink">
              <span className="text-ink-mute">
                {triggerText[record.trigger.kind]}：
              </span>
              {record.trigger.text || "（没有记下）"}
            </span>
            {record.outcome !== "completed" && (
              <Badge
                compact
                tone={record.outcome === "failed" ? "danger" : "neutral"}
              >
                {record.outcome === "failed" ? "没做完" : "被停下"}
              </Badge>
            )}
            {record.bot && (
              <span className="shrink-0 text-ui-sm text-ink-soft">
                {record.bot.name}
              </span>
            )}
            {record.matterTitle && (
              <span className="max-w-48 shrink-0 truncate text-ui-sm text-ink-mute">
                {record.matterTitle}
              </span>
            )}
          </span>
        }
      >
        <div className="flex flex-col gap-3 pt-2 pb-1">
          <p className="text-ui-sm text-ink-mute">
            用时{" "}
            {seconds < 60
              ? `${seconds} 秒`
              : `${Math.round(seconds / 60)} 分钟`}{" "}
            · {record.agent} · 准则版本 {record.version}
            {record.error && ` · ${record.error}`}
          </p>
          {record.steps.length > 0 && (
            <ol aria-label="看了什么、做了什么" className="flex flex-col">
              {record.steps.map((step, index) => (
                <li key={index}>
                  <Disclosure
                    summary={
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-ui-caption text-ink-soft">
                        <span className="min-w-0 text-left [overflow-wrap:anywhere]">
                          {step.title}
                        </span>
                        {step.isFailed && (
                          <Badge compact tone="danger">
                            没成功
                          </Badge>
                        )}
                      </span>
                    }
                  >
                    <div className="mb-2 flex flex-col gap-1.5">
                      {[step.input, step.output].map(
                        (text, part) =>
                          text &&
                          text !== "{}" && (
                            <code
                              key={part}
                              className="block max-h-60 overflow-y-auto rounded-control bg-raised px-2 py-1.5 text-ui-sm whitespace-pre-wrap text-ink-soft [overflow-wrap:anywhere]"
                            >
                              {text}
                            </code>
                          ),
                      )}
                    </div>
                  </Disclosure>
                </li>
              ))}
            </ol>
          )}
          {record.reply && <MarkdownView text={record.reply} />}
        </div>
      </Disclosure>
    </li>
  );
}

/** 导出前列出包含什么，由用户勾选。 */
function ExportDialog({
  total,
  threadId,
  span,
  onClose,
}: {
  readonly total: number;
  readonly threadId: string;
  readonly span: Span;
  readonly onClose: () => void;
}) {
  const { runs, matters, bots, saveFile } = useSupervisor();
  const run = useRun();
  const [hasSessionText, setSessionText] = useState(false);
  const [isSaving, setSaving] = useState(false);
  const scope =
    threadId === mainThread
      ? "主对话"
      : (matters.get(threadId)?.title ??
        bots.get(threadId)?.name ??
        "全部对话");
  const when = spans.find(({ value }) => value === span)!.label;
  const save = () => {
    setSaving(true);
    void run(
      (async () => {
        const from = fromOf(span);
        const found = await runs.list({
          ...(threadId ? { threadId } : {}),
          ...(from === undefined ? {} : { from }),
          limit: exportLimit,
        });
        const title = `Supervisor 运行记录：${scope}，${when}`;
        const isSaved = await saveFile(
          `supervisor-${new Date().toISOString().slice(0, 10)}.md`,
          exportRuns(found.runs, { title, hasSessionText }),
        );
        if (isSaved) onClose();
      })(),
    ).then(() => setSaving(false));
  };
  return (
    <ModalShell label="导出运行记录" size="form" onDismiss={onClose}>
      <div className="flex flex-col gap-4 px-6 py-5">
        <h2 className="text-ui-lg font-semibold text-ink">导出运行记录</h2>
        <p className="text-ui-caption text-ink-soft">
          {scope}，{when}，共 {Math.min(total, exportLimit)}{" "}
          次运行。包含起因、你和它说的话、每一步的输入和结果。疑似密钥的内容会遮盖。
        </p>
        <Checkbox
          checked={hasSessionText}
          onChange={setSessionText}
          label="也包含它读到的会话内容"
        />
        <div className="flex justify-end gap-2">
          <ActionButton tone="ghost" size="dialog" onClick={onClose}>
            取消
          </ActionButton>
          <ActionButton
            tone="primary"
            size="dialog"
            disabled={isSaving}
            onClick={save}
          >
            导出
          </ActionButton>
        </div>
      </div>
    </ModalShell>
  );
}
