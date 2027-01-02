import { FileTreeRow } from "../../src/plugins/documents/ui/file-tree/FileTreeRow.tsx";
import { ToastHost } from "../../src/plugins/workbench/ui/ToastHost.tsx";
import { createRoot } from "react-dom/client";
import { registerComposerAction } from "../../src/contracts/composer/action.ts";
import type { VoiceHost } from "../../src/contracts/voiceInput/types.ts";
import { Dictation } from "../../src/plugins/voiceInput/ui/Dictation.tsx";
import { PresentationEditor } from "../../src/plugins/office/ui/PresentationEditor.tsx";
import type { PresentationHost } from "../../src/plugins/host/service.ts";
import sdkSample from "../fixtures/codeagent-1.2616.01.json";
import { sdkModels } from "../../src/plugins/codeagentSdk/sessions/sessionCatalog.ts";
import { SessionMessages } from "../../src/plugins/codeagentSdk/sessions/sessionMessages.ts";
import { StrictMode, cloneElement, useEffect, useState } from "react";
import { createStorageSettings } from "../../src/plugins/diagnostics/ui/StorageSettings.tsx";
import { createUsageSettingsEntry } from "../../src/plugins/project/usage/settingsEntry.ts";
import { bindSecondaryWindowAppearance } from "../../src/plugins/workbench/appearance/windowAppearance.ts";
import { bindWorkbenchAppearance } from "../../src/plugins/workbench/appearance/appearance.ts";
import { workbenchSettings } from "../../src/plugins/workbench/ui/settingsContributions.tsx";
import { createStore, useStore } from "zustand";
import { ApprovalModal } from "../../src/plugins/project/interactions/ui/ApprovalModal.tsx";
import { createProjectForeground } from "../../src/plugins/project/conversation/foreground.ts";
import type { SessionItem } from "../../src/plugins/project/conversation/types.ts";
import type { QuestionDraft } from "../../src/plugins/project/interactions/types.ts";
import { SessionView } from "../../src/plugins/project/conversation/ui/SessionView.tsx";
import { ConversationDocumentContext } from "../../src/plugins/project/conversation/ui/documentView.ts";
import { FullViewHost } from "../../src/plugins/workbench/ui/right-panel/FullViewHost.tsx";
import type { ComposerPetPose } from "../../src/plugins/project/conversation/ui/ComposerPet.tsx";
import { createCostumeRack } from "../../src/plugins/project/conversation/costume.ts";
import { createCalendar } from "../../src/plugins/festival/calendar/calendar.ts";
import { costumes } from "../../src/plugins/festival/costumes/costumes.ts";
import type { SessionStatusViewState } from "../../src/plugins/project/types.ts";
import { ProjectPreferencesContext } from "../../src/plugins/project/ui/preferencesView.tsx";
import {
  ProjectViewContext,
  type ProjectViewBinding,
} from "../../src/plugins/project/ui/bindings/projectView.tsx";
import { createTestProjectPreferences } from "../helpers/projectPreferences.tsx";
import { createGitWorkbench } from "../helpers/gitWorkbench.tsx";
import type { ProjectGitState } from "../../src/plugins/git/types.ts";
import { ContextBar } from "../../src/plugins/workbench/ui/ContextBar.tsx";
import { PanelWorkspace } from "../../src/plugins/workbench/ui/right-panel/RightPanel.tsx";
import { WorkbenchShell } from "../../src/plugins/workbench/ui/WorkbenchShell.tsx";
import { WorkbenchContext } from "../../src/plugins/workbench/ui/bindings/react.ts";
import type { WorkbenchService } from "../../src/plugins/workbench/service.ts";
import { projectHeaders } from "../../src/plugins/project/ui/projectHeaders.tsx";
import { createConversationPage, createProjectPages } from "../../src/plugins/project/ui/workbenchViews.tsx";
import {
  projectConversationPageId,
  projectOverviewPageId,
} from "../../src/plugins/project/workspace/pageIds.ts";
import { emptyWorkspace } from "../../src/plugins/project/workspace/types.ts";
import { createProjectSessionIndexes } from "../../src/plugins/project/sessions/sessionIndexes.ts";
import { ActionButton } from "../../src/shared/ui/controls.tsx";
import { HintTooltip } from "../../src/shared/ui/controls/HintTooltip.tsx";
import {
  ClockIcon,
  FileSearchIcon,
  KanbanIcon,
  MessageCircleIcon,
  PuzzleIcon,
  WorkflowIcon,
} from "../../src/shared/ui/icons.tsx";
import hoverConversationsIcon from "../../src/shared/assets/activity-rail/conversations.webp";
import hoverWorkflowIcon from "../../src/shared/assets/activity-rail/workflow.webp";
import hoverTaskBoardIcon from "../../src/shared/assets/activity-rail/task-board.webp";
import hoverScheduledTasksIcon from "../../src/shared/assets/activity-rail/scheduled-tasks.webp";
import hoverPluginManagementIcon from "../../src/shared/assets/activity-rail/plugin-management.webp";
import hoverCodeReviewIcon from "../../src/shared/assets/activity-rail/code-review.webp";
import SettingsPage from "../../src/plugins/workbench/ui/SettingsPage.tsx";
import { useWorkbenchUiValue } from "../../src/plugins/workbench/ui/bindings/layoutView.ts";
import "../../src/shared/styles/index.css";

