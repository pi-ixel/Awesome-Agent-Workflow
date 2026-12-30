import type { GithubPullFile } from "./codehubReview.ts";

export interface ReviewFolder {
  path: string;
  folders: Map<string, ReviewFolder>;
  files: GithubPullFile[];
}

function folder(path: string): ReviewFolder {
  return { path, folders: new Map(), files: [] };
}

// 和 Git 变更面板相同，只合并没有直属文件的单子目录链。完整路径仍用作定位键。
export function compactReviewFolder(parent: ReviewFolder, child: ReviewFolder) {
  let leaf = child;
  while (!leaf.files.length && leaf.folders.size === 1)
    leaf = leaf.folders.values().next().value!;
  return {
    leaf,
    name: leaf.path.slice(parent.path ? parent.path.length + 1 : 0),
  };
}

export function revealReviewPath(collapsed: ReadonlySet<string>, path: string) {
  return new Set([...collapsed].filter((dir) => !path.startsWith(dir + "/")));
}

// 目录先于同层文件，保留接口返回的相对顺序。上一个、下一个也按树的顺序走。
export function reviewFileTree(
  files: readonly GithubPullFile[],
  needle: string,
) {
  const root = folder("");
  for (const file of files) {
    if (
      needle &&
      !file.filename.toLowerCase().includes(needle) &&
      !file.previous_filename?.toLowerCase().includes(needle)
    )
      continue;
    const segments = file.filename.split("/");
    segments.pop();
    let parent = root;
    for (const name of segments) {
      let child = parent.folders.get(name);
      if (!child) {
        child = folder(parent.path ? parent.path + "/" + name : name);
        parent.folders.set(name, child);
      }
      parent = child;
    }
    parent.files.push(file);
  }
  const ordered: GithubPullFile[] = [];
  const folders = new Set<string>();
  function visit(current: ReviewFolder) {
    for (const child of current.folders.values()) {
      const { leaf } = compactReviewFolder(current, child);
      folders.add(leaf.path);
      visit(leaf);
    }
    ordered.push(...current.files);
  }
  visit(root);
  return { root, ordered, folders };
}
