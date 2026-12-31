/** 卡片里摊开看的几块：改了什么、逐条核对的结果、打算怎么做、要留意什么。不翻会话也能拍板。 */
import { isAbsolutePath } from "../../../../shared/panelPaths.ts";
import { Disclosure } from "../../../../shared/ui/Disclosure.tsx";
import {
  CheckIcon,
  CircleHelpIcon,
  TriangleAlertIcon,
} from "../../../../shared/ui/icons.tsx";
import {
  howText,
  isProven,
  type Criterion,
  type Matter,
  type WaitingDeliverable,
} from "../../matters/model.ts";
import { FileReference } from "../parts.tsx";

/** 核心改动与交付清单。 */
export function DeliverablesBlock({
  items,
}: {
  readonly items: readonly WaitingDeliverable[];
}) {
  return (
    <div className="flex flex-col gap-2 rounded-control border border-line bg-base px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2 text-ui-sm font-medium text-ink-mute">
        <span>改动与交付内容</span>
        <span className="tabular-nums">{items.length} 项</span>
      </div>
      <ul className="flex flex-col gap-1.5 text-ui-sm text-ink">
        {items.map((item, index) => (
          <li
            key={`${item.target}-${index}`}
            className="grid gap-x-4 gap-y-0.5 @xl/card:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]"
          >
            {item.target && (
              <span className="min-w-0 text-ink [overflow-wrap:anywhere]">
                {isAbsolutePath(item.target) ? (
                  <FileReference path={item.target} />
                ) : (
                  item.target
                )}
              </span>
            )}
            <span
              className={`min-w-0 text-ink-soft [overflow-wrap:anywhere] ${item.target ? "" : "col-span-full"}`}
            >
              {item.detail}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 逐条完成标准核验结果，有证据原文时可就地展开，不必跳会话翻记录。 */
export function CriteriaChecksBlock({
  criteria,
  done,
  total,
}: {
  readonly criteria: readonly Criterion[];
  readonly done: number;
  readonly total: number;
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-control border border-line bg-base px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2 text-ui-sm font-medium text-ink-mute">
        <span>逐条核验结果</span>
        <span className="tabular-nums">
          {done}/{total} 已核实
        </span>
      </div>
      <ul className="flex flex-col gap-1">
        {criteria.map((item) => {
          const proven = isProven(item);
          const selfClaimed = item.state === "met" && !proven;
          const icon = proven ? (
            <CheckIcon className="ui-icon-14 mt-0.5 shrink-0 text-ok-ink" />
          ) : selfClaimed ? (
            <CircleHelpIcon className="ui-icon-14 mt-0.5 shrink-0 text-warn-ink" />
          ) : (
            <TriangleAlertIcon className="ui-icon-14 mt-0.5 shrink-0 text-ink-mute" />
          );
          const summaryRow = (
            <span className="flex min-w-0 flex-1 items-start gap-2 text-left">
              {icon}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ui-sm text-ink [overflow-wrap:anywhere]">
                  {item.text}
                </span>
                {(item.note || selfClaimed) && (
                  <span className="text-2xs text-ink-mute [overflow-wrap:anywhere]">
                    {selfClaimed
                      ? `只有会话自己说做到了${item.note ? ` · ${item.note}` : ""}`
                      : item.note}
                  </span>
                )}
              </span>
            </span>
          );
          // 凭什么算做到的多半是命令和输出，点开才看。
          const { from, quote } = item.evidence ?? { from: "", quote: "" };
          if (from || quote) {
            return (
              <li key={item.id}>
                <Disclosure
                  className="[&>summary]:items-start [&>summary>.disclosure-chevron]:mt-0.5"
                  summary={summaryRow}
                >
                  {from && (
                    <p className="mb-1 font-mono text-2xs text-ink-mute [overflow-wrap:anywhere]">
                      {from}
                    </p>
                  )}
                  {quote && (
                    <pre className="mb-1 overflow-x-auto rounded-control border border-line bg-surface px-2.5 py-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-ink-soft">
                      {quote}
                    </pre>
                  )}
                </Disclosure>
              </li>
            );
          }
          return (
            <li key={item.id} className="flex items-start py-0.5 pl-[18px]">
              {summaryRow}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 待确认开始时的完成标准与执行安排预览。 */
export function StartPlanBlock({ matter }: { readonly matter: Matter }) {
  if (!matter.criteria.length && !matter.works.length) return null;
  return (
    <div className="flex flex-col gap-2.5 rounded-control border border-line bg-base px-3.5 py-2.5">
      {matter.criteria.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="text-ui-sm font-medium text-ink-mute">
            完成标准（{matter.criteria.length} 条）
          </div>
          <ul className="flex flex-col gap-1 text-ui-sm text-ink-soft">
            {matter.criteria.map((item) => (
              <li key={item.id} className="[overflow-wrap:anywhere]">
                · {item.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {matter.works.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-line pt-2">
          <div className="text-ui-sm font-medium text-ink-mute">
            执行安排（{matter.works.length} 项）
          </div>
          <ul className="flex flex-col gap-1 text-ui-sm text-ink-soft">
            {matter.works.map((work) => (
              <li key={work.id} className="[overflow-wrap:anywhere]">
                · {work.title}（{howText(work)}）
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 另外挑过错的怎么处理的，或先给他看的还差哪些；平时的活没有这一块。 */
export function CheckedBlock({ text }: { readonly text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-ui-sm text-ink-mute">检查情况</span>
      <p className="text-ui-sm leading-relaxed whitespace-pre-line text-ink [overflow-wrap:anywhere]">
        {text}
      </p>
    </div>
  );
}

/** 需要用户留意、默认取舍或体验确认的提示块。 */
export function AttentionBlock({
  notes,
}: {
  readonly notes: readonly string[];
}) {
  return (
    <div className="flex flex-col gap-1 rounded-control border border-warn-line/70 bg-warn-bg/30 px-3.5 py-2.5">
      <span className="text-ui-sm font-medium text-warn-ink">
        需要你留意 / 确认
      </span>
      {notes.map((note, index) => (
        <p
          key={index}
          className="text-ui-sm leading-relaxed text-ink [overflow-wrap:anywhere]"
        >
          {note}
        </p>
      ))}
    </div>
  );
}
