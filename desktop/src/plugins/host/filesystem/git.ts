import type { GitHost, RemoteGitProvider } from "../types.ts";
import { guardPanelRequest, panelService } from "./panelService.ts";
import { isRemoteProjectPath } from "../../../shared/panelPaths.ts";

export function createGitHost(
  isExiting: () => boolean,
  panel: Omit<typeof panelService, "gitHistory" | "gitGraph" | "gitInspect"> &
    Partial<
      Pick<typeof panelService, "gitHistory" | "gitGraph" | "gitInspect">
    > = panelService,
  getRemoteProvider: () => RemoteGitProvider | undefined = () => undefined,
): GitHost {
  const requireRemote = (): RemoteGitProvider => {
    const provider = getRemoteProvider();
    if (!provider) {
      throw new Error("远程项目 Git 服务尚未就绪");
    }
    return provider;
  };
  return {
    cloneHost: project => getRemoteProvider()?.cloneHost?.(project),
    history:
      panel.gitHistory &&
      ((project, query) =>
        guardPanelRequest(isExiting, async () => {
          if (!isRemoteProjectPath(project))
            return panel.gitHistory!(project, query);
          const provider = requireRemote();
          if (!provider.historyLog || !panel.gitGraph)
            throw new Error("远程历史暂不可用");
          const log = await provider.historyLog(project, query);
          return guardPanelRequest(isExiting, () =>
            panel.gitGraph!(log, query),
          );
        })),
    inspect:
      panel.gitInspect &&
      ((project, request) =>
        guardPanelRequest(isExiting, () =>
          isRemoteProjectPath(project)
            ? (requireRemote().inspect?.(project, request) ??
              Promise.reject(new Error("远程历史暂不可用")))
            : panel.gitInspect!(project, request),
        )),
    action: (project, action) =>
      guardPanelRequest(isExiting, () =>
        isRemoteProjectPath(project)
          ? (requireRemote().action?.(project, action) ??
            Promise.reject(new Error("SSH 项目暂不支持 Git 写入")))
          : panel.gitAction(project, action),
      ),
    branches: (project) =>
      guardPanelRequest(isExiting, async () => {
        if (!isRemoteProjectPath(project)) return panel.gitBranches(project);
        const provider = requireRemote();
        if (!provider.branches) throw new Error("远程项目暂不支持分支列表");
        return provider.branches(project);
      }),
    status: (project) =>
      guardPanelRequest(isExiting, () =>
        isRemoteProjectPath(project)
          ? requireRemote().status(project)
          : panel.gitStatus(project),
      ),
    commitsSince: (project, since, limit) =>
      isRemoteProjectPath(project)
        ? Promise.resolve([])
        : guardPanelRequest(isExiting, () =>
            panel.gitCommitsSince(project, since, limit),
          ),
    diff: (project, change) =>
      guardPanelRequest(isExiting, () =>
        isRemoteProjectPath(project)
          ? requireRemote().diff(project, change)
          : panel.gitDiff(project, change),
      ),
    watch: (paths, changed, failed) => {
      if (paths.some((item) => isRemoteProjectPath(item.path))) {
        return Promise.resolve(() => {});
      }
      return panel.watch(paths, changed, failed, isExiting);
    },
  };
}
