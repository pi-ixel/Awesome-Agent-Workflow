import { historyDesign } from "./gitHistoryData.ts";
import { GitActions } from "../../src/plugins/git/ui/GitActions.tsx";
import { GitEntry } from "../../src/plugins/git/ui/GitEntry.tsx";
import { useState } from "react";
import { GitReviewDiff } from "../../src/plugins/git/ui/GitReviewDiff.tsx";
import { reviewModel } from "../../src/plugins/git/review/review.ts";
import { WorktreePicker } from "../../src/plugins/project/ui/WorktreePicker.tsx";
import { CloneProject } from "../../src/plugins/project/ui/CloneProject.tsx";
import { formatRemoteProjectPath } from "../../src/shared/panelPaths.ts";
import { GitBatch } from "../../src/plugins/git/ui/GitBatch.tsx";
import type { GitService } from "../../src/plugins/git/service.ts";
import { GitPanel } from "../../src/plugins/git/ui/GitPanel.tsx";
import { GitDiffView } from "../../src/plugins/git/ui/GitDiffView.tsx";
import type { GitSnapshot } from "../../src/plugins/host/types.ts";

const path = "src/whats-new-and-migration-notes-for-this-release.md";
const project = "/project";
const snapshot: GitSnapshot = {
  repoRoot: project,
  branch: "main",
  upstream: null,
  watchPaths: [],
  branchChanges: [],
  changes: [
    {
      path,
      oldPath: null,
      source: "unstaged",
      status: "修改",
      added: 3,
      removed: 1,
    },
    {
      path: "draft.md",
      oldPath: null,
      source: "untracked",
      status: "新增",
      added: 1,
      removed: 0,
    },
  ],
};
const state = { data: snapshot, loading: false };
const query = {
  getSnapshot: () => state,
  refresh: () => Promise.resolve(),
  invalidate: () => {},
  subscribe: () => () => {},
};
const git: GitService = {
  query: () => query,
  reviewRailWidth: 240,
  setReviewRailWidth: () => {},
  status: () => Promise.resolve(snapshot),
  diff: () =>
    Promise.resolve({
      patch: "@@ -1 +1 @@\n-old\n+new\n",
      notice: null,
      beforeContent: "old\n",
      afterContent: "new\n",
    }),
};