const params = new URLSearchParams(location.search);
if (params.has("voice-input")) {
  // 使用实际听写控件，仅在宿主边界替代麦克风和语音识别服务。
  let finish: (() => void) | undefined;
  const voice: VoiceHost = {
    devices: () => Promise.resolve([]),
    start({ task, draft }, receive) {
      const base = { task: String(task), draft: String(draft), level: 0, code: "" };
      receive({ ...base, kind: "recording", rev: 0, text: "" });
      receive({ ...base, kind: "preview", rev: 1, text: "听写预览" });
      finish = () => {
        receive({ ...base, kind: "final", rev: 2, text: "听写内容" });
        receive({ ...base, kind: "done", rev: 3, text: "" });
      };
      return Promise.resolve();
    },
    control(operation) {
      if (operation === "stop") finish?.();
      finish = undefined;
      return Promise.resolve();
    },
  };
  registerComposerAction(({ field }) => <Dictation field={field} host={voice} />);
}
const gitScenario = params.get("git");
const path = gitScenario ? "D:/Awesome-Agent-Workflow/desktop" : "D:/status-overlay";
const preferences = createTestProjectPreferences();
preferences.setChatWidth("full");
const items: SessionItem[] = [];
const isPetPreview = params.has("composer-pet");
const costumeRack = createCostumeRack();
// 按浏览器里的日期过节，和应用里装了节庆插件一样。
if (params.has("festival")) {
  let takeOff: (() => void) | undefined;
  createCalendar().watch((festival) => {
    takeOff?.();
    takeOff = festival ? costumeRack.wear(costumes[festival]) : undefined;
  });
}
const isPetBenchmark = params.has("measure-pet");
const queryCount = params.has("long-navigation") ? 90 : isPetPreview ? 1 : params.has("short-lines") ? 11 : 12;
for (let i = 0; i < queryCount; i++) {
  items.push({
    kind: "user",
    id: `user-${i}`,
    text: isPetPreview ? "帮我查看一下项目里的文件。" : `检查第 ${i + 1} 项`,
    createdAt: "",
  });
  items.push({
    kind: "assistant",
    id: `assistant-${i}`,
    text: isPetPreview
      ? "可以。点顶部按钮预览八种姿态，或选「自动跟随」后在输入框里打字。"
      : (params.has("long-reply") && i === queryCount - 1
          ? "### 检查历史段落\n\n- 检查标题和短列表\n- 检查正文\n\n".repeat(30)
          : "") +
        "这段会话正文用于检查悬浮状态卡切换时，消息是否保持原来的换行和阅读位置。".repeat(
          params.has("long-reply") && (i === 0 || i === queryCount - 1) ? 250 : 7,
        ),
    isStreaming: false,
    createdAt: "",
  });
}
if (params.has("short-lines")) {
  items.push({
    kind: "assistant",
    id: "records",
    text: Array.from(
      { length: 120 },
      (_, index) => `正在生成第 ${index + 1} 段验收记录。`,
    ).join("\n\n"),
    isStreaming: false,
    createdAt: "",
  });
}
if (params.has("task-progress")) {
  items.push({
    kind: "plan",
    id: "review-plan",
    sourceSessionId: "sample",
    entries: [
      { content: "核对变更范围", status: "in_progress", priority: "high" },
    ],
  });
}
const sampleTasks = Array.from(
  { length: Number(params.get("count") ?? 3) },
  (_, i) => ({
    id: String(i),
    subject:
      [
        "统计仓库语言与文件类型分布",
        "查看 desktop 未提交改动概况",
        "查证根目录 hello.py / hello-world.py 的来历",
      ][i] ?? "任务 " + (i + 1),
    status:
      i === 0 || params.has("finished")
        ? ("completed" as const)
        : i === 1
          ? ("in_progress" as const)
          : ("pending" as const),
  }),
);
const foreground = createProjectForeground();
const displayed = createStore(() => true);
const streamWorkbench = {
  windowChrome: { displayed },
  getSnapshot: () => ({}),
  subscribe: () => () => {},
} as unknown as WorkbenchService;
const contextPercent = new URLSearchParams(location.search).get("context-percent");
if (contextPercent !== null) {
  foreground.view.runtime.getState().handleSessionEvent({
    type: "usage_update",
    sessionId: "sample",
    contextUsed: Number(contextPercent) * 5000,
    contextSize: 500_000,
  });
}
foreground.view.session.setState({
  items: params.has("send-morph") ? [] : items,
  ...(params.has("send-morph") || isPetPreview ? { agentKey: "preview" } : {}),
  isBound: true,
  activeSessionId: "sample",
  ...(params.has("task-source") && {
    taskSnapshot: {
      version: 1 as const,
      sessionId: "sample",
      lastCallId: "preview",
      tasks: params.get("task-source") === "native" ? sampleTasks : [],
      standard:
        params.get("task-source") === "plan"
          ? sampleTasks.map((t) => ({
              content: t.subject,
              status: t.status,
              priority: "medium" as const,
            }))
          : undefined,
    },
  }),
  ...(params.has("native-tasks") && {
    taskSnapshot: {
      version: 1 as const,
      sessionId: "sample",
      lastCallId: "update",
      tasks: [
        { id:"1", subject:"梳理范围", status:"completed" as const },
        { id:"2", subject:"验证任务快照恢复后仍能继续更新且长标题不会遮挡进度数字", description:"检查历史回放", blockedBy:["1"], status:"in_progress" as const },
        ...Array.from({length:18},(_,i)=>({id:String(i+3),subject:"待办 "+(i+1),status:"pending" as const})),
      ],
    },
  }),
  ...(params.has("row-audit")
    ? {
        isAgentRunning: true,
        isConnecting: true,
        turnState: "unknown" as const,
        queuedPrompts: [{ id: "queued", text: "检查发布记录", attachments: [] }],
      }
    : {}),
});
if (params.has("send-morph")) {
  foreground.view.session.getState().bindSession({
    prompt: () => Promise.resolve({ stopReason: "end_turn" as const }),
    cancel: () => {},
  });
}
if (params.has("sdk-740")) {
  const store = foreground.view.session;
  const models = sdkModels(sdkSample.catalog, null, "deepseek-v4.1-flash-1017")!;
  store.setState({ items: items.slice(0, 1), agentKey: "preview", ...models, modelCatalogState: "ready" });
  const messages = new SessionMessages("sample", (event) => store.getState().handleEvent(event));
  for (const { id, type, field, partID, chunks } of sdkSample.streamBlocks) {
    const messageID = "answer";
    const part = { id, type, messageID };
    messages.handle("message.part.updated", { part: { ...part, text: "" } });
    for (const delta of chunks)
      messages.handle("message.part.delta", { messageID, partID, field, delta });
    store.getState().flushStreamingChunks();
    messages.handle("message.part.updated", { part: { ...part, text: chunks.join("") } });
  }
  store.getState().flushStreamingChunks();
}
if (params.has("process-rows")) {
  const session = foreground.view.session;
  session.setState({ items: items.slice(0, 1), isAgentRunning: true, turnState: "running" });
  const { handleEvent: send } = session.getState();
  const tool = {
    type: "tool_call" as const, sessionId: "sample", title: "Bash",
    kind: "execute" as const, toolName: "Bash",
  };
  send({ ...tool, toolCallId: "first", status: "failed",
    rawInput: { description: "检查项目状态", command: "git status" }, rawOutput: "exit 1" });
  send({ type: "agent_thought_chunk", sessionId: "sample", text: "分析失败原因" });
  send({ ...tool, toolCallId: "second", status: "completed",
    rawInput: { description: "检查项目状态", command: "git status" } });
  send({ type: "agent_thought_chunk", sessionId: "sample", text: "核对结果" });
  send({ type: "agent_message_chunk", sessionId: "sample", text: "检查完成，继续核对文件。" });
  if (params.has("file-row")) {
    send({ ...tool, toolCallId: "file", kind: "edit", toolName: "Edit", status: "completed",
      rawInput: { file_path: "src/a-long-file-name-for-testing-the-narrow-layout.ts" },
      rawOutput: "@@ -96,4 +96,4 @@\n a\n b\n c\n-old\n+new" });
  } else send({ ...tool, toolCallId: "last", status: params.has("pending-command") ? "pending" : "in_progress",
    rawInput: { description: "核对文件内容".repeat(30) } });
}
if (params.has("stream-playback")) {
  window.addEventListener("fixture-stream-chunk", (event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
    foreground.view.session.getState().handleEvent({
      type: "agent_message_chunk",
      sessionId: "sample",
      text: event.detail,
    });
  });
  window.addEventListener("fixture-window-displayed", (event) => {
    if (event instanceof CustomEvent && typeof event.detail === "boolean")
      displayed.setState(event.detail);
  });
}
if (params.has("draft-handoff")) {
  const session = foreground.view.session;
  session.setState({ isDraftPreparing: true, isConnecting: true, activeSessionId: null });
  window.addEventListener("fixture-models-ready", () => session.setState({
    isDraftPreparing: false, isConnecting: false, activeSessionId: "sample",
    currentModelId: "quick", availableModels: [{ modelId: "quick", name: "快速模型" }],
  }), { once: true });
}
if (params.has("composer-selection")) {
  foreground.view.session.setState({
    agentKey: "preview",
    availableModels: [
      { modelId: "quick", name: "快速模型", description: "适用于日常问答和简短修改。" },
      { modelId: "review", name: "审核模型", description: "核对长文档、变化范围与发布风险。" },
    ],
    currentModelId: "quick",
  });
}
if (params.has("model-refresh")) {
  foreground.view.session.setState({
    agentKey: "preview",
    isAgentRunning: true,
    turnState: "running",
    availableModels: Array.from({ length: 18 }, (_, index) => ({
      modelId: `model-${index + 1}`,
      name: `模型 ${index + 1}`,
    })),
    currentModelId: "model-1",
  });
}
if (params.has("model-brand-icons")) {
  foreground.view.session.setState({
    agentKey: "preview",
    availableModels: [
      { modelId: "claude-profile", name: "Profile 1" },
      { modelId: "model-a", name: "Claude-opus-5" },
      { modelId: "model-b", name: "GLM-5.3-flash" },
      {
        modelId: "model-c",
        name: params.has("long-model-name")
          ? `hw-DeepSeek-${"reasoning-long-context-preview-".repeat(10)}model-end`
          : "hw-DeEpSeEk-v4.1-flash-long-context-full-name",
      },
      { modelId: "model-d", name: "Gemini Neon" },
      { modelId: "model-e", name: "GPT-6.3-Astra" },
    ],
    currentModelId: "model-c",
    ...(params.has("thought-level")
      ? {
          thoughtLevel: {
            configId: "thought_level",
            current: "high",
            // Codex 0.179 的一个模型给出 7 档。
            options: (params.has("many-thought-levels")
              ? ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
              : ["low", "medium", "high", "xhigh"]
            ).map((value) => ({ value, name: value })),
          },
        }
      : {}),
  });
}
const statusView = createStore<SessionStatusViewState>(() => ({
  mode: "mini",
}));
const page = createStore(() => ({
  contextPath: path,
  conversationPage: true,
  overlayOpen: false,
}));
const archive = params.has("archive-notice")
  ? createProjectSessionIndexes({ getItem: () => null, setItem: () => {} }).archive
  : null;
