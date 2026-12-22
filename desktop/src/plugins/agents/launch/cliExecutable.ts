import type { HostCommands, HostDiscoveryCommands } from "../../host/types.ts";
import type { AgentLaunch } from "../registry/adapterTypes.ts";

/**
 * 不在 PATH 上时去找的安装位置。
 * - `home`：相对用户主目录的路径，用 `/` 分段；`*` 段匹配任意一层子目录（版本号、哈希目录）。
 * - `appxPackage`：Windows 应用商店包，取包的安装目录再拼上 `file`。
 */
export type KnownLocation = {
  /** 这个位置的程序是谁带来的，设置页据此说明来源。 */
  readonly from: string;
} & (
  | { readonly home: string }
  | { readonly appxPackage: string; readonly file: string }
);

/** 命令行 Agent 的可执行文件：默认命令名、报错时给人看的名字，以及常见安装位置。 */
export interface CliExecutable {
  readonly command: string;
  readonly label: string;
  /** 本应用能代为安装时的标识（宿主 `agentInstalls` 按它区分）。 */
  readonly installId?: string;
  readonly knownLocations?: readonly KnownLocation[];
}

/** 找到的程序：路径、`--version` 输出的第一行，以及从哪里找到的。 */
export interface FoundExecutable {
  readonly path: string;
  readonly version?: string;
  readonly from?: string;
}

/** 本应用代为安装的程序的来源名；只有它能在设置页里更新和卸载。 */
export const INSTALLED_BY_AAW = "AAW 安装";

/** 除了 PATH 还有别处可找。 */
export const isDiscoverable = (executable: CliExecutable): boolean =>
  !!executable.knownLocations?.length || !!executable.installId;

/** 显式 Windows 路径不接受无扩展名脚本，只在同目录查找可启动入口。 */
export async function resolveExecutable(
  value: string,
  executable: CliExecutable,
  host: HostCommands,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const path = value.trim();
  if (!/[\\/]/.test(path)) return path || executable.command;
  const windows = /^[a-z]:[\\/]|^\\\\|^\/\//i.test(path);
  const clearHint = isDiscoverable(executable)
    ? "清空路径自动查找"
    : "清空路径使用 PATH";
  if (windows && !/\.[^\\/]+$/.test(path)) {
    for (const extension of [".exe", ".cmd", ".bat"]) {
      signal?.throwIfAborted();
      if (await host.pathExists(path + extension)) return path + extension;
    }
    throw new Error(
      `${executable.label} 路径没有可用的 Windows 启动入口，请选择 .exe、.cmd 或 .bat，或${clearHint}`,
    );
  }
  if (windows && !/\.(exe|cmd|bat)$/i.test(path))
    throw new Error(
      `${executable.label} 路径类型不支持，请选择 .exe、.cmd 或 .bat，或${clearHint}`,
    );
  if (!(await host.pathExists(path)))
    throw new Error(
      `${executable.label} 路径不存在，请重新检测或修改路径；${clearHint}`,
    );
  return path;
}

/**
 * 启动前把命令换成能直接启动的入口。用户没填路径、这家又登记了常见安装位置时，
 * 换成本机找到的程序；会话身份里仍是命令名，程序升级换了路径不影响会话。
 */
export function prepareCliLaunch(executable: CliExecutable) {
  return async (
    launch: AgentLaunch,
    host: HostDiscoveryCommands,
    signal?: AbortSignal,
  ): Promise<AgentLaunch> => {
    const command = launch.command[0] ?? executable.command;
    if (command === executable.command && isDiscoverable(executable)) {
      const found = await cachedExecutable(executable, host, signal);
      signal?.throwIfAborted();
      if (found)
        return { ...launch, command: [found.path, ...launch.command.slice(1)] };
    }
    const program = await resolveExecutable(command, executable, host, signal);
    return { ...launch, command: [program, ...launch.command.slice(1)] };
  };
}

/** 查找 PATH 上可启动的入口；首项可能是无扩展名 shim，继续检查其他命中。 */
export async function findOnPath(
  executable: CliExecutable,
  host: HostCommands,
  program = executable.command,
  signal?: AbortSignal,
): Promise<string | null> {
  for (const lookup of ["where", "which"]) {
    if (signal?.aborted) return null;
    try {
      const result = await host.runCommand(lookup, [program]);
      if (result.code !== 0) continue;
      for (const path of result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)) {
        if (signal?.aborted) return null;
        try {
          const resolved = await resolveExecutable(
            path,
            executable,
            host,
            signal,
          );
          if (signal?.aborted) return null;
          if (await host.pathExists(resolved)) return resolved;
        } catch {
          /* 继续检查其他命中。 */
        }
      }
    } catch {
      /* 继续尝试另一平台的查找命令。 */
    }
  }
  return null;
}

/** `--version` 能正常退出才算找到；输出的第一行作为版本。 */
async function verify(
  host: HostCommands,
  path: string,
): Promise<FoundExecutable | null> {
  try {
    const result = await host.runCommand(path, ["--version"]);
    if (result.code !== 0) return null;
    const version = result.stdout.trim().split(/\r?\n/)[0]?.trim();
    return version ? { path, version } : { path };
  } catch {
    return null;
  }
}

/** 版本号里的第一段数字（如 `codex-cli 0.179.0-alpha.5` → [0, 179, 0]）。 */
function versionParts(version: string | undefined): number[] {
  return (version?.match(/\d+(?:\.\d+)+/)?.[0] ?? "")
    .split(".")
    .filter(Boolean)
    .map(Number);
}

