import {
  validCoordinate,
  type DependencyRequest,
  type DependencyMetadata,
} from "./dependencyMetadata.ts";
import type { NavigationGrant } from "./codeNavigation.ts";
import type { DirectoryResult, FileEntry } from "./types.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import {
  inspectToolDirectory,
  isLocalPath,
  type EditorTool as Tool,
  type ToolDiscovery,
} from "./toolDiscovery.ts";

type LocalGrant = Pick<NavigationGrant, "id" | "root" | "current">;
export type EditorToolRequest =
  | DependencyRequest
  | { readonly action: "inspect-tool"; readonly tool: Tool }
  | {
      readonly action: "download";
      readonly tool: "maven" | "node" | "cargo";
      readonly dependency: string;
    }
  | {
      readonly action: "execute";
      readonly tool: Tool;
      readonly operation: "format" | "build" | "annotation-processing";
    };

export class EditorToolError extends Error {
  constructor(
    readonly reason:
      | "cancelled"
      | "stale"
      | "unavailable"
      | "read-denied"
      | "download-denied"
      | "execution-denied",
  ) {
    super(
      {
        cancelled: "已取消环境探测",
        stale: "本地工作区未授权或授权已失效",
        unavailable: "无法读取项目环境",
        "read-denied": "尚未取得工具链或依赖目录的只读授权",
        "download-denied": "下载依赖需要单独授权",
        "execution-denied": "执行项目工具需要单独授权",
      }[reason],
    );
  }
}

const manifests = [
  "pom.xml",
  "mvnw",
  "mvnw.cmd",
  "package.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "tsconfig.json",
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "rust-toolchain",
] as const;
type Manifest = (typeof manifests)[number];

export type ToolSource =
  "PATH" | "JAVA_HOME" | "MAVEN_HOME" | "M2_HOME" | "CARGO_HOME" | "project";
export type ToolOrigins = Readonly<Partial<Record<Tool, ToolSource>>>;
export interface ProjectEnvironment {
  readonly detected?: ToolOrigins;
  /** 只报告根目录中已核实的配置文件，不代表工具已安装、依赖齐全或允许执行。 */
  readonly manifests: readonly Manifest[];
  readonly partial: boolean;
}

export interface EditorTools {
  probe(signal: AbortSignal): Promise<ProjectEnvironment>;
  chooseInstallation(
    tool: Tool,
    signal: AbortSignal,
  ): Promise<ToolDiscovery | null>;
  request(
    input: EditorToolRequest,
    signal: AbortSignal,
  ): Promise<DependencyMetadata | null>;
}

// 工作区授权不包括工作区外的缓存、用户配置、下载或执行。将来由原生宿主核实
// 单项授权和进程生命周期，不能接受来自渲染层的布尔授权或任意命令、URL。
export function createEditorTools(
  current: () => LocalGrant | undefined,
  directory: (
    path: string,
  ) => Promise<DirectoryResult & { detected?: ToolOrigins }>,
  picker?: {
    pickDirectory(title: string): Promise<string | null>;
    stat(path: string): Promise<FileEntry>;
  },
  read?: (input: DependencyRequest) => Promise<DependencyMetadata | null>,
): EditorTools {
  function check(signal: AbortSignal, owner?: LocalGrant) {
    if (signal.aborted) throw new EditorToolError("cancelled");
    const grant = current();
    if (
      !grant?.id ||
      !grant.current() ||
      (owner && grant !== owner) ||
      !isLocalPath(grant.root)
    )
      throw new EditorToolError("stale");
    return grant;
  }
  async function verify<T>(
    grant: LocalGrant,
    signal: AbortSignal,
    read: () => Promise<T>,
  ) {
    check(signal, grant);
    let cancel!: () => void;
    const stopped = new Promise<never>((_, reject) => {
      cancel = () => reject(new EditorToolError("cancelled"));
      signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      const result = await Promise.race([read(), stopped]);
      check(signal, grant);
      return result;
    } catch {
      // 宿主错误可能带完整路径、远程地址或凭据，不能进入诊断结果。
      check(signal, grant);
      throw new EditorToolError("unavailable");
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }
  return {
    async chooseInstallation(tool, signal) {
      const grant = check(signal);
      if (!picker) throw new EditorToolError("read-denied");
      // 目录选择是一次性元数据读取许可。此处不保存路径，也不把选择提升为执行许可。
      const root = await verify(grant, signal, () =>
        picker.pickDirectory("选择本机工具安装目录或 bin 目录"),
      );
      if (!root) return null;
      const result = await inspectToolDirectory(tool, root, {
        stat: (path) => verify(grant, signal, () => picker.stat(path)),
        directory: (path) => verify(grant, signal, () => directory(path)),
      });
      check(signal, grant);
      return result;
    },
    async probe(signal) {
      const grant = check(signal);
      const { root } = grant;
      const result = await verify(grant, signal, () => directory(root));
      const found = new Set<Manifest>();
      let partial = result.truncated;
      for (const item of result.entries) {
        const name = manifests.find((value) => value === item.name);
        if (!name) continue;
        if (
          item.directory !== false ||
          item.symlink !== false ||
          !isLocalPath(item.path) ||
          pathKey(item.path) !== pathKey(root + "/" + name)
        ) {
          partial = true;
          continue;
        }
        found.add(name);
      }
      check(signal, grant);
      return {
        ...(result.detected && { detected: result.detected }),
        manifests: manifests.filter((name) => found.has(name)),
        partial,
      };
    },
    async request(input, signal) {
      const grant = check(signal);
      if (
        input.action === "read-dependency" &&
        read &&
        Object.keys(input).length === 3 &&
        validCoordinate(input.tool, input.dependency)
      ) {
        return verify(grant, signal, () =>
          read({
            action: "read-dependency",
            tool: input.tool,
            dependency: input.dependency,
          }),
        );
      }
      if (input.action === "execute")
        throw new EditorToolError("execution-denied");
      if (input.action === "download")
        throw new EditorToolError("download-denied");
      throw new EditorToolError("read-denied");
    },
  };
}
