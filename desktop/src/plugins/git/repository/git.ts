import type { GitHost, HostStorage } from "../../host/types.ts";
import type { GitService } from "../service.ts";
import { reviewRailStorageKey, reviewRailWidths } from "../config.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { clampWidth, readColumnWidth, saveColumnWidth } from "../../../shared/ui/controls/columnWidth.ts";
import { createProjectGitQuery } from "./projectQuery.ts";

export function createGitService(
  host: GitHost,
  storage: HostStorage,
): GitService & { dispose(): void } {
  // Refreshes may reuse individual change objects. Include the owning snapshot.
  type Pending={version:unknown,result:ReturnType<GitHost["diff"]>}
  const pending=new WeakMap<Parameters<GitHost["diff"]>[1],Map<string,Pending>>()
  const queries = new Map<string, ReturnType<typeof createProjectGitQuery>>();
  const activeQueries = new Set<() => void>();
  let disposed = false;
  const lifecycle = {
    isActive: () => !disposed,
    track(dispose: () => void) {
      activeQueries.add(dispose);
      return () => { activeQueries.delete(dispose); };
    },
  };
  const { initial, min, max } = reviewRailWidths;
  let railWidth = clampWidth(readColumnWidth(storage, reviewRailStorageKey) ?? initial, min, max);
  const assertOpen = () => {
    if (disposed) throw new Error("Git service is disposed");
  };
  async function read<T>(request: () => Promise<T>): Promise<T> {
    assertOpen();
    const result = await request();
    assertOpen();
    return result;
  }
  return {
    get reviewRailWidth() {
      return railWidth;
    },
    setReviewRailWidth: (width) => {
      if (disposed || !Number.isFinite(width)) return;
      railWidth = clampWidth(width, min, max);
      saveColumnWidth(storage, reviewRailStorageKey, railWidth);
    },
    status: (project) => read(() => host.status(project)),
    diff(project,change){
      if(disposed)return Promise.reject(new Error("Git service is disposed"))
      const byProject=pending.get(change)??new Map<string,Pending>()
      const current=byProject.get(project)
      const version=queries.get(pathKey(project))?.view.getSnapshot().data
      if(current&&current.version===version)return current.result
      pending.set(change,byProject)
      const result=read(()=>host.diff(project,change)).finally(()=>{if(byProject.get(project)?.result===result)byProject.delete(project)})
      byProject.set(project,{version,result})
      return result
    },
    query(project) {
      assertOpen();
      const key = pathKey(project);
      let query = queries.get(key);
      if (!query) {
        query = createProjectGitQuery(project, host, lifecycle);
        const prefix="git.worktree."+key;
        const group=(name:string):string[]=>{
          try{
            const value:unknown=JSON.parse(storage.getItem("git.branches."+key+"."+name)??"[]")
            return Array.isArray(value)?value.filter((v):v is string=>typeof v==="string"):[]
          }catch{return []}
        }
        const update=(name:string,branch:string,add:boolean)=>{
          const list=group(name).filter(v=>v!==branch)
          if(add)list.unshift(branch)
          storage.setItem("git.branches."+key+"."+name,JSON.stringify(name==="recent"?list.slice(0,10):list))
        }
        const draftKey=(branch:string)=>"git.commit.draft."+JSON.stringify([key,branch])
        Object.assign(query.view,{
          draft:(branch:string)=>storage.getItem(draftKey(branch))??"",
          saveDraft:(branch:string,value:string)=>{
            if(value) storage.setItem(draftKey(branch),value)
            else if(storage.removeItem)storage.removeItem(draftKey(branch));else storage.setItem(draftKey(branch),"")
          },
          branchGroups:()=>({favorites:group("favorites"),recent:group("recent")}),
          favoriteBranch:(branch:string,add:boolean)=>update("favorites",branch,add),
          visitBranch:(branch:string)=>update("recent",branch,true),
          treeSettings:()=>({root:storage.getItem(prefix+".root")??"",script:storage.getItem(prefix+".script")??""}),
          saveTreeSettings:({root,script}:{root:string;script:string})=>{
            storage.setItem(prefix+".root",root);storage.setItem(prefix+".script",script);
          }
        });
        queries.set(key, query);
        for (const [oldKey, old] of queries) {
          if (queries.size <= 50) break;
          if (oldKey !== key && !old.isActive()) queries.delete(oldKey);
        }
      }
      return query.view;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const release of activeQueries) release();
      for (const query of queries.values()) query.dispose();
      queries.clear();
    },
  };
}
