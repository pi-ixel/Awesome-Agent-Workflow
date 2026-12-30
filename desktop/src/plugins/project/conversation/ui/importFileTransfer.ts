import type { WorkspaceFileReference } from "../../../../shared/workspaceFileReference.ts";
import {
  canReferencePath,
  mergeFileReferences,
} from "../../../../shared/workspaceFileReference.ts";
import { isAbsolutePath, pathName } from "../../../../shared/panelPaths.ts";
import type { DraftImage } from "../../composer/types.ts";
import type { ConversationDocumentView } from "./documentView.ts";
import { imageLimitError, readImageFiles } from "./imageFiles.ts";

export async function importFileTransfer(input: {
  readonly project: string | null;
  readonly references?: readonly WorkspaceFileReference[];
  readonly paths?: readonly string[];
  readonly files?: readonly File[];
  readonly documents?: ConversationDocumentView["fileReferences"];
  readonly canPreviewImages: boolean;
  readonly images: readonly DraftImage[];
}) {
  const references: WorkspaceFileReference[] = [];
  const images: DraftImage[] = [...input.images];
  const failures = new Map<string, number>();
  const fail = (reason: string) =>
    failures.set(reason, (failures.get(reason) ?? 0) + 1);
  const addImage = (image: DraftImage) => {
    const error = imageLimitError([...images, image]);
    if (error) return error;
    images.push(image);
    return null;
  };
  const entries = mergeFileReferences([
    ...(input.references ?? []),
    ...(input.paths ?? []).map((path) => ({
      type: "file" as const,
      path,
      name: pathName(path),
    })),
  ]);
  for (const file of entries) {
    if (
      !input.project ||
      !isAbsolutePath(file.path) ||
      !canReferencePath(input.project, file.path)
    ) {
      fail("路径在当前会话中不可访问");
      continue;
    }
    let entry;
    try {
      entry = await input.documents?.stat(file.path);
    } catch {
      fail("文件或目录不可访问");
      continue;
    }
    const directory = entry?.directory ?? file.type === "directory";
    if (
      !directory &&
      input.canPreviewImages &&
      images.length < 5 &&
      /\.(?:png|jpe?g|gif|webp)$/i.test(file.name)
    ) {
      try {
        const preview = await input.documents?.preview(file.path);
        if (
          preview?.kind === "image" &&
          /^image\/(png|jpeg|webp|gif)$/.test(preview.mime) &&
          !addImage({
            name: file.name,
            block: {
              type: "image",
              mimeType: preview.mime,
              data: preview.content,
            },
          })
        )
          continue;
      } catch {
        // 图片读取失败时仍保留原路径引用。
      }
    }
    references.push({ ...file, type: directory ? "directory" : "file" });
  }
  for (const file of input.files ?? []) {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      fail("无法获取文件路径");
      continue;
    }
    if (!input.canPreviewImages) {
      fail("当前 Agent 不支持图片");
      continue;
    }
    try {
      const [image] = await readImageFiles([file]);
      const error = image && addImage(image);
      if (error) fail(error);
    } catch (error) {
      fail(error instanceof Error ? error.message : "图片读取失败");
    }
  }
  return { references, images: images.slice(input.images.length), failures };
}
