/** 账本：等你决定的申请，和 Supervisor、各个 Bot 做过的事。 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { ActionButton, Badge } from "../../../shared/ui/controls.tsx";
import { ListFilterIcon } from "../../../shared/ui/icons.tsx";
import {
  decisionContent,
  isPendingPermissionForThread,
  outcomeLabels,
  permissionText,
  type LedgerChange,
  type LedgerRecord,
} from "../ledger/ledger.ts";
import { mainBot } from "../bots/model.ts";
import { ownerOfExecutor } from "../schedules/executor.ts";
import { MarkdownLine, ProjectTag } from "./parts.tsx";
import {
  timeText,
  useGo,
  useMainName,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

/** 等用户决定的申请；给出对话时只列在那里申请的。 */
export function PendingPermissions({
  threadId,
}: {
  readonly threadId?: string;
}) {
  const { ledger, decide, threads } = useSupervisor();
  const permissions = useStore(ledger.store, (state) => state.permissions);
  const run = useRun();
  const [busy, setBusy] = useState("");
  const pending = permissions.filter((item) =>
    isPendingPermissionForThread(item, threads.threadOf, threadId),
  );
  if (!pending.length) return null;
  const choose = (id: string, choice: "once" | "always" | "deny") => {
    setBusy(id);
    void run(decide(id, choice)).then(() => setBusy(""));
  };
  return (
    <ul aria-label="待授权" className="flex w-full flex-col gap-2">
      {pending.map((item) => (
        <li
          key={item.id}
          className="flex flex-col gap-1.5 rounded-popover border border-line-strong bg-surface px-3.5 py-3"
        >
          <div className="text-ui-base leading-snug font-semibold text-ink [overflow-wrap:anywhere]">
            {permissionText(item)}
          </div>
          <div className="text-ui-caption text-ink-soft [overflow-wrap:anywhere]">
            {item.reason}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Scope project={item.project} />
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {(
                [
                  ["deny", "拒绝", "ghost"],
                  ["always", "一直允许", "secondary"],
                  ["once", "允许一次", "primary"],
                ] as const
              ).map(([choice, label, tone]) => (
                <ActionButton
                  key={choice}
                  type="button"
                  tone={tone}
                  size="compact"
                  disabled={busy === item.id}
                  onClick={() => choose(item.id, choice)}
                >
                  {label}
                </ActionButton>
              ))}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

const Scope = ({ project }: { readonly project: string | null }) =>
  project === null ? (
    <span className="text-ui-sm text-ink-mute">不限项目</span>
  ) : (
    <ProjectTag path={project} />
  );

type Filter = "actions" | "all";

interface Group {
  readonly key: string;
  readonly records: readonly LedgerRecord[];
}

/** 同一句话引起的归在一起；人自己的操作各算各的。 */
function groupRecords(records: readonly LedgerRecord[]): readonly Group[] {
  const groups = new Map<string, LedgerRecord[]>();
  for (const record of records) {
    const key = record.trigger?.id ?? record.id;
    const found = groups.get(key);
    if (found) found.push(record);
    else groups.set(key, [record]);
  }
  return [...groups].map(([key, list]) => ({
    key,
    // 组内按先后读。
    records: list.sort((a, b) => a.at - b.at),
  }));
}

/** 做过的事：每条写明起因、依据和前后变化。 */
export function LedgerHistory() {
  const { ledger } = useSupervisor();
  const { records, hasMore, error } = useStore(ledger.store);
  const [filter, setFilter] = useState<Filter>("actions");
  const [isLoading, setLoading] = useState(false);
  const groups = groupRecords(
    filter === "all" ? records : records.filter(({ isAction }) => isAction),
  );
  return (
    <section aria-label="账本">
      <div className="mb-3 flex min-h-8 items-center justify-end">
        <SegmentedControl
          groupLabel="显示哪些记录"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "actions", label: "改动和命令" },
            { value: "all", label: "全部" },
          ]}
        />
      </div>
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mb-3"
          onDismiss={ledger.clearError}
        />
      )}
      {groups.length ? (
        <ol className="flex flex-col gap-2">
          {groups.map((group) => (
            <GroupCard key={group.key} group={group} />
          ))}
        </ol>
      ) : (
        <EmptyState
          icon={<ListFilterIcon />}
          title="没有记录"
          className="pt-10"
        />
      )}
      {hasMore && (
        <div className="mt-3 flex justify-center">
          <ActionButton
            tone="secondary"
            size="compact"
            disabled={isLoading}
            onClick={() => {
              setLoading(true);
              void ledger.loadMore().finally(() => setLoading(false));
            }}
          >
            更早的记录
          </ActionButton>
        </div>
      )}
    </section>
  );
}

