/** 会话显示在插件页面上时，右侧边栏里写的批注归到那段对话。 */
import { createStore } from "zustand/vanilla";
import { beforeEach, expect, it, vi } from "vitest";
import { webviewStorage } from "../../../../src/plugins/host/storage/storage.ts";
import { createAnnotationDraftStore } from "../../../../src/plugins/project/composer/annotationDraftStore.ts";
import { createAnnotationEditing } from "../../../../src/plugins/project/composer/annotationEditing.ts";
import { composerScopeKey } from "../../../../src/plugins/project/composer/scope.ts";
import type { DocumentAnnotation } from "../../../../src/shared/annotations/types.ts";

const home = "C:/data/supervisor";
const project = "D:/dev/shop";
beforeEach(() => localStorage.clear());

it("批注存进对话的草稿，存完不离开页面；还回去之后照旧归项目会话", async () => {
  const drafts = createAnnotationDraftStore(webviewStorage).service;
  const workspace = createStore(() => ({ activePath: home }));
  const session = createStore(() => ({
    openingSessionId: null,
    activeSessionId: "s-1",
    agentKey: "agent",
    isBound: true,
  }));
  const showConversation = vi.fn();
  const startNewSession = vi.fn();
  const { editor, place } = createAnnotationEditing(
    drafts,
    workspace as never,
    session as never,
    { showConversation, startNewSession },
  );
  const moved = vi.fn();
  editor.subscribeTarget(moved);
  const outside = editor.current(project);

  place({ project, draftOwner: "m-1" });
  expect(moved).toHaveBeenCalledOnce();
  const target = editor.current(project)!;
  expect(target).not.toBe(outside);
  const annotation = {
    id: "a1",
    project,
    path: `${project}/a.md`,
    source: false,
    quote: "目标",
    prefix: "",
    suffix: "",
    offset: 0,
    revision: "r",
    comment: "这里改一下",
  } satisfies DocumentAnnotation;
  expect(editor.upsert(target, annotation)).toBeNull();
  const scope = composerScopeKey(home, "s-1", "agent", "m-1");
  expect(drafts.getState().drafts[scope]?.annotations).toEqual([annotation]);
  await editor.showAfterSave(project, target);
  expect(showConversation).not.toHaveBeenCalled();
  expect(startNewSession).not.toHaveBeenCalled();
  // 别的项目不受影响。
  expect(editor.current("D:/dev/other")).not.toBe(target);

  place(null);
  expect(editor.current(project)).toBe(outside);
});
