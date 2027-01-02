import { navigationPreference } from "../../src/shared/navigationPreference.ts";
import { Settings as VoiceSettings } from "../../src/plugins/voiceInput/ui/Settings.tsx";
import { createRoot } from "react-dom/client";
import { Disclosure } from "../../src/shared/ui/Disclosure.tsx";
import { BrandLoading } from "../../src/shared/ui/BrandLoading.tsx";
import { useEffect, useState, useSyncExternalStore } from "react";
import { MarkdownAppearance } from "../../src/shared/ui/markdown/theme.ts";
import { MarkdownSystemBrowser } from "../../src/shared/ui/markdown/systemBrowser.ts";
import { observeAppearance } from "../../src/shared/ui/observeAppearance.ts";
import { FileDisplayIcon } from "../../src/shared/ui/file-icons/fileDisplay.tsx";
import { ICON_VARIANTS } from "../../src/shared/ui/file-icons/fileDisplayHelpers.ts";
import { composerFieldClass, fieldSurfaceClass, settingsInputClass, settingsNumberInputClass, settingsTextareaClass } from "../../src/shared/ui/inputStyles.ts";
import { SelectionFixture } from "./selectionFixture.tsx";
import { FileTreeRow } from "../../src/plugins/documents/ui/file-tree/FileTreeRow.tsx";
import {
  bindWorkbenchAppearance,
  createWorkbenchAppearance,
} from "../../src/plugins/workbench/appearance/appearance.ts";
import {
  bindSecondaryWindowAppearance,
  publishWorkbenchAppearance,
} from "../../src/plugins/workbench/appearance/windowAppearance.ts";
import type { WorkbenchService } from "../../src/plugins/workbench/service.ts";
import { WorkbenchContext } from "../../src/plugins/workbench/ui/bindings/react.ts";
import { createEditorPreferences } from "../../src/plugins/workbench/appearance/editorPreferences.ts";
import { createConfigurationScope } from "../../src/plugins/configuration/storage/records.ts";
import { CodeDisplaySettings, EditorSettings } from "../../src/plugins/workbench/ui/EditorSettings.tsx";
import { formatRemoteProjectPath } from "../../src/shared/panelPaths.ts";
import { workbenchSettings } from "../../src/plugins/workbench/ui/settingsContributions.tsx";
import { EmptyState } from "../../src/shared/ui/EmptyState.tsx";
import { ActionButton, Checkbox, rowSelectedClass } from "../../src/shared/ui/controls.tsx";
import { CopyButton } from "../../src/shared/ui/CopyButton.tsx";
import { IconButton } from "../../src/shared/ui/IconButton.tsx";
import { NavigationRow } from "../../src/shared/ui/NavigationRow.tsx";
import { RefreshButton } from "../../src/shared/ui/controls/RefreshButton.tsx";
import { SettingsIcon } from "../../src/shared/ui/icons.tsx";
import { SettingRow } from "../../src/shared/ui/SettingsPageParts.tsx";
import "../../src/shared/styles/index.css";

const appearance = createWorkbenchAppearance({
  read: () => null,
  update: () => {},
  subscribe: () => () => {},
  dispose: () => {},
});
const secondary = new URLSearchParams(location.search).has("secondary");
if (secondary) {
  bindSecondaryWindowAppearance(document.documentElement);
} else {
  bindWorkbenchAppearance(document.documentElement, appearance);
  publishWorkbenchAppearance(appearance);
}

