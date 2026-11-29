import type {
  DirectoryResult,
  FileEntry,
  FilePreview,
  RemoteDocumentFileProvider,
} from "../../host/types.ts";
import {
  formatRemoteProjectPath,
  parseRemoteProjectPath,
} from "../../../shared/panelPaths.ts";
import type {
  RemoteExecResult,
  RemoteFSEntry,
  RemoteFSListResult,
  RemoteFilePreviewResult,
  RemoteProjectRecord,
} from "../types.ts";

export interface RemoteFileBackend {
  getById(projectId: string): RemoteProjectRecord | null;
  listDirectory(connectionId: string, path: string): Promise<RemoteFSListResult>;
  stat(connectionId: string, path: string): Promise<RemoteFSEntry>;
  preview(connectionId: string, path: string): Promise<RemoteFilePreviewResult>;
  listWorkspaceFiles(connectionId: string, root: string): Promise<readonly string[]>;
  execCommand?(params: {
    readonly connectionId: string;
    readonly remoteRoot: string;
    readonly command: string;
    readonly timeoutSec?: number;
  }): Promise<RemoteExecResult>;
  writeFile?(params: {
    readonly connectionId: string;
    readonly path: string;
    readonly content: string;
    readonly expectedContent?: string;
    readonly force?: boolean;
  }): Promise<unknown>;
}

function resolveTarget(
  backend: RemoteFileBackend,
  virtualPath: string,
): { readonly projectId: string; readonly connectionId: string; readonly remotePath: string } {
  const parsed = parseRemoteProjectPath(virtualPath);
  if (!parsed) {
    throw new Error(`无效的远程项目路径：${virtualPath}`);
  }
  const record = backend.getById(parsed.projectId);
  if (!record) {
    throw new Error(`未找到远程项目记录（${parsed.projectId}）`);
  }
  return {
    projectId: record.projectId,
    connectionId: record.connectionId,
    remotePath: parsed.remotePath,
  };
}

export function createRemoteDocumentFileProvider(
  backend: RemoteFileBackend,
): RemoteDocumentFileProvider {
  return {
    async readOfficeBytes(path: string): Promise<string> {
      const target = resolveTarget(backend, path);
      const project = backend.getById(target.projectId);
      if (!project || !backend.execCommand)
        throw new Error("远程文件服务尚未就绪");
      const limit = 32 * 1024 * 1024;
      // project/exec 单次 stdout 限定为 256 KiB，144 KiB 原始数据编码后仍低于该上限。
      const block = 144 * 1024;
      const quoted = "'" + target.remotePath.replaceAll("'", "'\"'\"'") + "'";
      const execute = backend.execCommand.bind(backend);
      const read = async (command: string) => {
        const result = await execute({
          connectionId: target.connectionId,
          remoteRoot: project.remoteRoot,
          timeoutSec: 25,
          command,
        });
        if (
          result.exitCode !== 0 ||
          result.timedOut ||
          result.cancelled ||
          result.truncated
        )
          throw new Error("无法读取完整的远程文档");
        return result.stdout.trim();
      };
      const check = `test -f ${quoted} && test -r ${quoted} && cksum < ${quoted}`;
      const before = await read(check);
      const size = Number(/^\d+\s+(\d+)$/.exec(before)?.[1]);
      if (!Number.isSafeInteger(size) || size < 1)
        throw new Error("远程文档为空或无法读取");
      if (size > limit) throw new Error("远程文档超过 32 MiB 预览上限");
      const chunks: string[] = [];
      for (let offset = 0; offset < size; offset += block) {
        const encoded = (
          await read(
            `dd if=${quoted} bs=${block} skip=${offset / block} count=1 2>/dev/null | base64`,
          )
        ).replace(/\s/g, "");
        const length =
          (encoded.length / 4) * 3 -
          (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0);
        if (length !== Math.min(block, size - offset))
          throw new Error("远程文档读取时已变化");
        chunks.push(encoded);
      }
      if ((await read(check)) !== before)
        throw new Error("远程文档读取时已变化");
      return chunks.join("");
    },
    async stat(path: string): Promise<FileEntry> {
      const target = resolveTarget(backend, path);
      const entry = await backend.stat(target.connectionId, target.remotePath);
      return {
        path: formatRemoteProjectPath(target.projectId, entry.path),
        name: entry.name,
        directory: entry.directory,
        symlink: entry.symlink,
      };
    },
    async directory(path: string): Promise<DirectoryResult> {
      const target = resolveTarget(backend, path);
      const result = await backend.listDirectory(
        target.connectionId,
        target.remotePath,
      );
      return {
        entries: result.entries.map((entry) => ({
          path: formatRemoteProjectPath(target.projectId, entry.path),
          name: entry.name,
          directory: entry.directory,
          symlink: entry.symlink,
        })),
        truncated: result.truncated,
      };
    },
    async preview(path: string): Promise<FilePreview> {
      const target = resolveTarget(backend, path);
      const result = await backend.preview(target.connectionId, target.remotePath);
      return {
        kind: result.kind,
        content: result.content,
        mime: result.mime,
        bytes: result.bytes,
      };
    },
    async listWorkspaceFiles(root: string): Promise<readonly string[] | null> {
      const target = resolveTarget(backend, root);
      return backend.listWorkspaceFiles(target.connectionId, target.remotePath);
    },
    async saveMarkdown(
      path: string,
      expected: string,
      contents: string,
      force: boolean,
    ): Promise<void> {
      if (!backend.writeFile) {
        throw new Error("远端项目文件写入服务尚未就绪");
      }
      const target = resolveTarget(backend, path);
      await backend.writeFile({
        connectionId: target.connectionId,
        path: target.remotePath,
        content: contents,
        expectedContent: expected,
        force,
      });
    },
  };
}
