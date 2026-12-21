import type { DocumentsService } from "../../service.ts";
import type {
  FileSearchMatch,
  FileSearchSession,
} from "../../../host/types.ts";
import { pathKey } from "../../../../shared/panelPaths.ts";
import { DIRECTORY_READ_CONCURRENCY } from "../../config.ts";
import { getRelativePath } from "./model.ts";

const SEARCH_SKIP_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".next",
  ".nuxt",
  ".cache",
  ".idea",
  ".venv",
  "__pycache__",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "target",
  "venv",
]);

const SEARCH_MAX_DEPTH = 24;

// SSH 和无原生索引的宿主共用游标协议。改词时复用已读目录和正在进行的一批请求。
export function directorySearch(
  documents: Pick<DocumentsService, "directory">,
  root: string,
): FileSearchSession {
  const index: (FileSearchMatch & { folded: string })[] = [];
  const notices = new Set<string>();
  const visited = new Set([pathKey(root)]);
  const queue = [{ path: root, depth: 0 }];
  let head = 0;
  let closed = false;
  let pending: Promise<void> | undefined;

  async function scanBatch() {
    const batch = queue.slice(head, head + DIRECTORY_READ_CONCURRENCY);
    head += batch.length;
    const results = await Promise.all(
      batch.map(async ({ path }) => {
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
        notices.add("部分目录超过 10000 项，搜索结果不完整。");
      const depth = batch[i]!.depth + 1;
      for (const { path, name, directory, symlink } of data.entries) {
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
          SEARCH_SKIP_DIRECTORIES.has(name.toLowerCase())
        )
          continue;
        if (depth >= SEARCH_MAX_DEPTH) {
          notices.add("部分目录超过 24 层，搜索结果不完整。");
          continue;
        }
        const key = pathKey(path);
        if (!visited.has(key)) {
          visited.add(key);
          queue.push({ path, depth });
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