const snapshot = {
  about: new URLSearchParams(location.search).has("setting-rows")
    ? [{ id: "sample-version", label: "构建版本", Value: () => <span>{"0123456789abcdef".repeat(5)}</span> }]
    : [],
};
const workbench = {
  appearance,
  getSnapshot: () => snapshot,
  subscribe: () => () => {},
} as unknown as WorkbenchService;
// The isolated fixture exercises SSH-specific preferences without connecting to a host.
function editorSurface() {
  let record: string | null = null;
  const owner = createEditorPreferences(createConfigurationScope({
    getItem: () => record,
    setItem: (_, value) => { record = value; },
  }, "editor-fixture"));
  owner.service.enable("autoSave", "remoteAutoSave", "font", "tabSize", "softWrap");
  const state = { contextPath: formatRemoteProjectPath("fixture", "/sample") };
  return {
    ...workbench,
    navigation: { getState: () => state, subscribe: () => () => {} },
    editorPreferences: owner.service,
  } as unknown as WorkbenchService;
}
const editorWorkbench = editorSurface();
const { View: GeneralSettings } = workbenchSettings.find(
  (entry) => entry.id === "general",
)!;
const terminalParams = new URLSearchParams(location.search);
const terminalFixtures = terminalParams.has("terminal") || terminalParams.has("terminal-dock")
  ? await import("./terminalAppearanceFixture.tsx")
  : null;
const TerminalFixture = terminalParams.has("terminal-dock")
  ? terminalFixtures?.TerminalDockFixture
  : terminalFixtures?.TerminalAppearanceFixture;
const BrowserFixture = terminalParams.has("browser-appearance")
  ? (await import("./browserAppearanceFixture.tsx")).BrowserAppearanceFixture
  : null;
if (terminalParams.has("navigation-available")) navigationPreference.supported();
const updateFixtures = terminalParams.has("update-button") || terminalParams.has("update-settings") || terminalParams.has("switch-settings")
  ? await import("./updateButtonFixture.tsx")
  : null;
const UpdateFixture = terminalParams.has("switch-settings")
  ? updateFixtures?.SwitchSettingsFixture
  : terminalParams.has("update-settings")
  ? updateFixtures?.UpdateSettingsFixture
  : updateFixtures?.UpdateButtonFixture;
const AdditionalSwitchFixture = terminalParams.has("additional-switches")
  ? (await import("./additionalSwitchFixture.tsx")).AdditionalSwitchFixture
  : null;
const AnnotationSummaryFixture = terminalParams.has("annotation-summary")
  ? (await import("./annotationSummaryFixture.tsx")).AnnotationSummaryFixture
  : null;
const FeedbackFixture = terminalParams.has("feedback-controls")
  ? (await import("./feedbackFixture.tsx")).FeedbackFixture
  : null;
const StatusFixture = terminalParams.has("status-controls")
  ? (await import("./statusFixture.tsx")).StatusFixture
  : null;
const linkSample = new URLSearchParams(location.search).has("links");
const replyPathSample = terminalParams.has("reply-paths");
const isUnifiedDiff = terminalParams.has("git-unified");
const GitNavigationFixture = terminalParams.has("git-navigation") || isUnifiedDiff
  ? (await import("./gitNavigationFixture.tsx")).GitNavigationFixture
  : null;
const MarkdownView = (linkSample || replyPathSample || new URLSearchParams(location.search).has("markdown"))
  ? (await import("../../src/shared/ui/MarkdownView.tsx")).MarkdownView
  : null;

function reportSampleFile(path: string, line?: number) {
  document.documentElement.dataset.openedFile = path;
  document.documentElement.dataset.openedLine = String(line ?? "");
}
function reportSampleLink(url: string) {
  document.documentElement.dataset.openedUrl = url;
  return Promise.resolve();
}
const sampleChecks: string[] = [];
function verifyReplyPath(_root: string, path: string) {
  sampleChecks.push(path);
  document.documentElement.dataset.replyFileChecks = sampleChecks.join(",");
  return Promise.resolve({ path, kind: "file" as const });
}
const replyPathFiles = { root: "/project", verify: verifyReplyPath, open: reportSampleFile };

async function refreshSample() {
  const response = await fetch("/tests/visual/uiScaleFixture.html?sample-refresh");
  if (!response.ok) throw new Error("读取失败，请重试");
}
function readSecondaryMarkdownAppearance() {
  const root = document.documentElement;
  return {
    theme: root.classList.contains("theme-warm") ? ("warm" as const) : ("dark" as const),
    uiFontSize: Number.parseFloat(root.style.getPropertyValue("--ui-font-size")) || 14,
  };
}

