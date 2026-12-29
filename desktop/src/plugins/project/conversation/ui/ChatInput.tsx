import { ComposerAction, type ComposerPreview } from "../../../../contracts/composer/action.ts";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { composerFieldClass } from "../../../../shared/ui/inputStyles.ts";
import { observeAppearance } from "../../../../shared/ui/observeAppearance.ts";
import { DecorationErrorBoundary } from "../../../../shared/ui/ErrorBoundary.tsx";
import { HelpHint } from "../../../../shared/ui/HelpHint.tsx";
import "./composerDecoration.css";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { UiIcon } from "../../../../shared/ui/UiIcon.tsx";
import { HintSurface } from "../../../../shared/ui/controls/HintSurface.tsx";
import {
  useSessionValue,
  useRuntimeValue,
  useConversation,
} from "../../ui/bindings/conversationView.ts";
import {
  useAnnotationDraft,
  useAnnotationDraftService,
} from "../../ui/bindings/annotationDraftView.ts";
import { useProjectComposer } from "../../ui/bindings/composerView.ts";
import { useWorkspaceValue } from "../../ui/bindings/workspaceView.ts";
import { useRegisteredSnapshot } from "../../../../shared/state/useRegisteredSnapshot.ts";
import { useSessionCommands } from "./useSessionCommands.ts";
import type {
  SlashSkillCatalog,
  SlashSkillDescriptions,
  SkillsService,
} from "../../../skills/service.ts";
import { sessionAgentId } from "../../sessions/sessionDeletion.ts";
import {
  promptWithEditableSkills,
  readSkillReferences,
  skillPrompt,
  skillReferenceKey,
  withSkillReferences,
} from "../../composer/skillReferences.ts";
import type { SendOptions } from "../sessionStore.ts";
import type { EditorContext } from "../editorContext.ts";
import { useEditorSubmission } from "./useEditorSubmission.tsx";
import type { ProjectSlashEntry } from "../../ui/extension.ts";
import { ImageAttachments } from "./ImageAttachments.tsx";
import { imageLimitError } from "./imageFiles.ts";
import type { ImageDrafts, ImageDraftStorage } from "../../composer/types.ts";
import type { ContentBlock } from "../../../../contracts/agent/session.ts";
import { isSteerOutboxEntry } from "../queuedPrompt.ts";
import {
  decodeAnnotationMessage,
  encodeAnnotationMessage,
} from "../../composer/annotationMessage.ts";
import { AnnotationSummary } from "./AnnotationSummary.tsx";
import { ComposerReplyQuotes } from "./ReplyQuotes.tsx";
import { BrowserElementSummary } from "./BrowserElementSummary.tsx";
import { SkillReferenceTokens } from "./SkillReferenceTokens.tsx";
/**
 * 输入区（悬浮形态）：不贴边贴底的圆角卡片——外层 `0 16px 16px` 留白，
 * 内部 max-w-4xl 居中，surface 植面 + 圆角 16 + 投影。
 *
 * - 上行：多行文本（透明背景无边框），Enter 发送 / Shift+Enter 换行，
 *   中文输入法组词中的 Enter 不发送；常规形态的输入区靠 field-sizing 随内容
 *   自动长高，到 max-h-40（160px）封顶后转入内部滚动，不暴露原生 resize 手柄；
 *   下行左侧有「放大输入框」切换，放大态直接撑到窗口高度的 EXPANDED_HEIGHT_RATIO，
 *   Esc 先还原；
 * - ↑/↓ 输入历史：空输入或浏览态下按 ↑ 回溯已发送的 prompt（再按 ↓
 *   前进 / 回到编辑中的草稿）——终端同款手感；
 * - / 命令面板：行首 `/`（顿号 `、` 归一）弹命令面板——内置命令
 *   （clear / diagnostics / retry，选中即执行）、扩展入口（如工作流的 /sr /ar /dev
 *   打开 AAW 面板并定位向导表单）、skills（插入使用提示文本）；
 *   ↑/↓ 选择、Enter/Tab 选中、Esc 关闭；
 * - @ 提及：输入 `@` + 关键字弹多源候选（工作区文件由 Documents 提供
 *   + 会话已加载 skills），↑/↓ 选择、Enter/Tab 插入、Esc 关闭；
 *   文件插 `@相对路径` 纯文本、skill 插自然语言提示（agent 自行加载）；
 * - 预填通道：外部（再次发送 / 推荐入口）经 Project 的 composer 服务把文本
 *   送进草稿并聚焦，不自动发送；
 * - 下行（border-t 分隔）：左侧「+」skills 菜单 + 审批模式与策略切换；右侧模型标识
 *   + 上下文用量圆环 + 发送 / 停止钮。轮次相位（思考中 / 工具运行中 /
 *   生成中）不在这里——它长在对话流末尾（SessionView 的 TurnStatusRow）。
 */
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import type { ApprovalMode } from "../../types.ts";
import { useProjectPreferences } from "../../ui/preferencesView.tsx";
import { chatWidthClassOf } from "./chatWidth.ts";
import { StatusChipMenu } from "./StatusChipMenu.tsx";
import {
  ConversationDocumentContext,
  type FileCandidates,
} from "./documentView.ts";
import { FileReferenceList } from "./FileReferenceList.tsx";
import { importFileTransfer } from "./importFileTransfer.ts";
import {
  encodeFileReferenceMessage,
  readFileReferenceDraft,
  writeFileReferenceDraft,
} from "../../composer/fileReferences.ts";
import {
  canReferencePath,
  mergeFileReferences,
  parseWorkspaceFileReference,
  WORKSPACE_FILE_MIME,
} from "../../../../shared/workspaceFileReference.ts";
import {
  isAbsolutePath,
  parseRemoteProjectPath,
  pathKey,
  pathName,
} from "../../../../shared/panelPaths.ts";
import { InputStatusRight } from "./InputStatusBar.tsx";
import {
  ArrowUpIcon,
  HandIcon,
  Maximize2Icon,
  Minimize2Icon,
  ShieldAlertIcon,
  SkillIcon,
} from "../../../../shared/ui/icons.tsx";
import {
  detectMentionTrigger,
  filterMentionOptions,
  type MentionOption,
} from "./mention.ts";
import {
  buildSlashItems,
  detectSlashTrigger,
  filterSlashItems,
  replaceSlashToken,
  type SlashItem,
} from "./slash.ts";
import {
  clearDraft,
  clearSentDraft,
  readDraft,
  readDraftRecoveries,
  writeDraft,
} from "../../composer/draftStore.ts";
import { onDraftSelected } from "../../composer/runtimeDraft.ts";
import { composerScopeKey, draftScopeKey } from "../../composer/scope.ts";
import {
  projectDraftImageMigration,
  rememberDraftImageSource,
} from "../../composer/projectDraftMigration.ts";

/** 自动增长的高度上限（px）：ZCode 编辑器 max-h-40=160px，超过后转入内部滚动。 */
const MAX_HEIGHT_PX = 160;

/** 放大态的高度取窗口高度的这一比例；长提示词可一屏内看全，会话区仍留有空间。 */
const EXPANDED_HEIGHT_RATIO = 0.4;

/** 放大态至少给会话区保留的高度（px），窗口很矮时输入框相应缩小。 */
const EXPANDED_RESERVE_PX = 360;

function textareaMaxHeight(element: HTMLTextAreaElement, isExpanded: boolean) {
  if (!isExpanded) return MAX_HEIGHT_PX;
  const viewportHeight =
    element.ownerDocument.defaultView?.innerHeight ?? MAX_HEIGHT_PX;
  return Math.max(
    MAX_HEIGHT_PX,
    Math.min(
      Math.round(viewportHeight * EXPANDED_HEIGHT_RATIO),
      viewportHeight - EXPANDED_RESERVE_PX,
    ),
  );
}

/** 审批默认模式的芯片短词（完整语义在菜单项里）。 */
const approvalModeOptions: readonly { value: ApprovalMode; label: string }[] = [
  { value: "ask", label: "每次询问（弹出审批对话框）" },
  { value: "auto-allow", label: "自动放行（默认允许工具调用）" },
];

function policyLabelOf(mode: ApprovalMode): string {
  return mode === "auto-allow" ? "自动放行" : "每次询问";
}

/** 停止：ZCode 式次级钮（variant=secondary）内的实心方块（SquareIcon size-4）。 */
function StopIcon() {
  return (
    <UiIcon viewBox="0 0 24 24" fill="currentColor" className="ui-icon-16">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </UiIcon>
  );
}

function ComposerActionHint({
  label,
  shortcut,
  children,
}: {
  readonly label: string;
  /** 有快捷键时显示键帽；仅点击触发的操作不传。 */
  readonly shortcut?: string;
  readonly children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <div
      className="relative shrink-0"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      {children}
      <HintSurface
        surfaceKind="text"
        open={hovered || focused}
        className="pointer-events-none absolute bottom-full right-0 z-30 mb-0.5 flex items-center gap-2 whitespace-nowrap px-2.5 py-1 pr-1 text-ui-sm font-medium"
      >
        {label}
        {shortcut && (
          <kbd className="inline-flex h-4 items-center rounded-control bg-tooltip-tag px-1.5 font-mono text-ui-xs font-medium text-tooltip-tag-ink">
            {shortcut}
          </kbd>
        )}
      </HintSurface>
    </div>
  );
}

/** 项目会话输入框平时的提示文字。 */
export const idlePlaceholder =
  "输入消息，Enter 发送，Shift+Enter 换行，/ 命令，@ 引用";