function GroupCard({ group }: { readonly group: Group }) {
  const { records } = group;
  const first = records[0]!;
  const isRegistered = records.some(({ source }) => source === "self");
  const { bots } = useSupervisor();
  const main = useMainName();
  const hasOthers = useStore(bots.store, (state) => state.bots.length > 1);
  const speaker = records.find(({ bot }) => bot)?.bot?.name ?? main;
  return (
    <li className="rounded-popover border border-line bg-surface px-3.5 py-2.5">
      <div className="flex items-baseline gap-2 text-ui-caption">
        <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
          {timeText(first.at)}
        </span>
        <span
          className="line-clamp-2 min-w-0 font-medium text-ink [overflow-wrap:anywhere]"
          data-hint={first.trigger?.text}
        >
          {first.trigger
            ? `${first.trigger.isScheduled ? "定时任务" : first.trigger.id.startsWith("run:") ? "会话有变化" : "你说"}：${first.trigger.text}`
            : first.by === "user"
              ? "你的操作"
              : speaker}
        </span>
        {first.trigger && hasOthers && (
          <span className="ml-auto max-w-40 shrink-0 truncate text-ui-sm text-ink-mute">
            {speaker}
          </span>
        )}
      </div>
      <ul className="mt-1 flex flex-col">
        {records.map((record) => (
          <li key={record.id}>
            <RecordRow record={record} isRegistered={isRegistered} />
          </li>
        ))}
      </ul>
    </li>
  );
}

const changesFiles = ({ source, title }: LedgerRecord) =>
  source === "seen" && !title.startsWith("运行命令");

function RecordRow({
  record,
  isRegistered,
}: {
  readonly record: LedgerRecord;
  readonly isRegistered: boolean;
}) {
  const { changes = [], decision, outcome, said } = record;
  const target = changes.map(({ title }) => `「${title}」`).join("");
  const isUser = record.by === "user" && record.trigger;
  const content =
    record.source === "tool" && record.isAction
      ? decisionContent(record)
      : undefined;
  return (
    <Disclosure
      // 有几行时箭头对齐第一行。
      className={
        content?.text || said
          ? "[&>summary]:items-start [&>summary>.disclosure-chevron]:mt-[3px]"
          : ""
      }
      summary={
        <span className="flex min-w-0 flex-col gap-0.5 text-left text-ink-soft">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {isUser && "你"}
              {record.title}
              {target}
            </span>
            {record.status === "failed" && (
              <Badge compact tone="danger">
                没做成
              </Badge>
            )}
            {record.status === "started" && <Badge compact>没有结果</Badge>}
            {/* 自己回了话的，下面就是原话，不用再贴标签。 */}
            {outcome && !(outcome === "replied" && said) && (
              <Badge compact>{outcomeLabels[outcome]}</Badge>
            )}
            {decision === "ask_user" && !outcome && (
              <Badge compact>还没回</Badge>
            )}
            {changesFiles(record) && !isRegistered && (
              <Badge
                compact
                tone="warn"
                title="改了文件，但没有在账本里写明依据"
              >
                没有登记
              </Badge>
            )}
          </span>
          {content?.text && (
            <span className="line-clamp-2 [overflow-wrap:anywhere]">
              <MarkdownLine text={content.text} />
            </span>
          )}
          {said && (
            <span className="line-clamp-3 whitespace-pre-line text-ink [overflow-wrap:anywhere]">
              你说：{said}
            </span>
          )}
        </span>
      }
    >
      <dl className="mb-2 flex flex-col gap-1.5 text-ui-caption">
        <Detail label="时间">
          {new Date(record.at).toLocaleString("zh-CN", { hour12: false })}
        </Detail>
        {record.basis && <Detail label="依据">{record.basis}</Detail>}
        {record.category && <Detail label="类别">{record.category}</Detail>}
        {record.environment && (
          <Detail label="环境">{record.environment}</Detail>
        )}
        {record.project && (
          <Detail label="项目">
            <ProjectTag path={record.project} />
          </Detail>
        )}
        {content?.text && (
          <Detail
            label={
              decision === "ask_user" ? "问你的" : decision ? "它定的" : "内容"
            }
          >
            <MarkdownView text={content.text} size="compact" />
          </Detail>
        )}
        {content?.suggestion && (
          <Detail label="它的建议">{content.suggestion}</Detail>
        )}
        {said && (
          <Detail label="你说的">
            <span className="whitespace-pre-line">{said}</span>
          </Detail>
        )}
        {changes.map((change) => (
          <Detail key={change.id} label={change.isNew ? "新建" : "改动"}>
            <Change change={change} />
          </Detail>
        ))}
        {record.input &&
          record.input !== "{}" &&
          !changes.length &&
          !content?.text && (
            <Detail label="内容">
              <Input raw={record.input} />
            </Detail>
          )}
        {record.output && !changes.length && (
          <Detail label={record.source === "self" ? "它说的结果" : "结果"}>
            <span className="whitespace-pre-line">{record.output}</span>
          </Detail>
        )}
      </dl>
    </Disclosure>
  );
}

