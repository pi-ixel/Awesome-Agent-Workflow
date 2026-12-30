import type { DocumentsService } from "../../service.ts";
import type {
  FileSearchMatch,
  FileSearchSession,
} from "../../../host/types.ts";
import { pathKey } from "../../../../shared/panelPaths.ts";
import { DIRECTORY_READ_CONCURRENCY } from "../../config.ts";
import { getRelativePath } from "./model.ts";
import policy from "../../../../../src-tauri/src/directoryTraversal.json";

const excluded = new Set(policy.excluded);
const manifests = new Set(policy.manifests);

// SSH 和无原生索引的宿主共用游标协议。改词时复用已读目录和正在进行的一批请求。
export function directorySearch(
  documents: Pick<DocumentsService, "directory">,
  root: string,
): FileSearchSession {
  const index: (FileSearchMatch & { folded: string })[] = [];
  const notices = new Set<string>();
  const visited = new Set([pathKey(root)]);
  const queue = [root];
  let head = 0;
  let closed = false;
  let pending: Promise<void> | undefined;

  async function scanBatch() {
    const batch = queue.slice(head, head + DIRECTORY_READ_CONCURRENCY);
    head += batch.length;
    const results = await Promise.all(
      batch.map(async (path) => {
        try {
          return await documents.directory(path, () => !closed);
        } catch {
          notices.add("部分目录读取失败，搜索结果不完整。");
          return null;
        }
      }),
    );
    if (closed) return;
    for (const [i, data] of results.entries()) {
      if (!data) continue;
      if (data.truncated)
        notices.add("宿主仅返回部分目录条目，搜索结果不完整。");
      const parent = batch[i]!;
      const dependencyRoot = parent === root || data.truncated ||
        data.entries.some((e) => !e.directory && manifests.has(e.name));
      for (const [at, item] of data.entries.entries()) {
        if (at > 0 && at % 1024 === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (closed) return;
        }
        const { path, name, directory, symlink } = item;
        if (!name || name === "." || name === ".." || /[\\/]/.test(name) ||
            pathKey(path) !== pathKey(parent + "/" + name)) {
          notices.add("目录返回了无效路径，搜索结果不完整。");
          continue;
        }
        const relativePath = getRelativePath(root, path);
        index.push({
          path,
          relativePath,
          directory,
          folded: relativePath.toLowerCase(),
        });
        if (
          !directory ||
          symlink ||
          excluded.has(name.toLowerCase()) ||
          (dependencyRoot && name.toLowerCase() === policy.dependency)
        )
          continue;
        const key = pathKey(path);
        if (!visited.has(key)) {
          visited.add(key);
          queue.push(path);
        }
      }
    }
  }

  return {
    async page(query, cursor) {
      if (
        !closed &&
        cursor >= index.length &&
        (pending || head < queue.length)
      ) {
        pending ??= scanBatch().finally(() => {
          pending = undefined;
        });
        await pending;
      }
      const entries: FileSearchMatch[] = [];
      let next = cursor;
      const end = Math.min(index.length, cursor + 8192);
      while (next < end && entries.length < 256) {
        const item = index[next++]!;
        if (item.folded.includes(query)) {
          const { path, relativePath, directory } = item;
          entries.push({ path, relativePath, directory });
        }
      }
      const done =
        closed || (!pending && head === queue.length && next >= index.length);
      return {
        entries,
        next,
        done,
        more: !done,
        notice: [...notices].join(" ") || null,
      };
    },
    close() {
      closed = true;
      index.length = queue.length = 0;
      visited.clear();
      return Promise.resolve();
    },
  };
}