function MarkdownSample() {
  const preferences = useSyncExternalStore(listener => appearance.subscribe(listener), appearance.getSnapshot);
  const [mirrored, setMirrored] = useState(readSecondaryMarkdownAppearance);
  useEffect(() => {
    if (!secondary) return;
    const sync = () => setMirrored(readSecondaryMarkdownAppearance());
    sync();
    return observeAppearance(document.documentElement, sync);
  }, []);
  return MarkdownView && (
    <MarkdownAppearance value={secondary ? mirrored : preferences}>
      {terminalParams.has("file-chips") ? (
        <section aria-label="正文文件引用" className="bg-base p-3">
          <MarkdownView replyFiles={{
            ...replyPathFiles,
            verify: (root, path) => path === "/pptx" ? Promise.resolve(null) : verifyReplyPath(root, path),
          }} fileRoot="/project" text={[
            "请在 Desktop 中**重新打开** `演示文稿-1750a198.pptx` 的编辑草稿，并保持打开状态。然后重新发起一次 `/pptx` 即可。",
            "长文件名示例 `超级单兵_研发工作方式升级_董事长汇报_03版式保留与推导补充.pptx`",
            "相关文件 [项目周报.docx](./项目周报.docx) `交付进度.xlsx` `验收清单.pdf`",
          ].join("\n\n")} />
        </section>
      ) : replyPathSample ? (
        <div aria-label="可滚动的路径示例" className="h-40 overflow-y-auto">
          <MarkdownView
            replyFiles={replyPathFiles}
            fileRoot="/project"
            text={[
              "文件 src/main.ts:8，再次引用 src/main.ts:13，孤立符号 `/`。",
              ...Array.from({ length: 18 }, () => "滚动后继续阅读。"),
              "[远程路径](/home/user/demo.md#L5)",
            ].join("\n\n")}
          />
        </div>
      ) : terminalParams.has("signed-link") ? (
        <MarkdownView
          replyFiles={{ root: "/project" }}
          onOpenExternal={reportSampleLink}
          text={"https://example.org/report?a[]=1&amp;b=A+B&range=$5-$10&sig=abc_"}
        />
      ) : terminalParams.has("system-browser") ? (
        <MarkdownSystemBrowser.Provider value={reportSampleLink}>
          <MarkdownView text="[工作流文档](https://example.org/guide) 和 http://localhost:5173/demo" />
        </MarkdownSystemBrowser.Provider>
      ) : linkSample ? (
        <MarkdownView fileRoot="/project" onOpenFile={reportSampleFile} onOpenExternal={reportSampleLink}
          replyFiles={{
            root: "/project",
            verify: (_root, path) => Promise.resolve(
              path === "/project/README.md" || path === "D:/outside/sample.html"
                ? { path, kind: "file" }
                : null,
            ),
            open: reportSampleFile,
          }}
          text={"[项目说明](./README.md) 与 [外部文档](https://example.org/guide)，或打开 `D:\\outside\\sample.html`。\n\n~~~text\n  README.md:12  \n说明文字\n~~~"} />
      ) : <MarkdownView text={"~~~mermaid\nflowchart LR\n Draft[草稿] --> Done[完成]\n~~~"} />}
    </MarkdownAppearance>
  );
}