const greetingName = params.get("greeting-name");
const binding = {
  ...(greetingName ? { greetingProfile: createStore(() => ({ name: greetingName })) } : {}),
  project: {
    projects: { workspace: createStore(() => ({
      ...emptyWorkspace,
      activePath: path,
      lastConnectError: params.has("connection-error")
        ? { path, message: "Agent 暂时无法连接，请检查项目的可执行文件路径后再试。" }
        : null,
    })) },
    drafts: {},
    interactions: {
      forms: createStore(() => ({ pending: [] })),
      setQuestionDraft: (_owner: unknown, id: string, draft: QuestionDraft) =>
        foreground.view.approval.getState().setQuestionDraft(id, draft),
      submitAnswers: (
        _owner: unknown,
        id: string,
        selections: readonly (readonly string[])[],
        notes?: readonly (string | undefined)[],
      ) => foreground.view.approval.getState().submitAnswers(id, selections, notes),
    },
    sessions: archive ? {
      archive,
      dismissArchiveNotice: archive.getState().dismissNotice,
      unarchiveSession: archive.getState().unarchiveSession,
    } : {},
    conversation: {
      foreground: foreground.snapshot,
      ...(params.has("send-morph") ? {
        send: (_owner: unknown, text: string) => {
          if (text === "拒绝这条消息") return false;
          const previous = foreground.view.session.getState();
          const accepted = previous.sendPrompt(text);
          if (accepted && params.has("delay-bubble")) {
            foreground.view.session.setState({ historyPreview: { items: previous.items } });
            setTimeout(() => foreground.view.session.setState({ historyPreview: undefined }), 95);
          }
          return accepted;
        },
      } : {}),
      switchModel: (_owner: unknown, id: string) =>
        foreground.view.session.setState({ currentModelId: id }),
      refreshModels: () => {
        const { availableModels } = foreground.view.session.getState();
        foreground.view.session.setState({
          refreshedModels: [
            ...availableModels,
            { modelId: "fresh", name: "最新模型" },
          ],
        });
        return Promise.resolve();
      },
      statusView,
      setStatusMode: (mode: SessionStatusViewState["mode"]) =>
        statusView.setState({ mode }),
    },
  },
  navigation: {
    page,
    openSettings: () => { document.documentElement.dataset.openedAgentSettings = "true"; },
  },
  isActive: () => true,
} as unknown as ProjectViewBinding;
const gitState: ProjectGitState = gitScenario
  ? {
      loading: false,
      data: {
        repoRoot: "D:/Awesome-Agent-Workflow",
        branch: gitScenario === "changed"
          ? "codex/session-status-and-repository-review"
          : "main",
        operation:gitScenario==="merge"?"merge":null,
        changes:gitScenario==="merge"?Array.from({length:500},(_,i)=>({path:"file"+i+".ts",oldPath:null,source:"conflict" as const,status:"UU"})):
          gitScenario === "changed"
            ? [
                {
                  path: "README.md",
                  oldPath: null,
                  source: "unstaged",
                  status: "M",
                  added: 23,
                  removed: 8,
                },
                {
                  path: "notes.txt",
                  oldPath: null,
                  source: "untracked",
                  status: "?",
                  added: 40,
                },
              ]
            : [],
        watchPaths: [],
      },
    }
  : { loading: true };
