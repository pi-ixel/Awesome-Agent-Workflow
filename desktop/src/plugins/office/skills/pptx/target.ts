import {
  isAbsolutePath,
  isRemoteProjectPath,
  joinPath,
  pathKey,
  pathName,
} from "../../../../shared/panelPaths.ts";
import type { ProjectPanel } from "../../../workbench/types.ts";

export const presentationPanel = "presentation";
export const annotationPrefix = "[AAW PPTX 批注] ";
const explicitPath =
  /(?:`([^`\r\n]+\.pptx)`|"([^"\r\n]+\.pptx)"|“([^”\r\n]+\.pptx)”|([^\s"'“”`<>，。！？；、()（）]+\.pptx))(?![\w.])/giu;
const newDeck =
  /(?:新建|创建|生成|制作|做|写)(?:一[份个套]|空白|一[份个套]空白|(?:一个)?新的)?\s*(?:\bpptx?\b|演示文稿|幻灯片)|\b(?:create|make|build|generate)\s+(?:a\s+|an\s+|new\s+)*(?:pptx?\b|presentation\b|slide deck\b)/iu;
const ppt = /\.pptx\b|\bpptx?\b|幻灯片|演示文稿|\bslides?\b|\bslide deck\b/iu;
const pageEdit =
  /(?:改|编辑|删|加|调整|更新|替换).*(?:第.{1,6}页|标题|文本框)|(?:edit|change|update|remove|replace).*(?:page|title|textbox)/iu;

export function isPresentation(path: unknown): path is string {
  return (
    typeof path === "string" && /\.pptx$/i.test(path) && isAbsolutePath(path)
  );
}

export type PresentationSelection =
  | {
      readonly path: string;
      readonly createDraft?: boolean;
      readonly canRecoverDraft?: boolean;
    }
  | { readonly choices: readonly string[]; readonly reason?: string };

export function selectPresentation(
  text: string,
  cwd: string,
  panel?: ProjectPanel,
): PresentationSelection | undefined {
  const annotations = text
    .split("\n")
    .filter((line) => line.startsWith(annotationPrefix));
  const slash = /^\/pptx(?:\s|$)/i.test(text);
  const candidates = (panel?.tabs ?? []).flatMap((tab) => {
    const path = tab.data?.path;
    return tab.kind === presentationPanel &&
      isPresentation(path) &&
      !isRemoteProjectPath(path)
      ? [{ id: tab.id, path, canRecoverDraft: tab.data?.createDraft === true }]
      : [];
  });
  if (
    !annotations.length &&
    !slash &&
    !ppt.test(text) &&
    !(candidates.length && pageEdit.test(text))
  )
    return;
  if (annotations.length) {
    const targets = new Map<string, string>();
    try {
      for (const line of annotations) {
        const path: unknown = JSON.parse(line.slice(annotationPrefix.length));
        if (!isPresentation(path) || isRemoteProjectPath(path))
          return { choices: [] };
        targets.set(pathKey(path), path);
      }
    } catch {
      return { choices: [] };
    }
    if (targets.size > 1) return { choices: [...targets.values()] };
    const [target] = targets.values();
    return (
      candidates.find(({ path }) => targets.has(pathKey(path))) ?? {
        path: target!,
      }
    );
  }
  if (/\.ppt\b/i.test(text) && !/\.pptx\b/i.test(text))
    return { choices: [], reason: "旧版 .ppt 不能编辑。请提供 .pptx 文件。" };
  const paths = [...text.matchAll(explicitPath)].map((match) =>
    match.slice(1).find(Boolean)!,
  );
  const requested = [...new Set(paths)];
  const createDraft =
    newDeck.test(text) ||
    /(?:新建|创建|生成|制作|做)(?:一[份个套])(?:关于|用于|介绍)[^，。！？\n]{0,40}(?:\bpptx?\b|演示文稿|幻灯片)/iu.test(
      text,
    ) ||
    ((slash || requested.length > 0) &&
      /^(?:\/pptx\s+)?(?:新建|创建|create)\s+(?:"|`|“|[^\s]+\.pptx|$)/iu.test(
        text,
      ));
  if (requested.length > 1) return { choices: requested };
  const name = requested[0];
  if (name) {
    if (isRemoteProjectPath(name) || /^[a-z]+:\/\//i.test(name))
      return { choices: [] };
    if (!createDraft && !/[/\\]/.test(name)) {
      const matches = candidates.filter(
        ({ path }) => pathName(path).toLowerCase() === name.toLowerCase(),
      );
      if (matches.length === 1) return matches[0];
      if (matches.length > 1)
        return { choices: matches.map(({ path }) => path) };
    }
    const path = isAbsolutePath(name) ? name : joinPath(cwd, name);
    if (createDraft) return { path, createDraft };
    return (
      candidates.find((item) => pathKey(item.path) === pathKey(path)) ?? {
        path,
        createDraft,
      }
    );
  }
  if (createDraft)
    return {
      path: joinPath(cwd, `演示文稿-${crypto.randomUUID().slice(0, 8)}.pptx`),
      createDraft: true,
    };
  const current = candidates.find(
    ({ id }) => panel?.open && panel.active === id,
  );
  return (
    current ??
    (candidates.length === 1
      ? candidates[0]
      : { choices: candidates.map(({ path }) => path) })
  );
}