const ssh = new URLSearchParams(location.search).has("ssh");
const sshPath = formatRemoteProjectPath("fixture", "/repo");
const sshState = {
  data: { ...snapshot, repoRoot: sshPath, changes: [] },
  loading: false,
};
const sshQuery = {
  ...query,
  getSnapshot: () => sshState,
  branches: () =>
    Promise.resolve([
      { name: "feature/ssh", current: false, remote: false, upstream: null },
    ]),
  history: () => Promise.resolve({ rows: [], more: false }),
  execute: () =>
    Promise.resolve({ text: "ok", token: "", head: "", remoteOid: "" }),
};
const sshGit = { ...git, query: () => sshQuery };
function createWorkspace(): GitService {
  let sample = {
    ...state,
    log: [{ command: "git remote", ms: 1, ok: true, detail: "origin" }],
    data: {
      ...snapshot,
      upstream:"origin/main",
      changes: [
        ...[
          "src/plugins/git/ui/GitEntry.tsx",
          "src/plugins/git/ui/GitPanel.tsx",
          "src/plugins/git/repository/query.ts",
          "tests/plugins/git/gitEntry.test.tsx",
          "docs/features/git.md",
        ].map((path) => ({ ...snapshot.changes[0]!, path, added: 1 })),
        snapshot.changes[1]!,
      ],
    },
  };
  const listeners = new Set<() => void>();
  let nextDiff: Promise<void> | undefined;
  const branchDemo = new URLSearchParams(location.search).has("branch-design");
  const favorites = new Set(["develop"]);
  const workspace = {
    ...(branchDemo ? {
      branchGroups:()=>({favorites:Array.from(favorites),recent:[]}),
      favoriteBranch:(name:string,add:boolean)=>{if(add) favorites.add(name);else favorites.delete(name)},
    } : {}),
    ...sshQuery,
    inspect:()=>Promise.resolve( "diff --git a/src/config.ts b/src/config.ts\n--- a/src/config.ts\n+++ b/src/config.ts\n@@ -1,3 +1,3 @@\n export const config = {\n-  retry: 3,\n+  retry: 5,\n };"),
    ...(new URLSearchParams(location.search).has("history-design") ? historyDesign : {}),
    getSnapshot: () => sample,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh() {
      if (new URLSearchParams(location.search).has("pause-diff")) {
        nextDiff = new Promise<void>((resolve) =>
          window.addEventListener("resume-diff", () => resolve(), {
            once: true,
          }),
        );
      }
      sample = { ...sample, data: { ...sample.data } };
      for (const listener of listeners) listener();
      return Promise.resolve();
    },
    execute: async (action:{kind:string;remote?:string}) => {
      const reply={token:"",head:"",remoteOid:""};
      if(action.kind==="reset") return {...reply, token:"preview",text:["reset-v1","a".repeat(40),"b".repeat(40),"abc1234 调整请求重试次数"," M src/client.ts",":100644 100644 aaaaaaa bbbbbbb M","src/config.ts","1\t1\tsrc/config.ts",""].join("\0")};
      if (action.kind === "compare") {
        const paths = Array.from({length: 350}, (_, i) => "desktop/src/plugins/git/ui/File" + i + ".tsx");
        return {...reply, text: paths.map(p => ":100644 100644 abcdef1 abcdef2 M\0" + p + "\0").join("")
          + paths.map(p => "2\t1\t" + p + "\0").join("")};
      }
      if (action.kind === "stashes") {
        const entries = [
          ["feature/git-panel","远程仓库筛选与对齐",12],
          ["fix/session-resume","恢复会话时保留工作区",60],
          ["main","工具栏间距调整",180],
          ["feature/trace","轨迹轮次默认折叠",1440],
          ["main","补充 Git 工作区文档",1690],
          ["feature/git-panel","窄栏下的分支选择器",4320],
          ["release/0.1.120","发布前的界面调整",7200],
          ["fix/session-resume","新建项目弹窗尺寸",10080],
        ] as const;
        return {...reply,text:entries.map(([branch, title,minutes],i)=>
          String(i+1).repeat(40)+" "+(Math.floor(Date.now()/1000)-minutes*60)+" On "+branch+": "+title
        ).join("\n")};
      }
      if (action.kind === "stash") {
        return {...reply,text:["desktop/src/plugins/git/ui/GitList.tsx","desktop/src/plugins/git/ui/RemotePanel.tsx","desktop/tests/visual/gitWorkspace.pw.ts"].map((p,i)=>
          "diff --git a/"+p+" b/"+p+"\n"+(i===2?"new file mode 100644\n--- /dev/null":"--- a/"+p)+"\n+++ b/"+p+"\n"+
          (i===2?"@@ -0,0 +1 @@\n+await expect(panel).toBeVisible();":"@@ -16,5 +16,5 @@\n const columnAction = {\n   size: 'compact',\n   tone: 'ghost',\n-  align: 'center',\n+  align: 'start',\n   labelOverflow: 'truncate',")
        ).join("\n")};
      }
      if(action.kind==="remotes")return {...reply,text:"origin\nmyfork",partialRemotes:["ssh://git@ssh.github.com:443/pi-ixel/Awesome-Agent-Workflow.git"]};
      if(action.kind==="remoteAddress")return {...reply,text:"https://github.com/"+(action.remote==="origin"?"pi-ixel":"Hok1")+"/Awesome-Agent-Workflow.git"};
      if(action.kind==="worktrees")return {...reply,text:["main","codex/git-worktree-read","feature/search","docs/quick-start"].map((name,i)=>"worktree "+(i?"D:/worktrees/"+name+"/Awesome-Agent-Workflow":project)+"\0branch refs/heads/"+name+"\0"+(i===2?"locked\0":"")+"\0").join("")};
      if (new URLSearchParams(location.search).has("pause-preview")) {
        await new Promise<void>((resolve) =>
          window.addEventListener("resume-preview", () => resolve(), {
            once: true,
          }),
        );
      }
      return {
        text: "@@ -1 +1 @@\n-old\n+new\n",
        token: "preview",
        head: "abc",
        remoteOid: "",
      };
    },
    branches: () =>
      Promise.resolve(
        branchDemo ? [
          "main","develop","fix/session-resume","feature/file-search","codex/desktop-ui-scale-local","feature/git-panel",
          "origin/main","origin/develop","origin/fix/session-resume","origin/feature/git-panel","origin/feature/branch-filter","origin/codex/desktop-ui-scale-local",
        ].map((name,i)=>({
          name, current:i===0, remote:i>=6,
          upstream:i>=6||i===3?null:"origin/"+name,
          tracking: i===0?[2,0] as const:i===1?[0,3] as const:i===2?[1,2] as const:null,
          occupied:i===4,worktree:i===4?"D:/program/Awesome-Agent-Workflow":null,
        })) : [
          "main",
          "develop",
          "topic",
          "fix",
          "review",
          "next",
          "origin/main",
          "origin/feature",
        ].map((name, i) => ({
          name,
          current: i === 0,
          remote: name.startsWith("origin/"),
          upstream: null,
        })),
      ),
  };
  return {
    ...git,
    query: () => workspace,
    diff: async (...args) => {
      await nextDiff;
      return git.diff(...args);
    },
  };
}
function WorkspaceFixture() {
  const [service] = useState(createWorkspace);
  return (
    <section
      aria-label="工作区示例"
      style={{ width: 694, height: 650, maxWidth: "100%" }}
    >
      <GitPanel project={project} git={service} busy={() => false} />
    </section>
  );
}

