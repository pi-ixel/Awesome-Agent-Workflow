/** 回复引用验收页：真实的会话视图、草稿和发送，回复里有代码、表格、公式和长历史。 */
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { createAnnotationDraftStore } from "../../src/plugins/project/composer/annotationDraftStore.ts";
import { createProjectComposer } from "../../src/plugins/project/composer/service.ts";
import { createConversationExpansion } from "../../src/plugins/project/conversation/expansion.ts";
import { createProjectForeground } from "../../src/plugins/project/conversation/foreground.ts";
import type { SessionItem } from "../../src/plugins/project/conversation/types.ts";
import { ConversationDocumentContext } from "../../src/plugins/project/conversation/ui/documentView.ts";
import { SessionView } from "../../src/plugins/project/conversation/ui/SessionView.tsx";
import type { SessionStatusViewState } from "../../src/plugins/project/types.ts";
import {
  ProjectViewContext,
  type ProjectViewBinding,
} from "../../src/plugins/project/ui/bindings/projectView.tsx";
import { ProjectPreferencesContext } from "../../src/plugins/project/ui/preferencesView.tsx";
import { emptyWorkspace } from "../../src/plugins/project/workspace/types.ts";
import { bindSecondaryWindowAppearance } from "../../src/plugins/workbench/appearance/windowAppearance.ts";
import { HintTooltip } from "../../src/shared/ui/controls/HintTooltip.tsx";
import { createTestProjectPreferences } from "../helpers/projectPreferences.tsx";
import "../../src/shared/styles/index.css";

const params = new URLSearchParams(location.search);
if (params.has("appearance")) {
  bindSecondaryWindowAppearance(document.documentElement);
} else {
  document.documentElement.classList.toggle(
    "theme-warm",
    params.get("theme") !== "dark",
  );
}

const path = "D:/reply-quotes";
const reply = (id: string, text: string): SessionItem => ({
  kind: "assistant",
  id,
  text,
  isStreaming: false,
  createdAt: "",
});
const ask = (id: string, text: string): SessionItem => ({
  kind: "user",
  id,
  text,
  createdAt: "",
});
const history = Array.from(
  { length: Number(params.get("rounds") ?? 12) },
  (_, index) => [
    ask(`user-${index}`, `检查第 ${index + 1} 个模块`),
    reply(
      `reply-${index}`,
      "这个模块的入口和导出都已核对，没有发现未使用的依赖。\n\n```ts\n" +
        "export const ready = true;\n".repeat(16) +
        "```",
    ),
  ],
).flat();
const items: SessionItem[] = [
  ask("user-plan", "登录接口偶尔超时，帮我看看怎么改"),
  reply("note", "我先看一下重试逻辑，旧版在超时后会立刻重试三次。"),
  {
    kind: "thought",
    id: "thought",
    text: "核对调用方",
    isStreaming: false,
    startedAt: 1,
    endedAt: 2,
  },
  reply(
    "plan",
    [
      "建议分两步改：",
      "",
      "1. 把 `retryCount` 从 3 改成 **2**，并在两次之间等待。",
      "2. 超时上限改成 `5` 秒，超过后直接返回缓存结果。",
      "",
      "等待时间按 $t = 2^n$ 计算，避免同时重试。",
      "",
      "| 参数 | 现在 | 建议 |",
      "| --- | --- | --- |",
      "| 重试次数 | 3 | 2 |",
      "| 超时 | 30 秒 | 5 秒 |",
      "",
      "```ts",
      "const delay = 2 ** attempt;",
      "await wait(delay);",
      "```",
      "",
      "返回缓存结果会让用户看到最多一分钟前的数据，如果登录状态要求实时，就不要走缓存。",
    ].join("\n"),
  ),
  ...history,
  ask("user-last", "都查完了吗"),
  reply(
    "last",
    params.has("long")
      ? "这一段用来检查选区过长。".repeat(1200)
      : "都查完了。登录模块的重试逻辑需要改，其余模块保持不变。",
  ),
];

const foreground = createProjectForeground();
foreground.view.session.setState({
  items,
  isBound: true,
  activeSessionId: "sample",
  agentKey: "preview",
});
foreground.view.session.getState().bindSession({
  prompt: (text) => {
    document.documentElement.dataset.sent =
      typeof text === "string" ? text : JSON.stringify(text);
    return Promise.resolve({ stopReason: "end_turn" as const });
  },
  cancel: () => {},
});
const storage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
  removeItem: (key: string) => localStorage.removeItem(key),
};
const drafts = createAnnotationDraftStore(storage);
const composer = createProjectComposer(storage);
const preferences = createTestProjectPreferences();
if (params.has("conclusion")) preferences.setMessageStreamMode("conclusion");

const binding = {
  project: {
    projects: {
      workspace: createStore(() => ({ ...emptyWorkspace, activePath: path })),
    },
    drafts: { annotationDrafts: drafts.composer, composer: composer.service },
    interactions: { forms: createStore(() => ({ pending: [] })) },
    sessions: {},
    conversation: {
      foreground: foreground.snapshot,
      expansion: createConversationExpansion(),
      send: (_owner: unknown, text: string) =>
        foreground.view.session.getState().sendPrompt(text),
      statusView: createStore<SessionStatusViewState>(
        () =>
          ({
            mode: "hidden",
          }) as unknown as SessionStatusViewState,
      ),
      setStatusMode: () => {},
    },
  },
  navigation: {
    page: createStore(() => ({ contextPath: path, overlayOpen: false })),
  },
  isActive: () => true,
} as unknown as ProjectViewBinding;

createRoot(document.getElementById("root")!).render(
  <ProjectViewContext.Provider value={binding}>
    <ProjectPreferencesContext.Provider value={preferences}>
      <ConversationDocumentContext.Provider
        value={{
          showToast: ({ message }) => {
            document.documentElement.dataset.toast = message;
          },
        }}
      >
        <HintTooltip />
        <div className="h-screen">
          <SessionView />
        </div>
      </ConversationDocumentContext.Provider>
    </ProjectPreferencesContext.Provider>
  </ProjectViewContext.Provider>,
);