const queryGit = () => ({
 history:params.has("history")?({offset=0,search}:{offset?:number;search?:string})=>Promise.resolve(search==="none"?{rows:[],more:false}:{
 rows:Array.from({length:offset?1:200},(_,i)=>{
 const n=201-offset-i;
 const id=(v:number)=>v.toString(16).padStart(40,"a");
 return {hash:id(n),parents:search?[id(n+500)]:n===201?[id(200),id(199)]:n>1?[id(n-1)]:[],subject:"提交记录 "+n,refs:n===201?"HEAD -> main":"",author:"Test",time:1700000000+n}
 }),more:!offset}):undefined,
 inspect:()=>Promise.resolve("更新文档\n\nREADME.md"),
  execute: gitScenario==="merge"?()=>Promise.resolve({text:JSON.stringify({base:"const x = 1;\nold\n",left:"const x = 1;\nlocal\n",right:"const x = 1;\nother\nextra\n",current:"const x = 1;\n<<<<<<< HEAD\nlocal\n=======\nother\nextra\n>>>>>>> topic\n"}),token:"v1",remoteOid:"",head:""}):params.has("git-actions") ? (action: {kind: string}) => Promise.resolve({
    text: action.kind === "remotes" ? "origin\n" : "@@ -1 +1 @@\n-old\n+new\n", token: "preview", head: "a", remoteOid: "",
  }) : undefined,
  branches: () => Promise.resolve([
    { name: "main", current: true, remote: false, upstream: "origin/main" },
    { name: "origin/demo", current: false, remote: true, upstream: null },
  ]),
  getSnapshot: () => gitState,
  subscribe: () => () => {},
  refresh: () => Promise.resolve(),
  invalidate: () => {},
});
const conversation = (
  <SessionView
    queryGit={queryGit}
    showComposerPet={isPetPreview && !params.has("no-pet")}
    openArchiveSettings={archive ? () => {
      document.documentElement.dataset.openedArchiveSettings = "true";
    } : undefined}
  />
);