function compareVersions(a?: string, b?: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 把 `home` 位置展开成具体路径：`*` 段列出该层的所有子目录。 */
async function expandHome(
  host: HostDiscoveryCommands,
  home: string,
  pattern: string,
  signal?: AbortSignal,
): Promise<string[]> {
  let paths = [home];
  for (const segment of pattern.split("/").filter(Boolean)) {
    if (signal?.aborted) return [];
    if (segment !== "*") {
      paths = paths.map((path) => joinSegment(path, segment));
      continue;
    }
    if (!host.listDirNames) return [];
    const next: string[] = [];
    for (const path of paths) {
      try {
        for (const name of await host.listDirNames(path))
          next.push(joinSegment(path, name));
      } catch {
        /* 目录不存在或读不了，这一支没有。 */
      }
    }
    paths = next;
  }
  return paths;
}

/** 接一段路径，分隔符跟着已有路径走（Windows 路径用反斜杠）。 */
function joinSegment(base: string, segment: string): string {
  const separator = base.includes("\\") ? "\\" : "/";
  return /[\\/]$/.test(base) ? base + segment : base + separator + segment;
}

/** Windows 应用商店包的安装目录；不是 Windows 或没装时为空。 */
async function appxInstallLocation(
  host: HostCommands,
  packageName: string,
): Promise<string | null> {
  try {
    const result = await host.runCommand("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-AppxPackage -Name '${packageName.replace(/'/g, "''")}' | Select-Object -First 1).InstallLocation`,
    ]);
    const location = result.stdout.trim();
    return result.code === 0 && location ? location : null;
  } catch {
    return null;
  }
}

async function locationCandidates(
  executable: CliExecutable,
  host: HostDiscoveryCommands,
  signal?: AbortSignal,
): Promise<FoundExecutable[]> {
  const locations = executable.knownLocations ?? [];
  let home: string | undefined;
  try {
    home = await host.homeDir?.();
  } catch {
    home = undefined;
  }
  const groups = await Promise.all(
    locations.map(async (location) => {
      const { from } = location;
      if ("home" in location)
        return home
          ? (await expandHome(host, home, location.home, signal)).map(
              (path) => ({ path, from }),
            )
          : [];
      const root = await appxInstallLocation(host, location.appxPackage);
      return root
        ? [
            {
              path: location.file
                .split("/")
                .filter(Boolean)
                .reduce(joinSegment, root),
              from,
            },
          ]
        : [];
    }),
  );
  const installed = executable.installId
    ? await host.agentInstalls?.read(executable.installId).catch(() => null)
    : null;
  // 版本相同时排在前面的优先：自己装的位置稳定，不受别的应用升级影响。
  return [
    ...(installed ? [{ path: installed.path, from: INSTALLED_BY_AAW }] : []),
    ...groups.flat(),
  ];
}

/**
 * 找本机能用的程序：先看 PATH（和用户在终端里用的是同一个），
 * PATH 上没有再看本应用装的和常见安装位置，能运行的里面取版本最新的。都没有返回 null。
 */
export async function discoverExecutable(
  executable: CliExecutable,
  host: HostDiscoveryCommands,
  signal?: AbortSignal,
): Promise<FoundExecutable | null> {
  const onPath = await findOnPath(executable, host, undefined, signal);
  if (signal?.aborted) return null;
  if (onPath)
    return {
      ...((await verify(host, onPath)) ?? { path: onPath }),
      from: "PATH",
    };
  const candidates = await locationCandidates(executable, host, signal);
  const found: FoundExecutable[] = [];
  for (const candidate of candidates) {
    if (signal?.aborted) return null;
    const verified = await verify(host, candidate.path);
    if (verified) found.push({ ...candidate, ...verified });
  }
  return found.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}

/**
 * 本次运行里找到的程序，按命令名记着。不写进设置：程序升级后路径会变，
 * 每次运行应用重新找；记着的路径不见了也重新找。
 */
const discovered = new Map<string, Promise<FoundExecutable | null>>();

/** 重新找并记下结果（设置页检测时用）。 */
export function rediscoverExecutable(
  executable: CliExecutable,
  host: HostDiscoveryCommands,
  signal?: AbortSignal,
): Promise<FoundExecutable | null> {
  const search = discoverExecutable(executable, host, signal);
  discovered.set(executable.command, search);
  // 中途取消或出错的结果不留，下次再找。
  void search.then(
    (result) => {
      if (signal?.aborted && discovered.get(executable.command) === search)
        discovered.delete(executable.command);
      return result;
    },
    () => {
      if (discovered.get(executable.command) === search)
        discovered.delete(executable.command);
    },
  );
  return search;
}

/** 启动时用：有本次运行找到的结果且程序还在就直接用，否则重新找。 */
export async function cachedExecutable(
  executable: CliExecutable,
  host: HostDiscoveryCommands,
  signal?: AbortSignal,
): Promise<FoundExecutable | null> {
  const known = await discovered.get(executable.command)?.catch(() => null);
  if (known && (await host.pathExists(known.path).catch(() => false)))
    return known;
  return rediscoverExecutable(executable, host, signal);
}

/** 测试用：清掉本次运行记下的结果。 */
export function forgetDiscoveredExecutables(): void {
  discovered.clear();
}
