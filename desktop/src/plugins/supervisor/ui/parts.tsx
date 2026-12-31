/** 界面各处共用的小块。 */
import { useCallback, useMemo, type ReactNode } from "react";
import { useStore } from "zustand";
import { MarkdownReferences } from "../../../shared/ui/MarkdownView.tsx";
import { ReferenceLink } from "../../../shared/ui/ReferenceLink.tsx";
import { UiIcon } from "../../../shared/ui/UiIcon.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { resolveIconName } from "../../../shared/ui/file-icons/fileDisplayHelpers.ts";
import { FlagIcon, FolderGlyph } from "../../../shared/ui/icons.tsx";
import { markdownPlainText } from "../../../shared/ui/markdown/plainText.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import { needsUser } from "../matters/asks.ts";
import { progressOf, statusText, type Matter } from "../matters/model.ts";
import {
  useAsking,
  useIsThinking,
  useProjects,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

export const iconClass =
  "rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink";

/** 名字夹在一句话里：英文名前后留空格，中文名不留。 */
export const withName = (before: string, name: string, after: string) =>
  [before, name, after]
    .filter(Boolean)
    .join(/^[\w(]/.test(name) || /[\w)]$/.test(name) ? " " : "");

/** Agent 写的内容在一两行的预览里去掉标记，点开再按格式显示。 */
export const MarkdownLine = ({ text }: { readonly text: string }) =>
  useMemo(() => markdownPlainText(text), [text]);

export function ProjectTag({ path }: { readonly path: string }) {
  const projects = useProjects();
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1 text-ui-sm text-ink-mute"
      {...hintTooltipProps(path)}
    >
      <FolderGlyph
        isExpanded={false}
        className="ui-icon-12 shrink-0 text-ink-mute"
      />
      <span className="min-w-0 truncate">{projects.name(path)}</span>
    </span>
  );
}

/**
 * 话里提到的事项（写成 [[名称]]）点了能打开，样子和提到文件一样。
 * 名称对不上时，about 是这句话说的那件；正在看的那件只写名称，不用再点。
 */
export function MatterReferences({
  about,
  currentId,
  children,
}: {
  readonly about?: Matter;
  readonly currentId?: string;
  readonly children: ReactNode;
}) {
  const { matters, openMatter } = useSupervisor();
  const items = useStore(matters.store, (state) => state.items);
  const resolve = useCallback(
    (name: string) => {
      const near = items.filter(
        ({ title }) => title.includes(name) || name.includes(title),
      );
      const found =
        items.find(({ title }) => title === name) ??
        about ??
        (near.length === 1 ? near[0] : undefined);
      return found && found.id !== currentId
        ? {
            icon: (
              <FlagIcon className="ui-icon-14 mx-px shrink-0 self-center" />
            ),
            hint: found.goal || found.title,
            open: () => openMatter(found.id),
          }
        : undefined;
    },
    [items, about, currentId, openMatter],
  );
  return <MarkdownReferences value={resolve}>{children}</MarkdownReferences>;
}

/** 单独列出来的文件，样子和话里提到的一样，点了在右边看。 */
export function FileReference({ path }: { readonly path: string }) {
  const { fileActions } = useSupervisor();
  const run = useRun();
  const name = basenameOf(path);
  return (
    <ReferenceLink
      icon={
        <FileDisplayIcon
          name={resolveIconName(name)}
          className="ui-icon-14 shrink-0 self-center"
        />
      }
      hint={path}
      onClick={() => void run(Promise.resolve(fileActions.open(path)))}
    >
      {name}
    </ReferenceLink>
  );
}

const ringLength = 2 * Math.PI * 6;
/** 还没开始就在等用户的也露一小截，不然亮不起来。 */
const leastLit = 0.08;

/** 一件事走到哪了：走过的一圈是做到的标准，亮起来的是在等用户。 */
export function ProgressRing({
  part,
  isLit,
  label,
}: {
  /** 0 到 1。 */
  readonly part: number;
  readonly isLit: boolean;
  readonly label: string;
}) {
  const length = Math.max(part, isLit ? leastLit : 0) * ringLength;
  return (
    <span role="img" aria-label={label} className="flex shrink-0">
      <UiIcon
        viewBox="0 0 16 16"
        fill="none"
        strokeWidth={2}
        strokeLinecap="round"
        className={`ui-icon-16 ${isLit ? "text-warn" : "text-skill-reference-lilac"}`}
      >
        <circle
          cx="8"
          cy="8"
          r="6"
          className={isLit ? "stroke-current opacity-45" : "stroke-line-strong"}
        />
        {length > 0 && (
          <circle
            cx="8"
            cy="8"
            r="6"
            transform="rotate(-90 8 8)"
            strokeDasharray={`${length} ${ringLength}`}
            className={`stroke-current ${isLit ? "" : "opacity-60"}`}
          />
        )}
      </UiIcon>
    </span>
  );
}

/** 事项现在怎么样，一句话：等什么，或几个会话在做、做到几条。 */
export function useMatterStatus(matter: Matter) {
  const isThinking = useIsThinking(matter.id);
  const asking = useAsking();
  const { done, total } = progressOf(matter);
  const isLit = needsUser(matter, asking);
  const text = statusText(matter, isThinking, asking.includes(matter.id));
  return {
    isLit,
    /** 做到几条，如 6/8；还没有标准时为空。 */
    count: total ? `${done}/${total}` : "",
    part: total ? done / total : matter.outcome === "completed" ? 1 : 0,
    text:
      total && !matter.outcome && !matter.waiting && matter.approved
        ? `${text}，已完成 ${done}/${total}`
        : text,
  };
}