// 私有工作区与项目共用前台会话，工作台切走时仅隐藏项目页。
function BorrowedSessionFixture() {
  const [borrowed, setBorrowed] = useState(false);
  const [{ workspace, ProjectPage, PrivatePage, projectBinding }] = useState(() => {
    const workspace = createStore(() => ({
      ...emptyWorkspace,
      activePath: path,
      privatePaths: ["D:/private"],
    }));
    const projectBinding = {
      ...binding,
      project: {
        ...binding.project,
        projects: { ...binding.project.projects, workspace },
      },
    };
    const deps = {
      skills: createStore(() => ({})),
      gitReview: createStore(() => ({})),
      extension: createStore(() => ({})),
      documentView: createStore(() => ({})),
      costume: costumeRack.store,
      watchActivity: () => () => {},
      openDiagnostics: () => {},
      openArchiveSettings: () => {},
      workbench: createGitWorkbench().workbench,
    };
    return {
      workspace,
      projectBinding,
      ProjectPage: createProjectPages(deps).find(p => p.id === projectConversationPageId)!.View,
      PrivatePage: createConversationPage(deps),
    };
  });
  const toggle = () => {
    workspace.setState({ activePath: borrowed ? path : "D:/private" });
    foreground.view.session.setState({
      activeSessionId: borrowed ? "sample" : "private",
      items: borrowed ? items : items.slice(0, 2),
    });
    setBorrowed(!borrowed);
  };
  return (
    <ProjectViewContext.Provider value={projectBinding}>
      <button type="button" className="fixed right-0 top-0 z-50" onClick={toggle}>
        {borrowed ? "返回项目" : "借用会话"}
      </button>
      <div className="h-screen" hidden={borrowed}>
        <ProjectPage project={path} />
      </div>
      {borrowed && <div className="h-screen"><PrivatePage /></div>}
    </ProjectViewContext.Provider>
  );
}

function setPreviewTool(isRunning: boolean) {
  if (!isPetBenchmark) {
    foreground.view.session.setState({
      isAgentRunning: isRunning,
      turnState: isRunning ? "running" : "idle",
    });
  }
  foreground.view.runtime.getState().handleSessionEvent({
    type: "tool_call_update",
    sessionId: "sample",
    toolCallId: "preview-tool",
    status: isRunning ? "in_progress" : "completed",
  });
}

const petQuestionId = "preview-pet-question";

function openPetQuestion() {
  void foreground.view.approval.getState().offerQuestions({
    sessionId: "sample",
    requestId: petQuestionId,
    callerName: null,
    questions: [
      {
        question: "先查看哪个目录？",
        header: "目录",
        multiSelect: false,
        options: [{ label: "源码", description: "查看项目源码" }],
      },
      {
        question: "需要一起查看测试吗？",
        header: "测试",
        multiSelect: false,
        options: [{ label: "需要", description: "也检查相关测试" }],
      },
    ],
  });
}