/** 工具收到的内容：只有一项时直接写值，多项时逐项列出。 */
function Input({ raw }: { readonly raw: string }) {
  let fields: readonly (readonly [string, unknown])[] = [];
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      fields = Object.entries(value);
  } catch {
    // 太长被截断的，照原样显示。
  }
  const show = (value: unknown) =>
    typeof value === "string" ? value : JSON.stringify(value);
  return (
    <code className="block max-h-48 overflow-y-auto whitespace-pre-wrap text-ui-sm">
      {!fields.length
        ? raw
        : fields.length === 1
          ? show(fields[0]![1])
          : fields.map(([name, value]) => `${name}：${show(value)}`).join("\n")}
    </code>
  );
}

function Detail({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <dt className="w-[5em] shrink-0 text-ink-mute">{label}</dt>
      <dd className="min-w-0 flex-1 text-ink-soft [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}

function Change({ change }: { readonly change: LedgerChange }) {
  const { matters, board, bots, openMatter, scheduledTasks } = useSupervisor();
  const go = useGo();
  const items = useStore(matters.store, (state) => state.items);
  const exists =
    change.kind === "matter"
      ? items.some(({ id }) => id === change.id)
      : change.kind === "schedule"
        ? scheduledTasks.store
            .getState()
            .tasks.some((task) => task.id === change.id && !task.deleted)
        : change.kind === "bot"
          ? bots.get(change.id) !== undefined
          : change.kind === "task" &&
            board.tasks.getState().some(({ id }) => id === change.id);
  return (
    <div className="flex flex-col gap-0.5">
      {exists ? (
        <div>
          <TextLink
            onClick={() =>
              change.kind === "matter"
                ? openMatter(change.id)
                : change.kind === "schedule"
                  ? go.settings(
                      scheduledTasks.store
                        .getState()
                        .tasks.flatMap(({ id, executor }) =>
                          id === change.id && executor
                            ? (ownerOfExecutor(executor) ?? [])
                            : [],
                        )[0] ?? mainBot,
                      "auto",
                    )
                  : change.kind === "bot"
                    ? go.settings(change.id, "position")
                    : board.openTask(change.id)
            }
          >
            {change.title}
          </TextLink>
        </div>
      ) : (
        <div>{change.title}</div>
      )}
      {change.fields
        .filter(({ name }) => !(change.isNew && name === "名称"))
        .map(({ name, before, after }) => (
          <div key={name} className="whitespace-pre-line">
            <span className="text-ink-mute">{name}：</span>
            {!change.isNew && (
              <>
                <del className="text-ink-mute">{before || "空"}</del>
                {" → "}
              </>
            )}
            {after || "空"}
          </div>
        ))}
    </div>
  );
}
