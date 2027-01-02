import type { Context } from "cordis";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  isAbsolutePath,
  isRemoteProjectPath,
  pathKey,
  pathName,
} from "../../../shared/panelPaths.ts";
import type { PresentationHandle } from "../../host/service.ts";
import { PresentationEditor } from "./PresentationEditor.tsx";
import type { PanelTab } from "../../workbench/types.ts";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import pptxSkill from "../skills/pptx/SKILL.md?raw";
import {
  annotationPrefix,
  isPresentation,
  presentationPanel as panelId,
  selectPresentation,
} from "../skills/pptx/target.ts";

export const name = "office-workbench";
export const inject = ["office", "workbench", "project"];
const emptyTabs: readonly PanelTab[] = [];

type UnsavedPresentations = ReadonlyMap<symbol, string>;

function PresentationTabIcon({
  path,
  unsaved,
}: {
  readonly path: string;
  readonly unsaved: StoreApi<UnsavedPresentations>;
}) {
  const key = pathKey(path);
  const dirty = useStore(unsaved, (entries) =>
    [...entries.values()].includes(key),
  );
  return (
    <span className="relative inline-flex">
      <FileDisplayIcon name="powerpoint" className="ui-icon-16 shrink-0" />
      {dirty && (
        <span
          role="img"
          aria-label="未保存"
          className="absolute -right-0.5 -top-0.5 size-1.5 rounded-pill bg-ink"
        />
      )}
    </span>
  );
}

export function apply(ctx: Context): void {
  const host = ctx.office.presentation;
  if (!host) return;
  const unsaved = createStore<UnsavedPresentations>(() => new Map());
  const onDirty = (path: string, source: symbol, dirty: boolean) => {
    const previous = unsaved.getState();
    const key = dirty ? pathKey(path) : undefined;
    if (previous.get(source) === key) return;
    const next = new Map(previous);
    if (key === undefined) next.delete(source);
    else next.set(source, key);
    unsaved.setState(next, true);
  };
  const append = (path: string, handle: PresentationHandle, text: string) =>
    !handle.readOnly &&
    !!handle.executable &&
    !!handle.sessionFile &&
    ctx.project.drafts.composer.prefill(
      `${annotationPrefix}${JSON.stringify(path)}\n${text}`,
    );
  const skills = ctx.project?.conversation?.promptSkills;
  if (skills)
    ctx.effect(
      () =>
        skills.register({
          command: "pptx",
          description: "新建或编辑 PPTX",
          prepare(text, { workspacePath, cwd, isCurrent }) {
            const panels = ctx.workbench.panels.getState();
            const target = selectPresentation(
              text,
              cwd,
              panels.projects[pathKey(workspacePath)],
            );
            if (!target) return;
            return (async () => {
              if (isRemoteProjectPath(workspacePath) || !isAbsolutePath(cwd)) {
                return {
                  text: `${text}\n\n此会话无法编辑本机 PPTX。请用户切换到本机项目。`,
                };
              }
              if ("choices" in target) {
                const choices = target.choices.length
                  ? `\n候选文件：\n${target.choices.join("\n")}`
                  : "";
                return {
                  text: `${text}\n\n${target.reason ?? "未确定可编辑的 PPTX。先请用户明确本机 .pptx 文件路径，或确认要新建。"}当前没有 PPTX 会话，请等待用户明确目标。${choices}`,
                };
              }
              const { path, createDraft, canRecoverDraft } = target;
              if (!isPresentation(path) || isRemoteProjectPath(path))
                throw new Error("请选择本机 PPTX 文件");
              const handle = await (createDraft
                ? host.open(path, true)
                : host.open(path).catch((error: unknown) => {
                    if (canRecoverDraft && isCurrent())
                      return host.open(path, true);
                    throw error;
                  }));
              const release = () => host.release(handle.lease);
              try {
                if (
                  handle.readOnly ||
                  !handle.executable ||
                  !handle.sessionFile
                )
                  throw new Error("演示文稿没有可编辑的会话");
                if (isCurrent())
                  ctx.workbench.panels.getState().openTab(
                    workspacePath,
                    {
                      id: `${panelId}:${pathKey(path)}`,
                      kind: panelId,
                      data: {
                        path,
                        createDraft: createDraft || canRecoverDraft,
                      },
                    },
                    isCurrent,
                  );
                return {
                  text: `${text}\n\n<desktop-pptx-skill>\n${pptxSkill}\nCLI 路径：${handle.executable}\n会话描述文件：${handle.sessionFile}\n目标文档：${path}\n</desktop-pptx-skill>`,
                  release,
                };
              } catch (error) {
                await release();
                throw error;
              }
            })();
          },
        }),
      "office:pptx-skill",
    );
  ctx.effect(
    () =>
      ctx.workbench.register("pathResolvers", {
        id: "office-pptx",
        label: "在演示文稿编辑器打开",
        supports: (target) =>
          target.kind === "file" && isPresentation(target.path),
        resolve: (target) => ({
          id: `${panelId}:${pathKey(target.path)}`,
          kind: panelId,
          data: { path: target.path },
        }),
      }),
    "office:path-resolver",
  );
  ctx.effect(
    () =>
      ctx.workbench.register("panels", {
        id: panelId,
        keepMounted: true,
        present(tab) {
          const path = tab.data?.path;
          if (tab.kind === panelId && isPresentation(path))
            return {
              title: pathName(path),
              tooltip: path,
              typeLabel: isRemoteProjectPath(path)
                ? "只读演示文稿"
                : "演示文稿",
              icon: <PresentationTabIcon path={path} unsaved={unsaved} />,
            };
        },
        View({ project, tab, visible }) {
          const tabs = useStore(
            ctx.workbench.panels,
            (state) => state.projects[pathKey(project)]?.tabs ?? emptyTabs,
          );
          return tabs.map((entry) => {
            const path = entry.data?.path;
            if (entry.kind !== panelId || !isPresentation(path)) return null;
            const isActive = visible && tab?.id === entry.id;
            return (
              <div
                key={entry.id}
                hidden={!isActive}
                className="absolute inset-0"
              >
                <PresentationEditor
                  tabId={entry.id}
                  host={host}
                  path={path}
                  createDraft={entry.data?.createDraft === true}
                  isActive={isActive}
                  append={(handle, text) => append(path, handle, text)}
                  onDirty={onDirty}
                />
              </div>
            );
          });
        },
      }),
    "office:presentation-panel",
  );
}
