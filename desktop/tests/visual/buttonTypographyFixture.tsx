import { useState } from "react";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { ConnectionReport } from "../../src/plugins/diagnostics/ui/ConnectionReport.tsx";
import { ProjectFolderFields } from "../../src/plugins/remoteProject/ui/ProjectFolderFields.tsx";
import { RemoteDirectoryPickerModal } from "../../src/plugins/remoteProject/ui/RemoteDirectoryPickerModal.tsx";
import type { RemoteProjectService } from "../../src/plugins/remoteProject/service.ts";
import { SkillPackageActions } from "../../src/plugins/skills/ui/SkillPackageActions.tsx";
import { packageReceiptsKey } from "../../src/plugins/skills/ui/skillPackageReceipts.ts";
import { webviewStorage } from "../../src/plugins/host/storage/storage.ts";
import { bindSecondaryWindowAppearance } from "../../src/plugins/workbench/appearance/windowAppearance.ts";
import { ActionButton } from "../../src/shared/ui/controls.tsx";
import "../../src/shared/styles/index.css";

bindSecondaryWindowAppearance(document.documentElement);
const connection = {
  id: "font-test",
  name: "字号回归",
  host: "localhost",
  port: 22,
  user: "test",
  hasPassword: false,
  revision: 0,
};
const storage = webviewStorage;
storage.setItem(
  packageReceiptsKey,
  JSON.stringify([{ id: "example", path: "/skills/example" }]),
);
let failures = 0;
const service = {
  projects: createStore(() => ({
    records: [],
    recentDirsByConnection: { "font-test": ["/workspace/recent"] },
  })),
  recordRecentDir: () => Promise.resolve(),
  listDirectory: (_id: string, path: string) => {
    if (path === "/error" && failures++ === 0)
      return Promise.reject(new Error("模拟读取失败"));
    return Promise.resolve({
      path: path || "/workspace",
      parentPath: "/",
      entries: [],
    });
  },
} as unknown as RemoteProjectService;

export function Fixture() {
  const [folders, setFolders] = useState<readonly string[]>([
    "/workspace/main",
    "/workspace/related",
  ]);
  const [name, setName] = useState("项目草稿");
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [probes, setProbes] = useState(0);
  const [revision, setRevision] = useState(0);
  const [report, setReport] = useState<string[]>([]);
  return (
    <main className="grid gap-4 bg-base p-4 text-ui-base text-ink">
      <section
        aria-label="小字容器"
        className="flex flex-wrap gap-2 text-ui-xs"
      >
        <ActionButton tone="secondary" className="px-3 py-1">
          继承小字
        </ActionButton>
        <ActionButton tone="secondary" size="compact">
          紧凑规格
        </ActionButton>
        <ActionButton tone="secondary" className="px-3 py-1 text-ui-xs">
          错误调用兜底
        </ActionButton>
        <ActionButton tone="secondary" className="px-3 py-1 text-ui-base">
          正文规格
        </ActionButton>
      </section>
      <section aria-label="连接诊断">
        <ConnectionReport
          connections={[
            { id: "font-test", state: "ready", sessions: [], probe: null },
          ]}
          probe={() => setProbes((n) => n + 1)}
        />
        <output aria-label="测试次数">{probes}</output>
      </section>
      <section aria-label="项目目录">
        <ProjectFolderFields
          name={name}
          folders={folders}
          device={<span>此电脑</span>}
          isEditing={false}
          disabled={false}
          onNameChange={setName}
          onFoldersChange={setFolders}
          onPick={() => {}}
        />
      </section>
      <section aria-label="技能恢复" data-revision={revision}>
        <SkillPackageActions
          storage={storage}
          manager={{ install: () => Promise.resolve("已重新安装") }}
          changed={() => setRevision((n) => n + 1)}
          report={setReport}
        />
        <output aria-label="安装反馈">{report.join("\n")}</output>
      </section>
      <ActionButton
        tone="secondary"
        size="compact"
        onClick={() => setDirectoryOpen(true)}
      >
        浏览远程目录
      </ActionButton>
      {directoryOpen && (
        <RemoteDirectoryPickerModal
          service={service}
          connection={connection}
          initialPath="/workspace"
          onClose={() => setDirectoryOpen(false)}
          onSelected={() => setDirectoryOpen(false)}
        />
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