createRoot(document.querySelector("#root")!).render(
  <WorkbenchContext.Provider value={workbench}>
    <main className="@container/settings grid max-w-2xl gap-2 p-4">
      {!secondary && <GeneralSettings active />}
      {terminalParams.has("voice-settings") && <VoiceSettings host={{devices:()=>Promise.resolve([]),start:()=>Promise.resolve(),control:()=>Promise.resolve()}}/>}
      {terminalParams.has("brand-mark") && <BrandLoading hint="正在打开工作区" />}
      {new URLSearchParams(location.search).has("actions") && (
        <section aria-label="命令按钮" className="grid grid-cols-2 gap-2 bg-surface p-4">
          {(["primary", "secondary", "ghost", "danger", "danger-solid", "media"] as const).map(tone => (
            <div key={tone} data-testid={tone + "-surface"}
              className={`flex flex-wrap gap-2 p-1 ${tone === "media" ? "bg-overlay-shade" : "bg-surface"}`}>
              <ActionButton tone={tone} size="compact">{tone}</ActionButton>
              <ActionButton tone={tone} size="compact" disabled>{tone} 禁用</ActionButton>
            </div>
          ))}
        </section>
      )}
      {terminalParams.has("default-actions") && (
        <section aria-label="常规尺寸" className="flex flex-wrap items-center gap-2">
          <ActionButton tone="secondary">重新识别</ActionButton>
          <ActionButton tone="secondary" size="regular">核对目录</ActionButton>
          <ActionButton tone="primary">确认</ActionButton>
          <ActionButton tone="danger">删除</ActionButton>
        </section>
      )}
      {terminalParams.has("command-feedback") && (
        <section aria-label="命令状态" className="grid min-w-0 gap-3 bg-surface p-3 text-ink">
          {(["default", "toolbar"] as const).map(appearance => (
            <div key={appearance} role="group" aria-label={appearance} className="flex flex-wrap items-center gap-2 py-1">
              {(["compact", "standard", "dialog", "rail", "large", "floating"] as const).map(size => (
                <IconButton key={size} aria-label={size} iconSize={size} appearance={appearance}>
                  <SettingsIcon />
                </IconButton>
              ))}
              <IconButton aria-label="禁用" appearance={appearance} disabled><SettingsIcon /></IconButton>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <RefreshButton label="刷新列表" onRefresh={refreshSample} showLabel />
            <CopyButton label="复制发布说明" getText={() => "发布前检查通过"} />
            <CopyButton label="复制版本" getText={() => "0.1.52"} iconOnly />
          </div>
        </section>
      )}
      {TerminalFixture && <TerminalFixture />}
      {BrowserFixture && <BrowserFixture />}
      {UpdateFixture && <UpdateFixture />}
      {terminalParams.has("update-settings") && (
        <WorkbenchContext.Provider value={editorWorkbench}>
          <CodeDisplaySettings />
          <EditorSettings />
        </WorkbenchContext.Provider>
      )}
      {AdditionalSwitchFixture && <AdditionalSwitchFixture />}
      {AnnotationSummaryFixture && <AnnotationSummaryFixture />}
      {FeedbackFixture && <FeedbackFixture />}
      {StatusFixture && <StatusFixture />}
      {MarkdownView && <MarkdownSample />}
      {GitNavigationFixture && <GitNavigationFixture unified={isUnifiedDiff} />}
      {new URLSearchParams(location.search).has("navigation-rows") && (
        <section aria-label="共享导航行" className="grid gap-2 bg-surface p-2 text-ink">
          {(["list", "tree", "choice", "compound", "launcher"] as const).map((layout) => (
            <div key={layout} data-testid={layout} className="grid min-w-0">
              {(["默认", "选中", "禁用"] as const).map((state) => {
                const isSelected = state === "选中";
                const row = (
                  <NavigationRow
                    key={state}
                    layout={layout}
                    aria-current={isSelected ? "location" : undefined}
                    disabled={state === "禁用"}
                    className={layout === "compound" ? "min-h-8 items-center gap-2 px-2 text-ui-sm" : ""}
                  >
                    <SettingsIcon className="ui-icon-16 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate">{state}</span>
                  </NavigationRow>
                );
                return layout === "compound" ? (
                  <div key={state} className={`flex rounded-md ${isSelected ? rowSelectedClass : "has-[:enabled:hover]:bg-surface-hover"}`}>
                    {row}
                  </div>
                ) : row;
              })}
            </div>
          ))}
        </section>
      )}
      {new URLSearchParams(location.search).has("syntax") && (
        <pre aria-label="代码高亮" className="overflow-auto rounded-md bg-surface p-3 text-ui-base">
          <code className="hljs"><span className="hljs-comment">// 读取工作区配置</span>{"\n"}
            <span className="hljs-keyword">const</span>{" "}
            <span className="hljs-title">settings</span>{" = "}
            <span className="hljs-built_in">load</span>{"("}<span className="hljs-string">"desktop"</span>{");"}
          </code>
        </pre>
      )}
      {new URLSearchParams(location.search).has("disclosure") && (
        <Disclosure layout="row" summary="更新记录">
          <Disclosure summary="版本详情">已安装版本的更新说明</Disclosure>
        </Disclosure>
      )}
      {new URLSearchParams(location.search).has("file-icons") && (
        <section aria-label="文件图标" className="grid grid-cols-4 gap-1 bg-surface p-3">
          {Object.keys(ICON_VARIANTS).map(name => (
            <div key={name} className="flex items-center gap-1 text-ui-sm">
              <FileDisplayIcon name={name} className="ui-icon-16" />{name}
            </div>
          ))}
        </section>
      )}
      {new URLSearchParams(location.search).has("fields") && (
        <section aria-label="编辑输入" className="grid gap-2 bg-surface p-3">
          <input aria-label="普通文本" className={settingsInputClass} defaultValue="草稿" />
          <input aria-label="数值" type="number" className={settingsNumberInputClass} defaultValue="12" />
          <textarea aria-label="多行文本" className={settingsTextareaClass} defaultValue="第一行" />
          <input aria-label="内嵌查找" className={composerFieldClass} defaultValue="词条" />
          <input aria-label="行内标题" className={`${fieldSurfaceClass} text-ui-base`} defaultValue="标题" />
          <input aria-label="只读值" className={settingsInputClass} value="可复制" readOnly />
          <input aria-label="禁用值" className={settingsInputClass} disabled />
          <input aria-label="禁用阈值" type="number" className={settingsNumberInputClass} disabled />
          <input aria-label="正在保存标题" className={`${fieldSurfaceClass} text-ui-base`} value="保留标题" readOnly />
          <input aria-label="重命名错误" className={`${fieldSurfaceClass} text-ui-base`} aria-invalid="true" />
        </section>
      )}
      {new URLSearchParams(location.search).has("selection") && (
        <SelectionFixture showLongList={new URLSearchParams(location.search).has("long-options")} />
      )}
      {snapshot.about.length > 0 && (
        <SettingRow density="compact" htmlFor="sample-date" label="日期">
          <input id="sample-date" type="date" className="max-w-full" />
        </SettingRow>
      )}
      <div className="flex justify-start">
        <RefreshButton
          className="inline-flex min-h-5 min-w-5 items-center justify-center"
          iconClassName="ui-icon-16"
          label="刷新文件"
          onRefresh={async () => {}}
        />
      </div>
      <FileTreeRow
        layout="static"
        row={{
          type: "file",
          path: "/root/sample.ts",
          key: "/root/sample.ts",
          name: "sample.ts",
          depth: 0,
          expanded: false,
          loaded: true,
          loading: false,
          error: null,
        }}
        selected={false}
        gitStatus={null}
        directoryGitStatuses={[]}
        root="/root"
        relativePath="sample.ts"
        handlers={{
          onSelect: () => {},
          onToggleDirectory: () => {},
          onOpenFile: () => {},
          onOpenContextMenu: () => {},
        }}
      />
      <EmptyState icon={<SettingsIcon />} title="暂无文件" />
      <div data-testid="checkbox" className="flex">
        <Checkbox label="测试复选框" checked onChange={() => {}} />
      </div>
    </main>
  </WorkbenchContext.Provider>,
);