/** Codex 改文件审批：没有工具名，参数里有多行差异。 */
function ApprovalFixture() {
  const item = useStore(foreground.view.approval, (state) => state.pending[0]);
  useEffect(() => {
    void foreground.view.approval.getState().offerPermission({
      sessionId: "sample",
      toolCall: {
        toolCallId: "item_9",
        title: "修正拼写",
        kind: "edit",
        rawInput: {
          reason: "修正拼写",
          changes: [
            { path: "D:\\dev\\demo\\src\\a.ts", diff: "@@ -1,2 +1,2 @@\n-const nmae = 1;\n+const name = 1;\n export {};" },
            { path: "D:\\dev\\demo\\README.md", diff: "@@ -3 +3 @@\n-recieve\n+receive" },
          ],
        },
      },
      options: [
        { optionId: "allow_once", name: "本次允许", kind: "allow_once" },
        { optionId: "allow_always", name: "本会话允许", kind: "allow_always" },
        { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
      ],
    });
  }, []);
  return item?.kind === "permission" ? <ApprovalModal item={item} /> : null;
}

function PetPreview() {
  const [isPetEnabled, setPetEnabled] = useState(!params.has("no-pet"));
  const [previewPose, setPreviewPose] = useState<ComposerPetPose>();
  const { worn } = useStore(costumeRack.store);
  function selectPose(pose?: ComposerPetPose) {
    const approval = foreground.view.approval.getState();
    const question = approval.pending.find(
      (item) => item.kind === "questions" && item.requestId === petQuestionId,
    );
    if (question) approval.cancelQuestions(question.id);
    setPreviewPose(pose);
  }

  useEffect(() => {
    if (!isPetBenchmark) return;
    function togglePet(event: Event) {
      if (event instanceof CustomEvent && typeof event.detail === "boolean")
        setPetEnabled(event.detail);
    }
    function triggerTool(event: Event) {
      if (event instanceof CustomEvent && typeof event.detail === "boolean")
        setPreviewTool(event.detail);
    }
    function triggerTurn(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const state: unknown = event.detail;
      if (state !== "idle" && state !== "running" && state !== "waiting" && state !== "completed" && state !== "failed") return;
      foreground.view.session.setState({
        isAgentRunning: state === "running" || state === "waiting",
        isAwaitingUser: state === "waiting",
        turnState: state === "waiting" ? "running" : state,
      });
    }
    window.addEventListener("fixture-pet-enabled", togglePet);
    window.addEventListener("fixture-pet-tool", triggerTool);
    window.addEventListener("fixture-pet-turn", triggerTurn);
    return () => {
      window.removeEventListener("fixture-pet-enabled", togglePet);
      window.removeEventListener("fixture-pet-tool", triggerTool);
      window.removeEventListener("fixture-pet-turn", triggerTurn);
    };
  }, []);

  return (
    <div className="flex h-screen flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <ActionButton size="compact" tone={previewPose === undefined ? "primary" : "secondary"} onClick={() => selectPose(undefined)}>
          自动跟随
        </ActionButton>
        <ActionButton
          size="compact"
          tone="secondary"
          onClick={openPetQuestion}
        >
          打开问答卡片
        </ActionButton>
        {([
          ["resting", "待机趴姿"],
          ["typing", "用户输入"],
          ["thinking", "Agent 思考"],
          ["working", "执行工具"],
          ["waiting", "等待授权"],
          ["completed", "任务完成"],
          ["failed", "执行异常"],
          ["sleeping", "长时间空闲"],
        ] as const).map(([pose, label]) => (
          <ActionButton key={pose} size="compact" tone={previewPose === pose ? "primary" : "secondary"} onClick={() => selectPose(pose)}>
            {label}
          </ActionButton>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        {cloneElement(conversation, { showComposerPet: isPetEnabled, composerPetPose: previewPose, costume: worn })}
      </div>
    </div>
  );
}
const storageScenario = new URLSearchParams(location.search).get("storage-notice");
const { Monitor: StorageNoticeMonitor } = createStorageSettings(
  {
    storage: () => Promise.resolve([{
      id: "diagnostics.logs",
      label: "诊断日志",
      bytes: (storageScenario === "long" ? 1234567 : 101) * 1024 ** 2,
      count: 1,
      protected: 0,
      cleanable: true,
      exact: true,
    }, ...(storageScenario === "failure" ? [{
      id: "project.history:failure",
      label: "项目历史",
      error: "未保存，关闭后可能丢失。",
      bytes: 0,
      count: 0,
      protected: 0,
      cleanable: false,
    }] : [])]),
  },
  () => { document.documentElement.dataset.openedStorage = "true"; },
);

function ActivityRailSettingsFixture() {
  const isOpen = useWorkbenchUiValue((state) => state.overlay === "settings");
  return isOpen ? <SettingsPage /> : null;
}

export function RightPanelFixture() {
  const { Wrapper, workbench, git, review, documents } = createGitWorkbench();
  if (gitScenario) git.query = queryGit;
  const params = new URLSearchParams(location.search);
  const hasSettings = params.has("glass-motion");
  // 保留真实右栏、文件树和指针捕获，只替代测试目录的磁盘读取与监听。
  if (params.has("fusion")) {
    Object.assign(documents, { usesPointerFileDrag: true });
    documents.directory = (root) => Promise.resolve({
      entries: root === path ? ["src", "sample.ts"].map((name) => ({
        name, path: root + "/" + name, directory: name === "src", symlink: false,
      })) : [],
      truncated: false,
    });
    documents.watch = () => Promise.resolve(() => {});
  }
  if (hasSettings)
    for (const entry of workbenchSettings) workbench.register("settings", entry);
  useEffect(() => {
    if (hasSettings) return bindWorkbenchAppearance(document.documentElement, workbench.appearance);
  }, [hasSettings, workbench]);
  if (params.has("git-actions")) {
    git.diff = () =>
      Promise.resolve({
        patch: "@@ -1 +1 @@\n-old\n+new\n",
        notice: null,
        beforeContent: "old\n",
        afterContent: "new\n",
      });
  }
  const session = gitScenario
    ? cloneElement(conversation, { openGitReview: review.navigation.open })
    : conversation;
  const isProjectSetup = params.has("project-setup");
  const overviewProject = isProjectSetup ? null : path;
  const OverviewPage = isProjectSetup || params.has("project-overview")
    ? createProjectPages({
        skills: createStore(() => ({})),
        gitReview: createStore(() => ({})),
        extension: createStore(() => ({})),
        documentView: createStore(() => ({})),
        costume: costumeRack.store,
        watchActivity: () => () => {},
        openDiagnostics: () => {},
        openArchiveSettings: () => {},
        workbench,
      })[0]!.View
    : null;
  workbench.navigation
    .getState()
    .restoreContextView({
      contextPath: overviewProject,
      viewId: OverviewPage ? projectOverviewPageId : null,
    });
  if (OverviewPage || params.has("conversation-header")) {
    workbench.register("pages", {
      id: OverviewPage ? projectOverviewPageId : projectConversationPageId,
      default: true,
      View: OverviewPage ?? (() => conversation),
    });
    for (const header of projectHeaders) workbench.register("headers", header);
  }
  workbench.panels.getState().tool(path, "files");
  // 性能门禁用真实文稿服务，只替换 Desktop 原生打开入口。
  const editorUrl = (window as Window & { dividerEditorUrl?: string })
    .dividerEditorUrl;
  if (editorUrl && params.has("presentation")) {
    const host: PresentationHost = {
      open: () =>
        Promise.resolve({
          url: editorUrl,
          lease: new URL(editorUrl).searchParams.get("editor")!,
          readOnly: false,
        }),
      release: () => Promise.resolve(),
      readClipboardText: () => Promise.resolve(""),
      chooseCopyPath: () => Promise.resolve(null),
    };
    workbench.register("panels", {
      id: "presentation",
      View: () => (
        <PresentationEditor
          host={host}
          path="divider.pptx"
          isActive
          append={() => false}
        />
      ),
    });
    workbench.panels.getState().resize(path, 0.65);
  }
  if (params.has("presentation"))
    workbench.panels.getState().openTab(path, { id: "presentation-fixture", kind: "presentation" });
  const isPeekPanel = params.has("peek-panel");
  if (params.has("floating-chat"))
    workbench.panels.getState().fullViewOpen(path, "side-pane");
  else if (isPeekPanel)
    workbench.panels.getState().open(path);
  else
    workbench.panels.getState().collapse(path);
  if (params.has("activity-rail")) {
    const unread = createStore(() => ({ count: 101 }));
    workbench.register("sidebar", {
      id: "project-tree",
      label: "会话",
      Icon: MessageCircleIcon,
      hoverIconSrc: hoverConversationsIcon,
      unread: params.has("unread") ? {
        getCount: () => unread.getState().count,
        subscribe: unread.subscribe,
      } : undefined,
      View: () => (
        <p className="pl-3.5">
          <span>项目和会话列表</span>
          {params.has("unread") && (
            <ActionButton size="compact" tone="secondary" onClick={() => unread.setState({ count: 0 })}>查看会话</ActionButton>
          )}
        </p>
      ),
    });
    workbench.register("sidebar", {
      id: "workflow",
      label: "工作流",
      Icon: WorkflowIcon,
      hoverIconSrc: hoverWorkflowIcon,
      View: () => <p className="px-2">当前项目的工作流</p>,
    });
    if (params.has("activity-rail-icons")) {
      workbench.register("sidebar", {
        id: "task-board",
        label: "任务看板",
        Icon: KanbanIcon,
        hoverIconSrc: hoverTaskBoardIcon,
        View: () => null,
      });
      workbench.register("sidebar", {
        id: "scheduled-tasks",
        label: "自动任务",
        Icon: ClockIcon,
        hoverIconSrc: hoverScheduledTasksIcon,
        unread: { getCount: () => 15, subscribe: () => () => {} },
        View: () => null,
      });
      workbench.register("sidebar", {
        id: "plugin-management",
        label: "插件管理",
        Icon: PuzzleIcon,
        hoverIconSrc: hoverPluginManagementIcon,
        View: () => null,
      });
      workbench.register("sidebar", {
        id: "code-review",
        label: "代码审查",
        Icon: FileSearchIcon,
        hoverIconSrc: hoverCodeReviewIcon,
        View: () => null,
      });
    }
    if (params.has("usage")) {
      workbench.register("settings", createUsageSettingsEntry([]));
      workbench.register("sidebarFooters", {
        id: "account-profile",
        View: ({ Footer }) => <Footer badge={{ name: "示例用户", avatar: "A", tooltip: "打开账号菜单" }} />,
      });
    }
    workbench.register("overlays", {
      id: "storage-notice",
      scope: "sidebar",
      View: ({ collapsed }) => params.has("storage-notice") ? <StorageNoticeMonitor collapsed={collapsed} /> : collapsed ? null : (
        <div role="status" className={`px-3 ${sidebarFooterInset}`}>
          <SidebarFooterRow>存储超阈值</SidebarFooterRow>
        </div>
      ),
    });
  }
  const workspace = (
    <div className="flex h-full flex-col">
      <ContextBar />
      <ToastHost />
      {(params.has("activity-rail-icons") || hasSettings) && <ActivityRailSettingsFixture />}
      {isPeekPanel && (
        <div className="px-3 py-2">
          <ActionButton size="compact" tone="secondary" onClick={openPetQuestion}>
            打开问答卡片
          </ActionButton>
        </div>
      )}
      {archive && (
        <div className="bg-base px-2 py-1">
          <ActionButton size="compact" tone="secondary" onClick={() => void archive.getState().archiveWithNotice(path, "sample")}>
            演示归档
          </ActionButton>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <PanelWorkspace project={path} enabled>
          {params.has("floating-chat") || isPeekPanel ? (
            <FullViewHost project={path}>{conversation}</FullViewHost>
          ) : OverviewPage ? (
            <OverviewPage project={overviewProject} />
          ) : session}
        </PanelWorkspace>
      </div>
    </div>
  );
  return (
    <Wrapper>
      <div className="h-screen">
        {params.has("workbench") ? (
          <WorkbenchShell>{workspace}</WorkbenchShell>
        ) : (
          workspace
        )}
      </div>
    </Wrapper>
  );
}

if (new URLSearchParams(location.search).has("appearance"))
  bindSecondaryWindowAppearance(document.documentElement);

const NavigationDetails = params.has("row-audit")
  ? (await import("./navigationDetailsFixture.tsx")).NavigationDetails
  : null;

const fileReferenceFixture = params.has("file-references")
  ? {
      showToast({ message }: { message: string }) {
        document.body.dataset.transferWarning = message;
      },
      fileReferences: {
        async stat(path: string) {
          if (params.has("slow-stat")) await new Promise(resolve => setTimeout(resolve, 160));
          if (params.has("fail-stat") && path.endsWith("/sample.ts")) throw new Error("unavailable");
          return Promise.resolve({
            path,
            name: path.split("/").at(-1) ?? path,
            directory: path.endsWith("/src"),
            symlink: false,
          });
        },
        preview: () => Promise.reject(new Error("此场景只验证路径引用")),
      },
      openPath: () => Promise.resolve(true),
    }
  : undefined;

import {GitHistory} from "../../src/plugins/git/ui/GitHistory.tsx";
createRoot(document.getElementById("root")!).render(
 params.has("history-wide")?<div className="flex h-screen flex-col bg-base text-ink"><GitHistory query={queryGit()} revision={1}/></div>:
  <ProjectViewContext.Provider value={binding}>
    <ProjectPreferencesContext.Provider value={preferences}>
      {(params.has("model-brand-icons") || params.has("native-tasks")) && <HintTooltip />}
      {params.has("approval") && <ApprovalFixture />}
      {params.has("borrow-session") ? <BorrowedSessionFixture /> : NavigationDetails ? <NavigationDetails /> : params.has("right-panel") ? (
        <ConversationDocumentContext.Provider value={fileReferenceFixture}>
          <RightPanelFixture />
        </ConversationDocumentContext.Provider>
      ) : isPetPreview ? (
        <PetPreview />
      ) : params.has("stream-playback") ? (
        <WorkbenchContext.Provider value={streamWorkbench}>
          <div className="h-screen">{conversation}</div>
        </WorkbenchContext.Provider>
      ) : (
        <ConversationDocumentContext.Provider value={fileReferenceFixture}>
          {params.has("fusion") && (
            <aside className="fixed right-2 top-10 z-20 w-48 bg-surface">
              <StrictMode>
                <FileTreeRow
                  layout="static"
                  row={{ type:"file", path:"D:/status-overlay/sample.ts", key:"sample.ts", name:"sample.ts", depth:0, expanded:false, loaded:true, loading:false, error:null }}
                  selected={false} gitStatus={null} directoryGitStatuses={[]}
                  root="D:/status-overlay" relativePath="sample.ts"
                  handlers={{ usesPointerDrag:true, onSelect() {}, onToggleDirectory() {}, onOpenFile() {}, onOpenContextMenu() {} }}
                />
              </StrictMode>
            </aside>
          )}
          <div className="h-screen">{conversation}</div>
        </ConversationDocumentContext.Provider>
      )}
    </ProjectPreferencesContext.Provider>
  </ProjectViewContext.Provider>,
);
import {
  SidebarFooterRow,
  sidebarFooterInset,
} from "../../src/shared/ui/SidebarFooterRow.tsx";
