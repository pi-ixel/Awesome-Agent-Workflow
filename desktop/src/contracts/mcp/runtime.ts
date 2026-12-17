/** 只读的项目配置证据，原生 host 不向界面返回连接字段、指纹内容或凭据。 */
export interface ProjectMcpEntry {
  readonly name: string;
  readonly source?: string;
  readonly configuration: "saved" | "disabled" | "removed" | "unknown";
  readonly ownership:
    "native" | "managed" | "reused" | "conflict" | "elsewhere";
  readonly issue?: string;
  readonly pendingReload?: boolean;
}

/** 单次重载读回前，回执只绑定这次观察到的本机项目版本。 */
export interface ProjectMcpSync {
  readonly entries: readonly ProjectMcpEntry[];
  readonly revision: string;
}

export interface ProjectMcpHost {
  sync(
    directory: string,
    sources: Readonly<Record<string, string>>,
    only?: string,
  ): Promise<ProjectMcpSync>;
  confirm(
    directory: string,
    revision: string,
    names: readonly string[],
  ): Promise<void>;
}

export interface RuntimeMcpEntry extends ProjectMcpEntry {
  readonly isWorkspaceVisible?: boolean;
  readonly connection:
    "connected" | "disabled" | "login" | "failed" | "unknown";
  readonly permissionDecision?: "approved" | "denied";
  readonly invokedTool?: string;
  readonly invocation?: "succeeded" | "failed";
}

export interface RuntimeMcpSnapshot {
  readonly pending: boolean;
  readonly entries: readonly RuntimeMcpEntry[];
  readonly issue?: string;
  readonly revision: number;
}

export interface RuntimeMcp {
  getState(this: void): RuntimeMcpSnapshot;
  subscribe(this: void, listener: () => void): () => void;
  /** 仅由前台项目持有。退到后台后，旧请求不能继续改变服务状态。 */
  activate(): () => void;
  refresh(name?: string, reason?: "native" | "managed"): Promise<void>;
}