export interface ChatInputProps {
  readonly compact?: boolean;
  readonly hideDetails?: boolean;
  /** 每次询问时，这里和平常的会话有什么不同；放在审批模式旁的问号里。 */
  readonly approvalNote?: string;
  /** 平时的提示文字。 */
  readonly placeholder?: string;
  /** 草稿归在谁名下；不给时跟着会话。 */
  readonly draftOwner?: string;
  readonly queue?: ReactNode;
  readonly composerDecoration?: (
    input: RefObject<HTMLTextAreaElement | null>,
    isRunning: boolean,
  ) => ReactNode;
  /** 卡片最上面一行（如工作流节点会话的那一条），排在排队消息上面。 */
  readonly header?: ReactNode;
  /** 放大态变化时通知外层：会话区据此让出空间（空会话的居中布局在放大时改为常规布局）。 */
  readonly onExpandedChange?: (isExpanded: boolean) => void;
  readonly fileCandidates?: FileCandidates;
  readonly fileCandidateGroups?: readonly {
    readonly project: string;
    readonly label: string;
    readonly paths: readonly string[];
  }[];
  readonly fileCandidateProjects?: readonly string[];
  readonly skillCandidates?: SkillsService["candidates"];
  readonly resolveSlashSkills?: SkillsService["resolveSlashSkills"];
  readonly skillWorkspace?: string | null;
  /** 扩展给「/」菜单的条目与这组的标题。 */
  readonly extensionEntries?: readonly ProjectSlashEntry[];
  readonly extensionGroup?: string;
  readonly openDiagnostics?: () => void;
  readonly isAgentRunning: boolean;
  /** ACP 连接建立中：输入与发送一并禁用（无会话可发）。 */
  readonly disabled?: boolean;
  readonly sendDisabled?: boolean;
  readonly onSend: (
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ) => boolean | void;
  readonly onSendWithMotion?: (
    button: HTMLButtonElement,
    send: () => boolean | void,
  ) => boolean | void;
  /** 运行中提交：消息加入队列（轮次结束后按序发出）。 */
  readonly onEnqueue: (
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ) => boolean | void;
  readonly onSteer?: (
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ) => boolean;
  readonly onCancel: () => void;
}

