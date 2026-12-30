import { useState } from "react";
import { createRoot } from "react-dom/client";
import { bindSecondaryWindowAppearance } from "../../src/plugins/workbench/appearance/windowAppearance.ts";
import {
  TreeBranch,
  treeChevronClass,
  treeRowEnterClass,
} from "../../src/shared/ui/TreeMotion.tsx";
import { FileTreeList } from "../../src/plugins/documents/ui/file-tree/FileTreeList.tsx";
import type { FileTreeRow } from "../../src/plugins/documents/ui/file-tree/model.ts";
import "../../src/shared/styles/index.css";
function Fixture() {
  const [open, setOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const folder: FileTreeRow = {
    type: "directory",
    path: "/root/docs",
    key: "/root/docs",
    name: "docs",
    depth: 0,
    expanded: folderOpen,
    loaded: true,
    loading: false,
    error: null,
  };
  const file: FileTreeRow = {
    ...folder,
    type: "file",
    path: "/root/docs/test.ts",
    key: "/root/docs/test.ts",
    name: "test.ts",
    depth: 1,
    expanded: false,
  };
  const handlers = {
    onSelect: () => {},
    onToggleDirectory: () => setFolderOpen((value) => !value),
    onOpenFile: () => {},
    onOpenContextMenu: () => {},
  };
  return (
    <div>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        目录{" "}
        <span className={`${treeChevronClass} ${open ? "rotate-90" : ""}`}>
          ›
        </span>
      </button>
      <TreeBranch open={open}>
        <div style={{ height: 120 }}>子节点</div>
      </TreeBranch>
      <div className={treeRowEnterClass}>文件行</div>
      <FileTreeList
        rootError={null}
        showInitialLoading={false}
        rows={folderOpen ? [folder, file] : [folder]}
        virtualItems={[]}
        listRef={() => {}}
        stickyFolderCount={0}
        totalSize={0}
        emptyTitle="空"
        title="文件"
        root="/root"
        selectedKey={null}
        gitStatusByPath={new Map()}
        handlers={handlers}
        virtual={false}
      />
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
const params = new URLSearchParams(location.search);
if (params.has("orb")) {
  const { SessionRunningIndicator } = await import("../../src/plugins/project/ui/SessionRunningIndicator.tsx");
  function OrbTurns() {
    const [paused, pause] = useState(false);
    const [turn, next] = useState(1);
    return <>
      <button onClick={() => pause(!paused)}>{paused ? "继续" : "暂停"}</button>
      <button onClick={() => next(turn + 1)}>下一轮</button>
      <SessionRunningIndicator key={turn} surface="conversation" paused={paused} />
    </>;
  }
  root.render(<OrbTurns />);
} else if (params.has("project-form")) {
  const { ProjectFolderFields } = await import("../../src/plugins/remoteProject/ui/ProjectFolderFields.tsx");
  root.render(
    <ProjectFolderFields name="" folders={[]} device={<span>此电脑</span>} isEditing={false}
      disabled={false} onNameChange={() => {}} onPick={() => {}} />,
  );
} else if (params.has("sessions")) {
  bindSecondaryWindowAppearance(document.documentElement);
  const { renderProjectTree } = await import("./projectTreeFixture.tsx");
  renderProjectTree(root, {
    running: params.has("running"),
    statuses: params.has("statuses"),
    folders: params.has("folders"),
    empty: params.has("empty"),
    fork: params.has("fork"),
    forkProgress: params.has("fork-progress"),
    forkReview: params.has("fork-review"),
    archiveRows: Number(params.get("archive-rows") ?? 0),
  });
} else {
  root.render(<Fixture />);
}
