/**
 * 审批是「每次询问」时，Supervisor 和 Bot 自己的对话里哪些不用逐次问：
 * 应用自己的工具、看用户已有的项目、往自己的目录和存放位置写交付物。
 * 改项目里的文件、运行命令、看别处的文件和密钥，照常问。拿不准的也问。
 */
import {
  insidePath,
  isAbsolutePath,
  normalizePath,
  pathKey,
} from "../../../shared/panelPaths.ts";
import type { SessionToolProvider } from "../../project/service.ts";
import type { Threads } from "../threads/threads.ts";
import { toolServer } from "./definitions.ts";

type TrustCheck = NonNullable<SessionToolProvider["isTrustedCall"]>;

/** 各 Agent 请求批准时怎么写 MCP 工具的名字。 */
const callNames = (tool: string): readonly string[] =>
  [toolServer.name, toolServer.name.replaceAll("-", "_")].flatMap((server) => [
    `mcp__${server}__${tool}`,
    `${server} · ${tool}`,
    `${server}_${tool}`,
    `${server}__${tool}`,
    `${server}/${tool}`,
    `${server}.${tool}`,
    `${server}: ${tool}`,
    `${tool} (${server} MCP Server)`,
  ]);
/** 这几类是 Agent 自己动手，名字再像也照常问。 */
const handsOnKinds: ReadonlySet<unknown> = new Set([
  "edit",
  "delete",
  "move",
  "execute",
]);
const lookingKinds: ReadonlySet<unknown> = new Set(["read", "search"]);
/** 密钥和凭据，在项目里也要问；示例配置不算。 */
const secretFile =
  /(?:^|\/)(?:\.env(?!\.(?:example|sample|template)$)[^/]*|\.(?:npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials)|id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|(?:credentials?|secrets?)(?:\.\w+)?|[^/]+\.(?:pem|key|p12|pfx|jks|keystore|kdbx))$/i;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 一次调用涉及的位置：列出来的，和参数里写成路径的。 */
function pathsIn(call: { rawInput?: unknown; locations?: unknown }) {
  const { rawInput, locations } = call;
  const listed = (Array.isArray(locations) ? locations : []).map(
    (item: unknown) => (isRecord(item) ? item.path : undefined),
  );
  const written = Object.entries(isRecord(rawInput) ? rawInput : {})
    .filter(([key]) => /path|dir|file|folder/i.test(key))
    .flatMap(([, value]): readonly unknown[] =>
      Array.isArray(value) ? value : [value],
    );
  return [...listed, ...written].filter(
    (path): path is string => typeof path === "string" && path !== "",
  );
}

export function createTrust(deps: {
  readonly home: () => string | null;
  readonly threads: Pick<Threads, "threadOf" | "threadOfDirectory">;
  readonly tools: () => readonly { readonly name: string }[];
  /** 这段对话归谁，他的交付物放在哪；没设时为空。 */
  readonly folderOf: (threadId: string) => string;
  /** 用户让它看的项目里的位置。 */
  readonly canLook: (path: string) => boolean;
}): TrustCheck {
  const isOwnTool = ({
    kind,
    toolName,
    title,
  }: Readonly<Record<string, unknown>>) => {
    const name = typeof toolName === "string" && toolName ? toolName : title;
    return (
      !handsOnKinds.has(kind) &&
      typeof name === "string" &&
      deps.tools().some((tool) => callNames(tool.name).includes(name.trim()))
    );
  };

  return (workspacePath, asked, origin) => {
    const home = deps.home();
    if (!home || pathKey(workspacePath) !== pathKey(home)) return false;
    if (isOwnTool(asked)) return true;
    const threadId = origin && deps.threads.threadOf(origin.sessionId);
    if (!threadId) return false;
    const { call } = origin;
    const kinds = [asked["kind"], call?.toolKind];
    const paths = [...pathsIn(asked), ...(call ? pathsIn(call) : [])].map(
      // 没写全的，是从它自己的目录算起。
      (path) =>
        normalizePath(
          isAbsolutePath(path) ? path : `${home}/threads/${threadId}/${path}`,
        ),
    );
    if (!paths.length) return false;
    const folder = deps.folderOf(threadId);
    const isInFolder = (path: string) =>
      folder !== "" && insidePath(folder, path);
    if (kinds.some((kind) => handsOnKinds.has(kind))) {
      const isWriting = kinds.every(
        (kind) => kind === "edit" || !handsOnKinds.has(kind),
      );
      const isOwnDirectory = (path: string) =>
        insidePath(home, path) &&
        deps.threads.threadOfDirectory(
          /^.*\/threads\/[^/]+/.exec(path)?.[0],
        ) === threadId;
      return (
        isWriting &&
        paths.every((path) => isInFolder(path) || isOwnDirectory(path))
      );
    }
    return (
      kinds.some((kind) => lookingKinds.has(kind)) &&
      paths.every(
        (path) =>
          !secretFile.test(path) &&
          (deps.canLook(path) || insidePath(home, path) || isInFolder(path)),
      )
    );
  };
}