export function ChatInput({
  compact = false,
  hideDetails = false,
  approvalNote,
  placeholder = idlePlaceholder,
  draftOwner,
  queue,
  composerDecoration,
  header,
  onExpandedChange,
  fileCandidates,
  fileCandidateGroups,
  fileCandidateProjects,
  skillCandidates,
  resolveSlashSkills,
  skillWorkspace,
  extensionEntries,
  extensionGroup,
  openDiagnostics,
  isAgentRunning,
  disabled = false,
  sendDisabled = false,
  onSend,
  onSendWithMotion,
  onEnqueue,
  onSteer,
  onCancel,
}: ChatInputProps) {
  const isSingleLine = compact && hideDetails;
  // 放大态只在本次挂载期间有效，不持久化。
  const [isExpanded, setIsExpanded] = useState(false);
  const setExpanded = (value: boolean) => {
    setIsExpanded(value);
    onExpandedChange?.(value);
  };
  const [locked, setLocked] = useState(false);
  const [preview, setPreview] = useState<ComposerPreview | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const followPreview = useRef(true);
  useLayoutEffect(() => {
    const view = previewRef.current;
    if (!view) { followPreview.current = true; return; }
    if (followPreview.current) {
      const cursor = view.querySelector("span");
      if (cursor) view.scrollTop = cursor.offsetTop + cursor.offsetHeight - view.clientHeight;
    }
  }, [preview]);
  const [draft, setDraft] = useState("");
  const [fileDragMode, setFileDragMode] = useState<"fusion" | "native" | null>(null);
  const supportsSteer =
    useSessionValue((state) => state.supportsSteer) && !!onSteer;
  const steerAgentId = useSessionValue((state) => state.steerAgentId);
  const steerPhase = useSessionValue((state) => state.steerPhase);
  const awaitingUser = useSessionValue((state) => state.isAwaitingUser);
  const { clear, retryLastPrompt, removeQueuedPromptById, retryQueueSave, setHandoff } =
    useSessionCommands();
  const queuedPrompts = useSessionValue((state) => state.queuedPrompts);
  const activeSteerIds = useSessionValue((state) => state.activeSteerIds);
  const queueSaveError = useSessionValue((state) => state.queueSaveError);
  const isConnecting = useSessionValue((state) => state.isConnecting);
  const foregroundSession = useConversation()?.session;
  const composer = useProjectComposer();
  const promptHistory = composer?.history;
  const imageStorage = composer?.imageDrafts;
  const supportsImages = useSessionValue((state) => state.supportsImages);
  const [imagesByScope, setImagesByScope] = useState<ImageDrafts>({});
  const [imageSaveFailed, setImageSaveFailed] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [transferKind, setTransferKind] = useState<"reference" | "attachment" | null>(null);
  const [loadedStorage, setLoadedStorage] = useState<ImageDraftStorage>();
  const imagesLoaded = !imageStorage || loadedStorage === imageStorage;
  const importedSnapshot = useRef<ImageDrafts | undefined>(undefined);
  const imagesRef = useRef<ImageDrafts>({});
  useEffect(() => {
    if (!imageStorage) return;
    const release = imageStorage.acquireEditor?.();
    let alive = true;
    imagesRef.current = {};
    void imageStorage
      .load()
      .then((saved) => {
        if (!alive) return;
        const combined = { ...saved };
        for (const [scope, pending] of Object.entries(imagesRef.current)) {
          combined[scope] = [...(saved[scope] ?? []), ...pending];
        }
        imagesRef.current = combined;
        setImagesByScope(combined);
        setLoadedStorage(imageStorage);
      })
      .catch(() => {
        if (alive) setAttachmentError("图片草稿读取失败，请重试");
      });
    return () => {
      alive = false;
      release?.();
    };
  }, [imageStorage]);
  useEffect(() => {
    if (!imageStorage || !imagesLoaded) return;
    imagesRef.current = imagesByScope;
    if (imagesByScope === importedSnapshot.current) return;
    void imageStorage.save(imagesByScope).then(
      () => setImageSaveFailed(false),
      () => setImageSaveFailed(true),
    );
  }, [imagesByScope, imagesLoaded, imageStorage]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const slashCaretRef = useRef<number | null>(null);
  const skillRailRef = useRef<HTMLDivElement | null>(null);
  // 发送对象（ADR 039）：「/」里选中的扩展条目，带着它发送时内容交给扩展。
  const [sendTarget, setSendTarget] = useState<SlashItem | null>(null);
  const [targetBusy, setTargetBusy] = useState(false);
  const previousSessionIdRef = useRef<string | null>(null);
  const extensionEntriesRef = useRef(extensionEntries);
  useEffect(() => {
    extensionEntriesRef.current = extensionEntries;
  }, [extensionEntries]);
  const [skillRailWidth, setSkillRailWidth] = useState(0);
  const turnState = useSessionValue((state) => state.turnState);
  const agentKey = useSessionValue((state) => state.agentKey);
  const sessionAgent = agentKey === undefined ? null : sessionAgentId(agentKey);
  const slashSkills = useMemo(
    () => (sessionAgent ? resolveSlashSkills?.(sessionAgent) : undefined),
    [resolveSlashSkills, sessionAgent],
  );
  const usesSkillReferences = slashSkills !== undefined;
  const {
    text: draftText,
    references: skillReferences,
    files: fileReferences,
  } = useMemo(() => {
    const parsed = readFileReferenceDraft(draft);
    return { ...readSkillReferences(parsed.text), files: parsed.files };
  }, [draft]);
  const hasSkillReferences = skillReferences.length > 0 || sendTarget !== null;
  // 引用浮在首行，文本域只缩进首行，后续行仍使用完整宽度。
  useLayoutEffect(() => {
    const rail = skillRailRef.current;
    if (!hasSkillReferences || !rail) return;
    const measure = () => setSkillRailWidth(rail.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [hasSkillReferences, hideDetails]);
  const activeSessionId = useSessionValue((state) => state.activeSessionId);
  // 审批默认模式（ask / auto-allow）：客户端对权限请求的缺省应答策略，
  // 即时切换（与设置页同一字段）；「自动拒绝」已下线（误触后全拒，危险）
  const {
    preferences,
    values: { approvalMode: approvalPolicy, chatWidth, interactionByAgent },
  } = useProjectPreferences();
  // 输入卡宽度与消息流同档（对齐）
  const widthClass = chatWidthClassOf(chatWidth);
  const activePath = useWorkspaceValue((state) => state.activePath);

  // ---- 草稿 / 输入历史的持久化（见 draftStore / promptHistory 文件头）----
  // 历史 ↑/↓ 按（工作区 × 会话）分档；草稿按（工作区 × 会话）分档：
  // 切走时先把当前草稿落回旧 scope，再载入新 scope 的存稿
  const draftKey =
    activePath === null
      ? null
      : composerScopeKey(activePath, activeSessionId, agentKey, draftOwner);
  const imageScope = draftKey ?? "unbound";
  const draftTarget = useMemo(() => ({key:draftKey, prefix:""}), [draftKey]);
  const previousTarget = useRef(draftTarget);
  const draftKeyRef = useRef<string | null>(null);
  const agentInteraction = steerAgentId
    ? interactionByAgent[steerAgentId]
    : undefined;
  const handoff = useSessionValue((state) => state.handoff ?? null);
  // 交接中（ADR 039）也按「Agent 在忙」处理：再发的内容排队，等扩展接手后的这一轮结束再发。
  const running = isAgentRunning || !!steerPhase || handoff !== null;
  const steering =
    running && supportsSteer && agentInteraction?.mode === "steer";
  const steerDisabled =
    steering && (awaitingUser || (turnState !== "running" && !steerPhase));
  const images =
    imageStorage && imagesLoaded ? (imagesByScope[imageScope] ?? []) : [];
  const hasUnsupportedImages =
    images.length > 0 && !supportsImages && !sendDisabled;
  const fileContext = useContext(ConversationDocumentContext);
  const clipboard = fileContext?.fileReferences?.fileClipboard;
  const transferPending = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const transferToast = (message: string) => {
    if (fileContext?.showToast)
      fileContext.showToast({
        message,
        variant: "warn",
        dedupeKey: "composer-file-transfer",
      });
    else setAttachmentError(message);
  };
  async function addTransfer(
    input: Pick<
      Parameters<typeof importFileTransfer>[0],
      "references" | "paths" | "files"
    >,
    asReference = false,
  ) {
    if (disabled || transferPending.current || !imagesLoaded) return;
    const scope = imageScope;
    transferPending.current = true;
    setTransferKind(asReference ? "reference" : "attachment");
    const imported = (async () => {
      const result = await importFileTransfer({
        ...input,
        project: activePath,
        documents: fileContext?.fileReferences,
        images: imagesRef.current[scope] ?? [],
        canPreviewImages: !asReference && !!imageStorage && !!supportsImages,
      });
      if (result.references.length) {
        const merge = (current: string) => {
          const draft = readFileReferenceDraft(current);
          return writeFileReferenceDraft(
            draft.text,
            mergeFileReferences([...draft.files, ...result.references]),
          );
        };
        if (draftKeyRef.current === draftKey) setDraft(merge);
        else if (draftKey) writeDraft(draftKey, merge(readDraft(draftKey)));
      }
      if (result.images.length) {
        const next = {
          ...imagesRef.current,
          [scope]: [...(imagesRef.current[scope] ?? []), ...result.images],
        };
        imagesRef.current = next;
        importedSnapshot.current = next;
        setImagesByScope(next);
        try {
          await imageStorage?.save(next);
          setImageSaveFailed(false);
        } catch {
          setImageSaveFailed(true);
        }
      }
      if (result.failures.size) {
        const added = result.references.length + result.images.length;
        const reasons = [...result.failures]
          .map(([reason, count]) =>
            added || count > 1 ? `${count} 项未添加（${reason}）` : reason,
          )
          .join("，");
        transferToast(added ? `已添加 ${added} 项，${reasons}` : reasons);
      } else setAttachmentError(null);
    })();
    imageStorage?.trackImport?.(imported);
    try {
      await imported;
    } catch {
      transferToast("无法添加文件，请重试");
    } finally {
      transferPending.current = false;
      setTransferKind(null);
    }
  }
  const dropAtComposer = useEffectEvent(
    ({
      paths,
      x,
      y,
    }: {
      readonly paths: readonly string[];
      readonly x: number;
      readonly y: number;
    }) => {
      const card = cardRef.current;
      if (card?.contains(document.elementFromPoint(x, y)))
        void addTransfer({ paths });
    },
  );
  useEffect(() => {
    let active = true;
    let stop: (() => void) | undefined;
    void clipboard
      ?.listenDrop(dropAtComposer)
      .then((release) => {
        if (active) stop = release;
        else release();
      })
      .catch(() => {});
    return () => {
      active = false;
      stop?.();
    };
  }, [clipboard]);
  const annotationDrafts = useAnnotationDraftService();
  const annotationDraft = useAnnotationDraft(annotationDrafts, draftKey);
  const annotationError = useRegisteredSnapshot(
    annotationDrafts,
    (state) => state?.error ?? null,
  );
  const hasContent =
    draft.trim().length > 0 ||
    annotationDraft.annotations.length > 0 ||
    annotationDraft.browserElements.length > 0 ||
    annotationDraft.quotes.length > 0 ||
    images.length > 0;
  const sendBlocked = locked || disabled || sendDisabled || steerDisabled || !hasContent || hasUnsupportedImages;
  const editorSubmission = useEditorSubmission({
    documents: fileContext?.fileReferences,
    project: activePath,
    agentKey,
    sessionId: activeSessionId,
    scope: draftKey,
    files: fileReferences,
    annotations: annotationDraft.annotations,
    draft,
    attachments: imagesByScope,
    annotationDraft,
    running,
    hideDetails,
    blocked: sendBlocked || transferKind !== null || !imagesLoaded || targetBusy,
    extension: sendTarget,
    report: setAttachmentError,
  });
  const draftTextRef = useRef("");
  // 草稿镜像（渲染外维护）：scope 切换 effect 落旧盘时取最新草稿。
  // 声明在切换 effect 之前——同一 commit 内先镜像后切换，读到的总是新值
  useEffect(() => {
    draftTextRef.current = draft;
  }, [draft]);
  useEffect(() => onDraftSelected(({ text, images }) => {
    const key = draftKeyRef.current;
    if (key && Object.hasOwn(text, key)) {
      draftTextRef.current = readDraft(key);
      setDraft(draftTextRef.current);
    }
    if (Object.keys(images).length) {
      const next = { ...imagesRef.current, ...images };
      imagesRef.current = importedSnapshot.current = next;
      setImagesByScope(next);
    }
  }), []);
  // 写穿透：草稿一变即落盘（含预填通道送进来的文本）
  useEffect(() => {
    if (draftKeyRef.current !== null) {
      writeDraft(draftKeyRef.current, draft);
    }
  }, [draft]);
  useEffect(() => {
    promptHistory?.setScope(activePath, activeSessionId ?? "__new__", agentKey);
  }, [activePath, activeSessionId, agentKey, promptHistory]);

  // @ 提及：触发态（query + 选中下标）+ 当前工作区的文件清单
  const [mention, setMention] = useState<{
    readonly query: string;
    readonly index: number;
  } | null>(null);
  // / 命令面板：行首触发，目录 = 内置命令 + 扩展入口 + skills
  const [slash, setSlash] = useState<{
    readonly query: string;
    readonly index: number;
  } | null>(null);
  const slashOpen = slash !== null;
  // 在草稿提交后立即恢复光标，避免下一帧把已开始输入的光标移回旧位置。
  useLayoutEffect(() => {
    const caret = slashCaretRef.current;
    if (caret === null || slashOpen) return;
    slashCaretRef.current = null;
    const textarea = textareaRef.current;
    textarea?.focus();
    textarea?.setSelectionRange(caret, caret);
  }, [draftText, slashOpen]);
  const listSlashCatalog = slashSkills?.listCatalog;
  const listSlashSkills = listSlashCatalog ?? slashSkills?.listDescriptions;
  const slashWorkspace =
    skillWorkspace === undefined ? activePath : skillWorkspace;
  const slashRequest = useMemo(
    () =>
      slashOpen && listSlashSkills
        ? { list: listSlashSkills, project: slashWorkspace }
        : null,
    [listSlashSkills, slashOpen, slashWorkspace],
  );
  const [slashResult, setSlashResult] = useState<{
    request: NonNullable<typeof slashRequest>;
    catalog: SlashSkillCatalog | SlashSkillDescriptions | null;
  }>();
  const loadedSkills =
    slashResult?.request === slashRequest ? slashResult.catalog : undefined;
  const slashCatalog =
    loadedSkills && "skills" in loadedSkills ? loadedSkills : undefined;
  const descriptions =
    loadedSkills && "descriptions" in loadedSkills
      ? loadedSkills.descriptions
      : undefined;
  const isCatalogPending =
    !!listSlashCatalog && !!slashRequest && !slashCatalog;
  useEffect(() => {
    if (!slashRequest) return;
    let current = true;
    void slashRequest.list(slashRequest.project).then(
      (catalog) => {
        if (current) setSlashResult({ request: slashRequest, catalog });
      },
      () => {
        if (current) setSlashResult({ request: slashRequest, catalog: null });
      },
    );
    return () => {
      current = false;
    };
  }, [slashRequest]);
  // Agent 适配器提供归一化的技能名称和调用方式。
  const runtimeSkillNames = useRuntimeValue(
    (state) => state.runtime.skillNames,
  );
  const agentCommands = useRuntimeValue((state) => state.availableCommands);
  const skillInvocations = useRuntimeValue(
    (state) => state.runtime.skillInvocations,
  );
  const skillNames = useMemo(
    () => skillCandidates?.(runtimeSkillNames, skillInvocations) ?? [],
    [skillCandidates, runtimeSkillNames, skillInvocations],
  );
  const [files, setFiles] = useState<{
    readonly owner: FileCandidates;
    readonly project: string;
    readonly paths: readonly string[];
    readonly projects?: readonly string[];
    readonly groups?: ChatInputProps["fileCandidateGroups"];
  }>();
  if (files && files.owner !== fileCandidates) setFiles(undefined);
  const filesReady =
    files?.owner === fileCandidates &&
    files?.project === activePath &&
    files?.projects === fileCandidateProjects;
  const mentioning = mention !== null;
  useEffect(() => {
    if (
      !mentioning ||
      !fileCandidates ||
      !activePath ||
      filesReady ||
      fileCandidateGroups
    )
      return;
    let current = true;
    if (fileCandidateProjects?.length) {
      void Promise.all(
        fileCandidateProjects.map(async (project) => ({
          project,
          label: pathName(project),
          paths: await fileCandidates.listWorkspaceFiles(project),
        })),
      )
        .then((groups) => {
          if (current && fileCandidates.isActive())
            setFiles({
              owner: fileCandidates,
              project: activePath,
              paths: [],
              projects: fileCandidateProjects,
              groups,
            });
        })
        .catch(() => {
          if (current)
            setFiles({
              owner: fileCandidates,
              project: activePath,
              paths: [],
              projects: fileCandidateProjects,
            });
        });
    } else {
      void fileCandidates.listWorkspaceFiles(activePath).then((paths) => {
        if (current && fileCandidates.isActive())
          setFiles({ owner: fileCandidates, project: activePath, paths });
      });
    }
    return () => {
      current = false;
    };
  }, [
    activePath,
    fileCandidates,
    fileCandidateGroups,
    fileCandidateProjects,
    filesReady,
    mentioning,
  ]);

  // 输入历史浏览（命令式索引，不进渲染态）
  const historyIndexRef = useRef<number | null>(null);
  const historyDraftRef = useRef("");

  // 草稿 scope 切换（工作区 × 会话变化）：旧 scope 先落盘，新 scope 载入存稿
  useEffect(() => {
    const formerTarget = previousTarget.current;
    previousTarget.current = draftTarget;
    const previousKey = draftKeyRef.current;
    draftKeyRef.current = draftKey;
    // 发送对象属于这一份草稿：换了会话就不带过去；新会话刚建好（草稿从「新会话」
    // 迁到它自己名下）时还是同一份草稿，留着。
    if (previousKey !== draftKey && previousSessionIdRef.current !== null) setSendTarget(null);
    previousSessionIdRef.current = activeSessionId;
    if (draftKey === null) {
      return;
    }
    if (previousKey === draftKey) {
      if (!draftTextRef.current && readDraft(draftKey))
        setDraft(readDraft(draftKey));
      return;
    }
    // 以前跟着会话存的那份，第一次打开时搬到它名下。
    if (draftOwner !== undefined && activePath !== null)
      annotationDrafts?.prepareLegacyDraft(
        draftKey,
        draftScopeKey(activePath, activeSessionId, agentKey),
      );
    if (
      previousKey !== null &&
      annotationDrafts?.consumeMigration(previousKey, draftKey)
    ) {
      formerTarget.key = draftKey;
      const existing = readDraft(draftKey);
      formerTarget.prefix = existing ? existing + (draftTextRef.current ? "\n\n" : "") : "";
      const nextText = [existing, draftTextRef.current]
        .filter(Boolean)
        .join("\n\n");
      writeDraft(draftKey, nextText);
      clearDraft(previousKey);
      if (activeSessionId !== null)
        rememberDraftImageSource(draftKey, previousKey);
      setDraft(nextText);
    } else {
      if (previousKey !== null) writeDraft(previousKey, draftTextRef.current);
      setDraft(readDraft(draftKey));
    }
    if (draftKey.endsWith("/__new__"))
      annotationDrafts?.consumeMigration(draftKey, "");
    historyIndexRef.current = null;
  }, [draftKey, draftOwner, activePath, activeSessionId, agentKey, annotationDrafts, draftTarget]);

  useEffect(() => {
    if (!annotationDrafts || !imageStorage || !imagesLoaded || !draftKey)
      return;
    const migration = projectDraftImageMigration(draftKey, imagesRef.current);
    if (!migration) return;
    imagesRef.current = migration.images;
    setImagesByScope(migration.images);
    void imageStorage
      .save(migration.images)
      .then(() => annotationDrafts.finishLegacyDraft(draftKey, migration.from))
      .catch(() =>
        setAttachmentError("图片草稿迁移失败，旧附件已保留，请重试"),
      );
  }, [
    draftKey,
    imagesLoaded,
    activeSessionId,
    agentKey,
    annotationDrafts,
    imageStorage,
  ]);

  // Project 的预填通道：外部送来的文本落进草稿并聚焦
  useEffect(() => {
    return composer?.subscribePrefill((text, attachments, options) => {
      // 被别的页面盖住（隐藏）的输入框不接，归正在显示的那个
      if (textareaRef.current?.readOnly || textareaRef.current?.closest("[hidden]")) return false;
      const attachmentScope = draftKeyRef.current ?? "unbound";
      const target = options?.target
        ? extensionEntriesRef.current?.find((entry) => entry.id === options.target && entry.submit)
        : undefined;
      if (options?.target && !target) return false;
      if (
        options?.ifEmpty &&
        (draftTextRef.current.trim() ||
          !imagesLoaded ||
          (imagesRef.current[attachmentScope]?.length ?? 0) > 0 ||
          (annotationDrafts?.getState().drafts[attachmentScope]?.annotations
            .length ?? 0) > 0 ||
          (annotationDrafts?.getState().drafts[attachmentScope]?.quotes
            .length ?? 0) > 0)
      )
        return false;
      const imagesToAdd = attachments
        .filter((block) => block.type === "image")
        .map((block, index) => ({ name: `图片 ${index + 1}`, block }));
      const combined = [
        ...(imagesRef.current[attachmentScope] ?? []),
        ...imagesToAdd,
      ];
      if (imagesToAdd.length) {
        const error = imageLimitError(combined);
        if (error) {
          setAttachmentError(`${error}，请先整理当前附件再取回`);
          return false;
        }
      }
      const parsed = decodeAnnotationMessage(text);
      const scope = draftKeyRef.current;
      if (
        parsed &&
        scope &&
        (parsed.annotations.length ||
          parsed.browserElements.length ||
          parsed.quotes.length)
      ) {
        const store = annotationDrafts;
        if (!store) return false;
        store.ensure(scope);
        const draft = store.getState().drafts[scope];
        const existing = draft?.annotations ?? [];
        if (
          !store.put(scope, [
            ...existing,
            ...parsed.annotations.filter(
              (a) => !existing.some((b) => b.id === a.id),
            ),
          ])
        )
          return false;
        const existingElements = draft?.browserElements ?? [];
        if (
          !store.putBrowserElements(scope, [
            ...existingElements,
            ...parsed.browserElements.filter(
              (element) =>
                !existingElements.some(
                  (existing) => existing.referenceId === element.referenceId,
                ),
            ),
          ])
        )
          return false;
        const existingQuotes = draft?.quotes ?? [];
        if (
          !store.putQuotes(scope, [
            ...existingQuotes,
            ...parsed.quotes.filter(
              (quote) =>
                !existingQuotes.some((existing) => existing.id === quote.id),
            ),
          ])
        )
          return false;
      }
      if (imagesToAdd.length) {
        const next = { ...imagesRef.current, [attachmentScope]: combined };
        imagesRef.current = next;
        setImagesByScope(next);
      }
      if (target) {
        setSendTarget({ ...target, group: "", kind: "action" });
        setAttachmentError(null);
      }
      setDraft((current) =>
        [
          current,
          writeFileReferenceDraft(parsed?.text ?? text, parsed?.files ?? []),
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
      requestAnimationFrame(() => {
        const element = textareaRef.current;
        if (element !== null) {
          element.focus();
          const end = element.value.length;
          element.setSelectionRange(end, end);
        }
      });
      return true;
    });
  }, [annotationDrafts, composer, imagesLoaded]);

  // An older client may have saved an outbox entry into the draft before leaving the queue.
  useEffect(() => {
    if (!draftKey || isConnecting || !queuedPrompts.length) return;
    const recovered = new Set(
      readDraftRecoveries(draftKey).map(({ id }) => id),
    );
    for (const item of queuedPrompts) {
      if (
        isSteerOutboxEntry(item) &&
        item.id &&
        recovered.has(item.id) &&
        !activeSteerIds?.includes(item.id)
      )
        removeQueuedPromptById(item.id);
    }
  }, [
    activeSteerIds,
    draftKey,
    isConnecting,
    queuedPrompts,
    removeQueuedPromptById,
  ]);

  // 高度：常规形态靠样式 field-sizing 随内容自动长高（max-h-40 封顶后转入内部滚动），
  // 不用脚本测量，避免行高取整带来的抖动；悬浮形态按内容测到 MAX_HEIGHT_PX 封顶；
  // 放大态直接撑到 textareaMaxHeight，与内容多少无关。
  const isScriptSized = compact || isExpanded;
  const resizeTextarea = useCallback(() => {
    const element = textareaRef.current;
    if (element === null) {
      return;
    }
    if (isSingleLine || !isScriptSized) {
      element.style.removeProperty("height");
      return;
    }
    element.style.height = "0px";
    element.style.height = `${isExpanded ? textareaMaxHeight(element, true) : Math.min(element.scrollHeight, MAX_HEIGHT_PX)}px`;
    if (skillRailRef.current) {
      skillRailRef.current.style.visibility =
        element.scrollTop > 0 ? "hidden" : "";
    }
  }, [isScriptSized, isSingleLine, isExpanded]);

  useEffect(() => {
    resizeTextarea();
  }, [resizeTextarea, draftText, hasSkillReferences, skillRailWidth]);

  useEffect(() => {
    const element = textareaRef.current;
    if (element === null || isSingleLine || !isScriptSized) return;
    return observeAppearance(
      element.ownerDocument.documentElement,
      ({ fontChanged }) => {
        if (fontChanged) resizeTextarea();
      },
    );
  }, [isScriptSized, isSingleLine, resizeTextarea]);

  // 放大态的高度随窗口高度变化，窗口缩放时重算。
  useEffect(() => {
    const view = textareaRef.current?.ownerDocument.defaultView;
    if (!isExpanded || view === undefined || view === null) return;
    view.addEventListener("resize", resizeTextarea);
    return () => view.removeEventListener("resize", resizeTextarea);
  }, [isExpanded, resizeTextarea]);

  const mentionOptions = useMemo(() => {
    if (mention === null) {
      return [];
    }
    const groups =
      fileCandidateGroups ?? (filesReady ? files?.groups : undefined);
    if (groups) {
      const labelCounts = new Map<string, number>();
      for (const { label } of groups)
        labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
      return [
        ...groups.flatMap(({ project, label, paths }) =>
          filterMentionOptions(paths, [], mention.query).map((option) => ({
            ...option,
            project,
            group:
              labelCounts.get(label) === 1 ? label : `${label} · ${project}`,
            insert:
              project === activePath
                ? option.insert
                : `@${(parseRemoteProjectPath(project)?.remotePath ?? project).replace(/[\\/]+$/, "")}/${option.label} `,
          })),
        ),
        ...filterMentionOptions(
          [],
          skillNames,
          mention.query,
          skillInvocations,
        ),
      ];
    }
    return filterMentionOptions(
      filesReady ? (files?.paths ?? []) : [],
      skillNames,
      mention.query,
      skillInvocations,
    );
  }, [
    activePath,
    mention,
    files,
    filesReady,
    fileCandidateGroups,
    skillNames,
    skillInvocations,
  ]);

  const slashOptions = useMemo(
    () =>
      slash === null
        ? []
        : filterSlashItems(
            buildSlashItems(
              isCatalogPending ? [] : skillNames,
              isCatalogPending ? [] : agentCommands,
              skillInvocations,
              extensionEntries,
              extensionGroup,
              slashCatalog,
              usesSkillReferences,
              descriptions,
            ).filter(
              (item) => item.actionId !== "diagnostics" || openDiagnostics,
            ),
            slash.query,
            !!listSlashCatalog,
          ),
    [
      slash,
      isCatalogPending,
      listSlashCatalog,
      slashCatalog,
      descriptions,
      usesSkillReferences,
      skillNames,
      agentCommands,
      skillInvocations,
      extensionEntries,
      extensionGroup,
      openDiagnostics,
    ],
  );

  /** 面板渲染行：分组变化处带一行组头（与前一项比较，无渲染中可变量）。 */
  const slashRows = useMemo(
    () =>
      slashOptions.map((item, index) => ({
        key: item.id,
        header:
          index === 0 || slashOptions[index - 1]?.group !== item.group
            ? item.group
            : null,
        item,
        index,
      })),
    [slashOptions],
  );

  // 键盘导航时选中项跟随滚动（长列表里 ↓ 到视口外时拉回可见）
  useEffect(() => {
    if (slash === null) {
      return;
    }
    document
      .querySelector('[aria-label="命令面板"] [aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [slash]);

  useEffect(() => {
    if (mention === null) {
      return;
    }
    document
      .querySelector('[aria-label="提及候选"] [aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [mention]);

  const mentionRows = useMemo(
    () =>
      mentionOptions.map((option, index) => ({
        key: `${option.kind}:${option.project ?? ""}:${option.label}`,
        header:
          index === 0 ||
          mentionOptions[index - 1]?.kind !== option.kind ||
          mentionOptions[index - 1]?.project !== option.project
            ? option.kind === "file"
              ? (option.group ?? "文件")
              : "Skills"
            : null,
        option,
        index,
      })),
    [mentionOptions],
  );

  /** slash 动作执行（选中即做的 UI 行为，不进消息流）。 */
  const runSlashAction = (
    actionId: NonNullable<SlashItem["actionId"]>,
  ): void => {
    if (actionId === "clear") {
      clear();
    } else if (actionId === "diagnostics") {
      openDiagnostics?.();
    } else if (actionId === "retry") {
      retryLastPrompt();
    }
  };

  /** 选中 slash 条目：action 类移除 /token 并执行；insert 类替换为插入文本。 */
  const selectSlashItem = (item: SlashItem): void => {
    const element = textareaRef.current;
    const caret = element?.selectionStart ?? draftText.length;
    const query = slash?.query ?? "";
    const replacement =
      item.kind === "insert" && !item.skillReference
        ? `${item.insertText ?? ""} `
        : "";
    const result = replaceSlashToken(draftText, caret, query, replacement);
    if (item.submit) {
      setSendTarget(item);
      setAttachmentError(null);
    }
    const reference = item.skillReference;
    const references =
      reference &&
      !skillReferences.some(
        (item) => skillReferenceKey(item) === skillReferenceKey(reference),
      )
        ? [...skillReferences, reference]
        : skillReferences;
    slashCaretRef.current = result.caret;
    setDraft(
      writeFileReferenceDraft(
        withSkillReferences(result.text, references),
        fileReferences,
      ),
    );
    setSlash(null);
    if (item.kind === "action" && !item.submit) {
      if (item.actionId) runSlashAction(item.actionId);
      else item.run?.();
    }
  };

  /** 选中 @ 候选：文件插 `@路径`，skill 插自然语言提示（agent 自行加载）。 */
  const insertMention = (option: MentionOption): void => {
    const element = textareaRef.current;
    const token = mention?.query ?? "";
    const caret = element?.selectionStart ?? draftText.length;
    // @ 起点在 caret - token.length - 1；校验仍是 @（ IME/粘贴等边缘）
    const atIndex = caret - token.length - 1;
    const insert = option.insert;
    let nextText: string;
    let caretAfter: number;
    if (atIndex < 0 || draftText[atIndex] !== "@") {
      nextText = `${draftText}${draftText.length > 0 ? " " : ""}${insert}`;
      caretAfter = nextText.length;
    } else {
      nextText = `${draftText.slice(0, atIndex)}${insert}${draftText.slice(caret)}`;
      caretAfter = atIndex + insert.length;
    }
    setDraft(
      writeFileReferenceDraft(
        withSkillReferences(nextText, skillReferences),
        fileReferences,
      ),
    );
    setMention(null);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (node !== null) {
        node.focus();
        node.setSelectionRange(caretAfter, caretAfter);
      }
    });
  };

  /**
   * 带着发送对象发送（ADR 039）：和平常发消息一样，那句话立刻显示在信息流里（交接中），
   * 输入框清空、照常可用；扩展接手后收起，失败时那句话和标签回到输入框并显示原因。
   */
  const submitToTarget = (target: SlashItem): void => {
    const text = draftText.trim();
    if (!target.submit || targetBusy || disabled || text === "") return;
    if (images.length || fileReferences.length) {
      setAttachmentError(
        `「${target.label}」只接收文字，可以用 @ 在正文中引用文件`,
      );
      return;
    }
    if (activePath === null || agentKey === undefined || activeSessionId === null) {
      setAttachmentError("会话还在准备，稍等再发送");
      return;
    }
    const scope = draftKeyRef.current;
    setTargetBusy(true);
    setAttachmentError(null);
    if (scope !== null) clearSentDraft(scope);
    setDraft("");
    setSendTarget(null);
    setSlash(null);
    setMention(null);
    setHandoff({ text, label: target.pendingLabel ?? "正在处理…" });
    target
      .submit({ session: { workspacePath: activePath, agentKey, sessionId: activeSessionId }, text })
      .then(() => setHandoff(null))
      .catch((cause: unknown) => {
        setHandoff(null);
        if (draftKeyRef.current !== scope) return;
        setDraft((current) => (current.trim() ? `${text}\n\n${current}` : text));
        setSendTarget(target);
        setAttachmentError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setTargetBusy(false));
  };

  // 排队模式下 Ctrl/⌘+Enter 只把当前这一条改为立即发送（停止当前轮后优先发出）；
  // 引导流程接不了手时，照常加入队列。
  const sendNowReady =
    running &&
    !steering &&
    supportsSteer === true &&
    !handoff &&
    !steerPhase &&
    !activeSteerIds?.length &&
    !awaitingUser &&
    turnState === "running";
  const submit = (sendNow = false): void => {
    editorSubmission.submit((context) => dispatchInput(sendNow, context));
  };
  const dispatchInput = (sendNow: boolean, editorContext?: EditorContext): void => {
    if (locked || steerDisabled) return;
    if (sendTarget) {
      submitToTarget(sendTarget);
      return;
    }
    const message = skillPrompt(draftText, skillReferences);
    if (
      !hasContent ||
      disabled ||
      sendDisabled ||
      transferKind !== null ||
      !imagesLoaded
    ) {
      return;
    }
    if (imageLimitError(images)) {
      setAttachmentError(imageLimitError(images));
      return;
    }
    if (images.length && !supportsImages) {
      setAttachmentError(
        isAgentRunning
          ? "请等待当前轮次结束后发送图片"
          : "当前 Agent 未声明图片输入能力",
      );
      return;
    }
    if (
      fileReferences.some(
        (file) => !activePath || !canReferencePath(activePath, file.path),
      )
    ) {
      transferToast("存在当前会话无法访问的文件引用，请先移除");
      return;
    }
    const prompt = encodeFileReferenceMessage(
      encodeAnnotationMessage(
        message.text,
        annotationDraft.annotations,
        annotationDraft.browserElements,
        annotationDraft.quotes,
      ),
      fileReferences,
    );
    const submittedScope = draftKeyRef.current;
    if (
      annotationDrafts &&
      (annotationDraft.annotations.length ||
        annotationDraft.browserElements.length ||
        annotationDraft.quotes.length ||
        fileReferences.length) &&
      (!submittedScope || !annotationDrafts.submit(submittedScope, prompt))
    )
      return;
    const rejected = () => {
      annotationDrafts?.rejectSubmission(submittedScope, prompt);
    };
    let accepted: boolean | void;
    try {
      const dispatch = running
        ? (sendNow && sendNowReady) || steering
          ? onSteer
          : onEnqueue
        : onSend;
      const attachments = images.length
        ? images.map((image) => image.block)
        : undefined;
      // 立即发送和按钮入口一样，作为独立的一轮发出，不标「补充」。
      const sendNowOption =
        running && sendNow && sendNowReady
          ? { sendNow: true as const }
          : undefined;
      const send = () =>
        message.skillReferences.length || sendNowOption || editorContext
          ? dispatch(prompt, attachments, {
              ...(editorContext ? { editorContext } : {}),
              ...(message.skillReferences.length
                ? { skillReferences: message.skillReferences }
                : {}),
              ...sendNowOption,
            })
          : attachments
            ? dispatch(prompt, attachments)
            : dispatch(prompt);
      const button = sendButtonRef.current;
      accepted =
        button && !running && onSendWithMotion && message.text.trim()
          ? onSendWithMotion(button, send)
          : send();
    } catch {
      rejected();
      return;
    }
    if (accepted === false) {
      rejected();
      return;
    }
    const sentSessionId = foregroundSession?.getState().activeSessionId ?? null;
    editorSubmission.accepted();
    promptHistory?.setScope(activePath, sentSessionId ?? "__new__", agentKey);
    if (sentSessionId !== null || activePath === null) {
      promptHistory?.record(
        writeFileReferenceDraft(
          promptWithEditableSkills(message.text, message.skillReferences),
          fileReferences,
        ),
      );
    }
    historyIndexRef.current = null;
    // 发送/入队即清存稿（写穿透会因 setDraft("") 再补一次删键，这里先删是保序）
    if (draftKeyRef.current !== null) {
      clearSentDraft(draftKeyRef.current);
    }
    setImagesByScope((current) => ({ ...current, [imageScope]: [] }));
    setAttachmentError(null);
    setDraft("");
    setMention(null);
    setSlash(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // 输入法组词中的按键一律放行给 IME（导航键也不抢）
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (
      event.key === "Backspace" &&
      event.currentTarget.selectionStart === 0 &&
      event.currentTarget.selectionEnd === 0 &&
      skillReferences.length
    ) {
      event.preventDefault();
      setDraft(
        writeFileReferenceDraft(
          withSkillReferences(draftText, skillReferences.slice(0, -1)),
          fileReferences,
        ),
      );
      return;
    }
    if (
      event.key === "Backspace" &&
      event.currentTarget.selectionStart === 0 &&
      event.currentTarget.selectionEnd === 0 &&
      sendTarget
    ) {
      event.preventDefault();
      setSendTarget(null);
      setAttachmentError(null);
      return;
    }
    // slash 命令面板开着的导航优先
    if (slash !== null) {
      if (slashOptions.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setSlash((current) =>
            current === null
              ? current
              : {
                  ...current,
                  index: Math.min(slashOptions.length - 1, current.index + 1),
                },
          );
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setSlash((current) =>
            current === null
              ? current
              : { ...current, index: Math.max(0, current.index - 1) },
          );
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          const item = slashOptions[slash.index] ?? slashOptions[0];
          if (item !== undefined) {
            selectSlashItem(item);
          }
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlash(null);
        return;
      }
    }
    // 提及面板开着的导航优先
    if (mention !== null) {
      if (mentionOptions.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setMention((current) =>
            current === null
              ? current
              : {
                  ...current,
                  index: Math.min(mentionOptions.length - 1, current.index + 1),
                },
          );
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setMention((current) =>
            current === null
              ? current
              : { ...current, index: Math.max(0, current.index - 1) },
          );
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          const option = mentionOptions[mention.index] ?? mentionOptions[0];
          if (option !== undefined) {
            insertMention(option);
          }
          return;
        }
      }
      if (event.key === "Escape") {
        // 关面板即消费掉 Esc：SessionView 的全局 Esc 停止按 defaultPrevented 让位
        event.preventDefault();
        setMention(null);
        return;
      }
    }
    if (event.key === "Escape" && isExpanded) {
      // 放大态 Esc 先还原；同样消费掉 Esc，不触发全局停止
      event.preventDefault();
      setExpanded(false);
      return;
    }
    // 输入历史：↑ 回溯（浏览态直接继续；起步要求空输入且光标在开头），
    // ↓ 前进 / 回到编辑中的草稿
    const caretAtStart = (event.currentTarget.selectionStart ?? 0) === 0;
    // 在按键时读取当前会话快照，历史回放完成后也立即可用。
    promptHistory?.setScope(activePath, activeSessionId ?? "__new__", agentKey);
    const history =
      (event.key !== "ArrowUp" && event.key !== "ArrowDown") ||
      (activePath !== null && activeSessionId === null)
        ? []
        : (promptHistory?.get(
            activeSessionId === null
              ? []
              : (foregroundSession?.getState().items ?? [])
                  .filter((item) => item.kind === "user")
                  .map((item) => {
                    const parsed = decodeAnnotationMessage(item.text);
                    return writeFileReferenceDraft(
                      promptWithEditableSkills(
                        parsed?.text ?? item.text,
                        item.skillReferences,
                      ),
                      parsed?.files ?? [],
                    );
                  }),
          ) ?? []);
    if (
      event.key === "ArrowUp" &&
      history.length > 0 &&
      (historyIndexRef.current !== null || (caretAtStart && draft.length === 0))
    ) {
      event.preventDefault();
      if (historyIndexRef.current === null) {
        historyDraftRef.current = draft;
        historyIndexRef.current = history.length - 1;
      } else if (historyIndexRef.current > 0) {
        historyIndexRef.current -= 1;
      } else {
        return;
      }
      setDraft(history[historyIndexRef.current] ?? "");
      return;
    }
    if (event.key === "ArrowDown" && historyIndexRef.current !== null) {
      event.preventDefault();
      if (historyIndexRef.current < history.length - 1) {
        historyIndexRef.current += 1;
        setDraft(history[historyIndexRef.current] ?? "");
      } else {
        historyIndexRef.current = null;
        setDraft(historyDraftRef.current);
      }
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) {
      return;
    }
    event.preventDefault();
    submit(event.ctrlKey || event.metaKey);
  };

  const handleChange = (value: string, caret: number): void => {
    setDraft(
      writeFileReferenceDraft(
        withSkillReferences(value, skillReferences),
        fileReferences,
      ),
    );
    const before = value.slice(0, caret);
    // 行首 / 命令面板（顿号归一）；与 @ 提及互斥
    const slashTrigger = detectSlashTrigger(before);
    if (slashTrigger !== null) {
      if (mention !== null) {
        setMention(null);
      }
      setSlash((current) =>
        current !== null && current.query === slashTrigger
          ? current
          : { query: slashTrigger, index: 0 },
      );
      return;
    }
    if (slash !== null) {
      setSlash(null);
    }
    const trigger = detectMentionTrigger(before);
    if (trigger === null) {
      if (mention !== null) {
        setMention(null);
      }
      return;
    }
    setMention((current) =>
      current !== null && current.query === trigger
        ? current
        : { query: trigger, index: 0 },
    );
  };

  return (
    /* 悬浮留白：不贴边贴底（ZCode dock px-4 pb-4：左右 16px、底部 16px）；
       relative 承载提及面板（弹在整卡上方，盖住消息流底部而不被卡片的
       overflow-hidden 裁掉） */
    <div
      data-chat-input=""
      className="relative shrink-0"
      style={compact ? undefined : { padding: "0 16px 16px" }}
    >
      {!compact && composerDecoration && (
        <div
          className={`composer-decoration pointer-events-none absolute inset-x-4 top-0 mx-auto transition-[max-width] duration-150 ease-out ${widthClass}`}
        >
          <div className="composer-decoration-slot">
            <DecorationErrorBoundary>
              {composerDecoration(textareaRef, running)}
            </DecorationErrorBoundary>
          </div>
        </div>
      )}
      {!hideDetails && slash !== null ? (
        <div className="absolute inset-x-4 bottom-full mb-1 z-30">
          <div
            role="listbox"
            aria-label="命令面板"
            className={`mx-auto max-h-56 overflow-y-auto rounded-popover border border-line bg-surface px-1 py-0.75 shadow-floating selection-popup ${widthClass}`}
          >
            {isCatalogPending && (
              <p
                role="status"
                className="px-4 py-2 text-ui-caption text-ink-mute"
              >
                {loadedSkills === null
                  ? "技能目录读取失败，重新输入 / 可重试。"
                  : "正在读取技能目录…"}
              </p>
            )}
            {slashOptions.length === 0 && !isCatalogPending ? (
              <p className="px-4 py-3 text-ui-base text-ink-subtlest">
                没有匹配的命令
              </p>
            ) : (
              slashRows.map(({ key, header, item, index }) => (
                <div key={key} className="py-px">
                  {header !== null ? (
                    <p className="flex h-8 items-center px-3 text-ui-base font-semibold uppercase tracking-wide text-ink-soft">
                      {header}
                    </p>
                  ) : null}
                  <NavigationRow
                    layout="compound"
                    type="button"
                    role="option"
                    aria-selected={index === slash.index}
                    // mousedown 先于焦点跳转：面板点击不丢输入焦点
                    onMouseDown={(event) => {
                      event.preventDefault();
                      selectSlashItem(item);
                    }}
                    className={`flex min-h-8 w-full items-center gap-3 rounded-control! px-3 text-left transition-colors ${
                      index === slash.index
                        ? "bg-selected text-ink"
                        : "text-ink-soft hover:bg-hover"
                    }`}
                  >
                    {/* label 上限 40% + 截断、描述 14px（ZCode
                        slashCommandPanelSections.tsx:34/:39） */}
                    <span className="flex max-w-[40%] shrink-0 items-center gap-1.5 text-ui-base font-medium">
                      {item.skillReference ? (
                        <SkillIcon className="ui-icon-16 shrink-0" />
                      ) : item.Icon ? (
                        <item.Icon className="ui-icon-16 shrink-0" />
                      ) : null}
                      <span
                        className="truncate"
                        data-hint={item.skillReference?.path}
                      >
                        {item.skillReference || item.Icon ? item.label : `/${item.label}`}
                      </span>
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ui-base text-ink-subtlest">
                      {item.description}
                    </span>
                  </NavigationRow>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
      {!hideDetails && mention !== null ? (
        <div className="absolute inset-x-4 bottom-full mb-1 z-30">
          <div
            role="listbox"
            aria-label="提及候选"
            className={`mx-auto max-h-56 overflow-y-auto rounded-popover border border-line bg-surface px-1 py-0.75 shadow-floating selection-popup ${widthClass}`}
          >
            {mentionOptions.length === 0 ? (
              <p className="px-4 py-3 text-ui-base text-ink-subtlest">
                {filesReady ||
                fileCandidateGroups ||
                !fileCandidates ||
                !activePath
                  ? "没有匹配的文件或 skill"
                  : "正在读取文件列表…"}
              </p>
            ) : (
              mentionRows.map(({ key, header, option, index }) => (
                <div key={key} className="py-px">
                  {header !== null ? (
                    <p className="flex h-8 items-center px-3 text-ui-base font-semibold uppercase tracking-wide text-ink-soft">
                      {header}
                    </p>
                  ) : null}
                  <NavigationRow
                    layout="compound"
                    type="button"
                    role="option"
                    aria-selected={index === mention.index}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      insertMention(option);
                    }}
                    className={`flex min-h-8 w-full items-center gap-3 rounded-control! px-3 text-left transition-colors ${
                      index === mention.index
                        ? "bg-selected text-ink"
                        : "text-ink-soft hover:bg-hover"
                    }`}
                  >
                    <span className="shrink-0 text-ink-mute">
                      {option.kind === "file" ? "@" : "✦"}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ui-base font-medium">
                      {option.label}
                    </span>
                  </NavigationRow>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
      <div
        ref={cardRef}
        data-workspace-file-drop={!locked && !disabled && imagesLoaded && transferKind === null ? draftKey ?? "" : undefined}
        data-file-drag-over={!disabled && fileDragMode ? (fileDragMode === "fusion" ? "" : "native") : undefined}
        onPaste={(event) => {
          if (locked) {event.preventDefault();return;}
          if (disabled) return;
          const files = Array.from(event.clipboardData.files);
          const text = event.clipboardData.getData?.("text/plain") ?? "";
          const couldBePath =
            text && !/[\r\n]/.test(text) && isAbsolutePath(text);
          const hasFiles =
            files.length > 0 || event.clipboardData.types?.includes("Files");
          if (!hasFiles && !(clipboard && (!text || couldBePath))) return;
          event.preventDefault();
          const scope = draftKeyRef.current;
          const target = textareaRef.current;
          void (async () => {
            let data;
            try {
              data = await clipboard?.read();
            } catch {
              if (!files.length && !text)
                transferToast("剪贴板暂不可用，请重试");
            }
            if (scope !== draftKeyRef.current) return;
            const reference = data?.reference
              ? parseWorkspaceFileReference(data.reference)
              : null;
            if (reference || data?.paths.length || hasFiles) {
              await addTransfer({
                references: reference ? [reference] : [],
                paths: data?.paths,
                files: reference || data?.paths.length ? [] : files,
              });
              return;
            }
            if (target && text && target === document.activeElement)
              document.execCommand("insertText", false, text);
          })();
        }}
        onDragOver={(event) => {
          if (
            !disabled &&
            event.dataTransfer.types.some(
              (type) => type === "Files" || type === WORKSPACE_FILE_MIME || type === "application/x-aaw-editor-quote",
            )
          ) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            if (event.dataTransfer.types.includes(WORKSPACE_FILE_MIME))
              setFileDragMode(event.currentTarget.hasAttribute("data-file-fusion") ? "fusion" : "native");
          }
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget))
            setFileDragMode(null);
        }}
        onDrop={(event) => {
          if (locked) {event.preventDefault();return;}
          setFileDragMode(null);
          if (event.dataTransfer.types?.includes("application/x-aaw-editor-quote")) {
            event.preventDefault();
            event.stopPropagation();
            if (!disabled && !editorSubmission.drop(event.dataTransfer.getData("application/x-aaw-editor-quote")))
              setAttachmentError("无法引用该选区，请检查当前会话、文件权限与忽略规则");
            return;
          }
          if (disabled) return;
          const files = Array.from(event.dataTransfer.files);
          const reference = parseWorkspaceFileReference(
            event.dataTransfer.getData?.(WORKSPACE_FILE_MIME) ?? "",
          );
          if (!reference && !files.length) return;
          event.preventDefault();
          void addTransfer({ references: reference ? [reference] : [], files }, !!reference);
        }}
        className={
          compact
            ? `grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2 [&>:not([data-composer-core])]:col-span-full ${hideDetails ? "[&>:not([data-composer-core]):not([data-file-references]):not([data-editor-submission])]:hidden" : ""}`
            : `composer-card relative @container/composer mx-auto w-full overflow-hidden rounded-composer bg-surface transition-[max-width] duration-150 ease-out [--composer-inline-inset:13px] ${widthClass}`
        }
      >
        {header}
        {queue}
        <div className="contents" inert={locked}>
        <div className={compact ? "contents" : "composer-reference-slot"} data-open={fileReferences.length > 0}>
          {fileReferences.length > 0 && (
            <div
              data-file-references=""
              className={compact ? "min-w-0" : "min-h-0 overflow-clip"}
            >
              <div className={compact ? "contents" : "px-3 pt-2"}>
                <FileReferenceList
                  files={fileReferences}
                  project={activePath}
                  remove={(item) =>
                    setDraft((current) => {
                      const parsed = readFileReferenceDraft(current);
                      return writeFileReferenceDraft(
                        parsed.text,
                        parsed.files.filter(
                          (file) => pathKey(file.path) !== pathKey(item.path),
                        ),
                      );
                    })
                  }
                />
              </div>
            </div>
          )}
        </div>
        {imageSaveFailed && (
          <div role="alert">
            图片草稿未保存，关闭后可能丢失。{" "}
            <ActionButton
              tone="secondary"
              size="compact"
              type="button"
              onClick={() => {
                void imageStorage?.save(imagesRef.current).then(
                  () => setImageSaveFailed(false),
                  () => setImageSaveFailed(true),
                );
              }}
            >
              重试保存
            </ActionButton>
          </div>
        )}
        {annotationError && (
          <p role="alert" className="px-3 pt-2 text-ui-caption text-danger-ink">
            {annotationError}
          </p>
        )}
        {draftKey && annotationDrafts && (
          <ComposerReplyQuotes
            key={`quotes-${draftKey}`}
            quotes={annotationDraft.quotes}
            onChange={(quotes) =>
              annotationDrafts.putQuotes(draftKey, quotes)
                ? null
                : (annotationDrafts.getState().error ?? "引用未保存")
            }
          />
        )}
        <AnnotationSummary
          key={draftKey}
          annotations={annotationDraft.annotations}
          onClear={() =>
            draftKey ? (annotationDrafts?.put(draftKey, []) ?? false) : false
          }
          onChange={(a) => {
            if (draftKey)
              return (
                annotationDrafts?.put(
                  draftKey,
                  annotationDraft.annotations.map((item) =>
                    item.id === a.id ? a : item,
                  ),
                ) ?? false
              );
            return false;
          }}
          onRemove={(id) => {
            if (draftKey)
              annotationDrafts?.put(
                draftKey,
                annotationDraft.annotations.filter((a) => a.id !== id),
              );
          }}
        />
        <BrowserElementSummary
          elements={annotationDraft.browserElements}
          onRemove={(referenceId) =>
            draftKey
              ? (annotationDrafts?.putBrowserElements(
                  draftKey,
                  annotationDraft.browserElements.filter(
                    (element) => element.referenceId !== referenceId,
                  ),
                ) ?? false)
              : false
          }
        />
        {Object.entries(annotationDraft.submissions)
          .filter(([, entry]) => entry.state === "uncertain")
          .map(([id, entry]) => (
            <div
              key={id}
              className="flex items-center justify-between gap-2 px-3 py-1 text-ui-caption text-ink-mute"
            >
              <span>上次引用消息未确认完成，请先查看会话，避免重复执行</span>
              {entry.state === "uncertain" && (
                <ActionButton
                  tone="ghost"
                  size="compact"
                  type="button"
                  className="shrink-0"
                  onClick={() => {
                    if (!draftKey) return;
                    const restored = annotationDrafts?.recover(draftKey, id);
                    if (typeof restored === "string")
                      setDraft((current) =>
                        [current, restored].filter(Boolean).join("\n\n"),
                      );
                  }}
                >
                  取回输入框
                </ActionButton>
              )}
            </div>
          ))}
        {queueSaveError ? (
          <div role="alert" className="px-3 pt-2 text-ui-caption text-warn-ink">
            {queueSaveError}{" "}
            <ActionButton tone="secondary" size="compact" type="button" onClick={retryQueueSave}>重试保存</ActionButton>
          </div>
        ) : null}
        <ImageAttachments
          compact={compact}
          images={images}
          onRemove={(index) =>
            setImagesByScope((current) => ({
              ...current,
              [imageScope]: (current[imageScope] ?? []).filter(
                (_, i) => i !== index,
              ),
            }))
          }
        />
        {transferKind === "attachment" && (
          <p className="px-3 pt-2 text-ui-caption text-ink-mute">正在添加…</p>
        )}
        {(attachmentError || hasUnsupportedImages) && (
          <p role="alert" className="px-3 pt-2 text-ui-caption text-danger-ink">
            {attachmentError ??
              "当前 Agent 不支持图片，请移除图片或切换到支持图片的 Agent"}
          </p>
        )}
        </div>
        {editorSubmission.controls}
        {/* 左侧内距对齐审批按钮的盾牌描边，包含按钮内距和 SVG 留白。 */}
        <div
          data-composer-core=""
          className={`[--composer-line-height:max(20px,calc(var(--ui-font-size)*1.35))] ${
            compact
              ? "relative flex min-w-0 [--composer-inline-inset:0px] [&>div]:top-1"
              : `px-[var(--composer-inline-inset)] pb-0 pt-3 ${usesSkillReferences || hasSkillReferences ? "relative flex" : ""}`
          }`}
        >
          {!hideDetails && <SkillReferenceTokens
            references={skillReferences}
            railRef={skillRailRef}
            target={sendTarget}
          />}
          {locked && preview && (
            <div data-composer-preview="" ref={previewRef}
              className={composerFieldClass + " relative min-h-10 max-h-60 w-full overflow-y-auto whitespace-pre-wrap wrap-anywhere leading-[var(--composer-line-height)]"}
              style={hasSkillReferences && skillRailWidth > 0 ? {textIndent: "calc("+skillRailWidth+"px + var(--spacing) * 2)"} : undefined}
              onScroll={({currentTarget:v})=>{followPreview.current=v.scrollHeight-v.scrollTop-v.clientHeight<24;}}
            >{preview.before}<span className="text-ink-mute">{preview.temporary}</span>{preview.after}</div>
          )}
          <textarea
            ref={textareaRef}
            hidden={locked && !!preview}
            value={draftText}
            readOnly={locked}
            onChange={(event) => {
              if (locked) return;
              handleChange(
                event.target.value,
                event.target.selectionStart ?? 0,
              );
            }}
            onKeyDown={locked ? undefined : handleKeyDown}
            onScroll={(event) => {
              if (skillRailRef.current) {
                skillRailRef.current.style.visibility =
                  event.currentTarget.scrollTop > 0 ? "hidden" : "";
              }
            }}
            aria-label="消息输入框"
            aria-autocomplete="list"
            aria-expanded={!hideDetails && mention !== null}
            disabled={disabled}
            placeholder={
              compact ? "输入消息…" : sendTarget?.placeholder ? sendTarget.placeholder : isAgentRunning
                ? steering
                  ? "输入补充内容…"
                  : "agent 正在处理，输入内容 Enter 加入队列…"
                : placeholder
            }
            rows={1}
            style={
              !hideDetails && hasSkillReferences && skillRailWidth > 0
                ? {
                    textIndent: `calc(${skillRailWidth}px + var(--spacing) * 2)`,
                  }
                : undefined
            }
            className={`${composerFieldClass} resize-none overflow-y-auto rounded-control leading-[var(--composer-line-height)] placeholder:relative placeholder:start-[3px] placeholder:top-0.5 disabled:cursor-not-allowed disabled:opacity-60 ${
              compact
                ? "max-h-24 min-h-7 w-full py-1"
                : `field-sizing-content min-h-10 ${isExpanded ? "" : "max-h-40"} ${usesSkillReferences || hasSkillReferences ? "min-w-0 flex-1" : "w-full"}`
            }`}
          />
        </div>
        {/* 主会话底栏以按钮点击区为准，左右和底部各留 9px。 */}
        <div data-composer-core="" className={compact ? undefined : "mt-3 flex items-end gap-1.5 px-[9px] pb-[9px]"}>
          {!compact && <>
          <StatusChipMenu
            title={`审批默认模式：客户端对权限请求的缺省应答（当前「${policyLabelOf(approvalPolicy)}」）`}
            menuLabel="审批默认模式"
            warning={approvalPolicy === "auto-allow"}
            // 很窄时只留图标，把地方让给模型名；悬停提示里有当前模式。
            label={
              <span className="hidden @[420px]/composer:inline">
                {policyLabelOf(approvalPolicy)}
              </span>
            }
            leadingIcon={
              approvalPolicy === "auto-allow" ? (
                <ShieldAlertIcon className="ui-icon-16" />
              ) : (
                <HandIcon className="ui-icon-16" strokeWidth={2} />
              )
            }
            entries={approvalModeOptions.map((option) => {
              const warning = option.value === "auto-allow";
              return {
                id: option.value,
                label: warning ? "自动放行" : "每次询问",
                description: warning
                  ? "自动批准可放行的请求，其余仍询问。工具可能访问项目外文件。"
                  : "收到权限请求时，由你确认。",
                icon: warning ? <ShieldAlertIcon /> : <HandIcon strokeWidth={2} />,
                warning,
              radio: true,
              selected: option.value === approvalPolicy,
              onSelect: () => preferences?.setApprovalMode(option.value),
            };
            })}
          />
          <ComposerActionHint
            label={isExpanded ? "还原输入框" : "放大输入框"}
            shortcut={isExpanded ? "Esc" : undefined}
          >
            <IconButton
              type="button"
              iconSize="compact"
              className="flex shrink-0 items-center justify-center rounded-control text-ink-subtle transition-colors enabled:hover:bg-hover enabled:hover:text-ink self-center"
              aria-label={isExpanded ? "还原输入框" : "放大输入框"}
              aria-pressed={isExpanded}
              onClick={() => {
                setExpanded(!isExpanded);
                textareaRef.current?.focus();
              }}
            >
              {isExpanded ? (
                <Minimize2Icon className="ui-icon-16" />
              ) : (
                <Maximize2Icon className="ui-icon-16" />
              )}
            </IconButton>
          </ComposerActionHint>
          {approvalNote && approvalPolicy === "ask" && (
            <span className="flex self-center">
              <HelpHint label={policyLabelOf(approvalPolicy)} description={approvalNote} />
            </span>
          )}
          <span aria-hidden={true} className="flex-1" />
          <div className="contents" inert={locked}><InputStatusRight /></div>
          </>}
          {/* 按钮形态（评审确认）：运行中「有草稿=发送（入队），无草稿=停止」；
              空闲时恒为发送。Esc 仍可全局停止（SessionView）。 */}
          {!compact && ComposerAction && (
            <ComposerAction key={imageScope} field={{
              get input(){return textareaRef.current},
              draft:imageScope, project:activePath??undefined, text:draftText, disabled:!!disabled,
              lock:setLocked, preview:setPreview,
              checkpoint:(value)=> {
                const next=writeFileReferenceDraft(withSkillReferences(value,skillReferences),fileReferences);
                draftTextRef.current=next;
                setDraft(next);
              },
              background:(value,expected)=>{
                const target=draftTarget.key;
                if (!target) return;
                const serialize=(text:string)=>writeFileReferenceDraft(withSkillReferences(text,skillReferences),fileReferences);
                const prior=draftTarget.prefix+serialize(expected);
                if(readDraft(target)!==prior) return;
                const next=(draftTarget.prefix && !prior.endsWith("\n\n") && !expected ? draftTarget.prefix+"\n\n" : draftTarget.prefix)+serialize(value);
                if(draftKeyRef.current===target){
                  if(draftTextRef.current!==prior)return;
                  setDraft(next);
                }
                writeDraft(target,next);
              },
              commit:(value,caret)=>{
                setDraft(writeFileReferenceDraft(withSkillReferences(value,skillReferences),fileReferences));
                requestAnimationFrame(()=>{if(draftKeyRef.current===draftKey && textareaRef.current?.value===value && !textareaRef.current.readOnly){
                  textareaRef.current?.focus();textareaRef.current?.setSelectionRange(caret,caret)
                }})
              }
            }}/>
          )}
          {running && !hasContent ? (
            /* 停止：ZCode variant=secondary 次级钮（raised 即 zai secondary
               #363636 同档），非圆形危险钮；Esc 提示挂在自绘 tooltip 上 */
            <ComposerActionHint
              label={
                !steering && turnState === "cancelling"
                  ? "正在取消，等待确认"
                  : "停止"
              }
              shortcut="Esc"
            >
              <IconButton
                type="button"
                onClick={onCancel}
                disabled={locked || (!steering && turnState === "cancelling")}
                aria-label={
                  !steering && turnState === "cancelling" ? "正在取消" : "停止"
                }
                className="flex shrink-0 items-center justify-center rounded-control bg-raised text-ink transition-colors hover:bg-raised/80 disabled:pointer-events-none disabled:opacity-50"
              >
                <StopIcon />
              </IconButton>
            </ComposerActionHint>
          ) : (
            /* 信息流的直接发送按钮是变形起点，运行中的操作沿用原按钮样式。 */
            <ComposerActionHint
              label={
                running && !steering ? "加入队列，当前轮结束后按序发出" : "发送"
              }
              shortcut="Enter"
            >
              <IconButton
                type="button"
                ref={sendButtonRef}
                onClick={() => submit()}
                disabled={sendBlocked || transferKind !== null || editorSubmission.busy}
                aria-busy={transferKind !== null || editorSubmission.busy || undefined}
                aria-label={running && !steering ? "加入队列" : "发送"}
                className={`flex shrink-0 items-center justify-center transition-colors disabled:pointer-events-none ${transferKind === "reference" && !sendBlocked ? "disabled:opacity-100!" : "disabled:opacity-50"} ${onSendWithMotion && !running && !sendTarget ? "rounded-pill bg-conversation-send text-conversation-send-ink" : "rounded-control bg-brand text-foreground-inverse hover:bg-brand/80"}`}
              >
                <ArrowUpIcon className="ui-icon-16" />
              </IconButton>
            </ComposerActionHint>
          )}
        </div>
      </div>
    </div>
  );
}