export function GitNavigationFixture({
  unified = false,
}: {
  unified?: boolean;
}) {
  const [visible, show] = useState(false);
  if (new URLSearchParams(location.search).has("workspace")) {
    return <WorkspaceFixture />;
  }
  const scene=new URLSearchParams(location.search).get("git-dialog");
  if(scene){
    const conflict=scene==="conflict";
    return <GitActions project={project} busy={()=>false}
      data={conflict?{...snapshot,operation:"merge",changes:[{source:"conflict",status:"UU",path:"config.ts",oldPath:null}]}:scene==="resume"?{...snapshot,operation:"rebase"}:snapshot}
      request={scene==="discard"?{source:"branch",revision:1,fileAction:"discard",file:"src/index.ts"}:undefined}
      query={{...query,execute:a=>Promise.resolve({
        token:"checked",head:"main",remoteOid:"123abcd",
        text:a.kind==="conflict"?JSON.stringify({base:"base",left:"local",right:"incoming",current:"<<<<<<< HEAD\nlocal\n=======\nincoming\n>>>>>>> topic\n"}):
        a.kind==="remotes"?"origin":a.kind==="previewPush"?"beef123 更新工作区\nM  src/index.ts":"@@ -1 +1 @@\n-old\n+new"
      })}}/>;
  }
  if (new URLSearchParams(location.search).has("git-impact"))
    return (
      <GitActions
        query={{
          ...query,
          execute: () =>
            Promise.resolve({
              text: "独有提交与文件 " + "src/long-file.ts ".repeat(200),
              head: "main",
              remoteOid: "",
              token: "checked",
            }),
        }}
        project={project}
        data={snapshot}
        busy={() => false}
      />
    );
  if (new URLSearchParams(location.search).has("git-cache"))
    return (
      <>
        <GitEntry
          query={{
            ...query,
            branches: () =>
              Promise.resolve([
                { name: "main", current: true, remote: false, upstream: null },
              ]),
          }}
          open={() => show(!visible)}
          openBranches={() => show(true)}
        >
          缓存仓库
        </GitEntry>
        {visible && <GitPanel git={git} project={project} />}
      </>
    );
  if (new URLSearchParams(location.search).has("large-diff"))
    return (
      <GitReviewDiff
        model={reviewModel({
          patch:
            "@@ -0,0 +1,25001 @@\n" +
            "+测试数据".padEnd(100, "x").concat("\n").repeat(25000) +
            "+最后一行",
          beforeContent: null,
          afterContent: null,
          notice: null,
        })}
      />
    );
  if (new URLSearchParams(location.search).has("trees"))
    return (
      <section aria-label="项目 Git 操作" className="max-w-full w-80">
        <WorktreePicker
          open={() => {}}
          query={() => ({
            ...query,
            treeSettings: () => ({ root: "", script: "setup.sh" }),
            execute: (a) =>
              Promise.resolve({
                text:
                  a.kind === "worktrees"
                    ? "worktree D:/main\0branch refs/heads/main\0\0"
                    : a.kind === "worktreeInfo"
                      ? "工作区干净 · 未设置上游 · 21 B"
                      : a.kind === "worktreeAdd" || a.kind === "worktreeTarget"
                        ? "D:/topic"
                        : "npm ci",
                token: "preview",
                head: "",
                remoteOid: "",
              }),
          })}
        />
        <CloneProject
          remoteParents={ssh ? [sshPath] : []}
          locations={{recall:()=>"",remember:()=>{},host:()=>ssh ? "fixture" : undefined,heads:()=>Promise.resolve(["main","feature/example"])}}
          pick={() => Promise.resolve("D:/")}
          open={() => {}}
          clone={(_p, _u, _n, _b, signal, report) =>
            new Promise<string>((_, reject) => {
              report("接收对象 42%");
              signal.addEventListener("abort", () =>
                reject(new Error("已取消克隆")),
              );
            })
          }
        />
      </section>
    );
  return (
    <section
      aria-label="Git 文件导航示例"
      className="h-96 overflow-hidden rounded-xl border border-line"
    >
      {unified ? (
        <GitDiffView
          project={project}
          gitService={git}
          change={snapshot.changes[0]!}
          repoRoot={project}
          onFile={() => {}}
        />
      ) : (
        <>
          {new URLSearchParams(location.search).has("batch") && (
            <GitBatch
              busy={() => false}
              paths={Array.from(
                { length: 100 },
                (_, i) => "/workspace/long-name-" + i,
              )}
              query={() => ({
                ...query,
                branches:()=>Promise.resolve([{name:"team/review",current:false,remote:false,upstream:null}]),
                execute: () =>
                  Promise.resolve({
                    text: "ok",
                    head: "",
                    remoteOid: "",
                    token: "",
                  }),
              })}
            />
          )}
          <GitPanel
            project={ssh ? sshPath : project}
            git={ssh ? sshGit : git}
            busy={() => false}
          />
        </>
      )}
    </section>
  );
}
