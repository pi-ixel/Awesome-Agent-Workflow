/** 在右边看一份文件：Bot 写好的稿子、汇报里提到的文档。它改了文件，这里跟着变。 */
import { useEffect, useState } from "react";
import { describeUnknownError } from "../../../shared/errors.ts";
import { parentPath } from "../../../shared/panelPaths.ts";
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";
import { stripFrontMatter } from "../../../shared/ui/DocumentPreview.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { resolveIconName } from "../../../shared/ui/file-icons/fileDisplayHelpers.ts";
import { FolderGlyph } from "../../../shared/ui/icons.tsx";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type { FilePreview } from "../../host/types.ts";
import { DocPanel } from "./DocPanel.tsx";
import { iconClass } from "./parts.tsx";
import { useRun, useSupervisor } from "./supervisorHooks.ts";

type Shown = {
  readonly path: string;
  readonly file?: FilePreview;
  readonly error?: string;
};

function useFile(path: string): Shown | undefined {
  const { files } = useSupervisor();
  const [shown, setShown] = useState<Shown>();
  useEffect(() => {
    let isActive = true;
    let release: (() => void) | undefined;
    const show = (next: Shown) => {
      if (isActive) setShown(next);
    };
    const read = () =>
      void files.preview(path).then(
        (file) => show({ path, file }),
        (cause: unknown) => show({ path, error: describeUnknownError(cause) }),
      );
    read();
    files
      .watch([{ path: parentPath(path), recursive: false }], read, () => {})
      .then(
        (stop) => {
          if (isActive) release = stop;
          else stop();
        },
        // 盯不住这个目录，只是不会自己更新。
        () => {},
      );
    return () => {
      isActive = false;
      release?.();
    };
  }, [files, path]);
  return shown?.path === path ? shown : undefined;
}

export function FilePanel({ path }: { readonly path: string }) {
  const { view, files } = useSupervisor();
  const run = useRun();
  const { file, error } = useFile(path) ?? {};
  const name = basenameOf(path);
  const text = file?.kind === "text" ? file.content : "";
  return (
    <DocPanel
      name={name}
      hint={path}
      icon={
        <FileDisplayIcon
          name={resolveIconName(name)}
          className="ui-icon-16 block"
        />
      }
      actions={
        <>
          {text && <CopyButton iconOnly size="md" getText={() => text} />}
          <IconButton
            iconSize="compact"
            aria-label="打开所在文件夹"
            data-hint="打开所在文件夹"
            className={iconClass}
            onClick={() => void run(files.openInFileManager(path, "reveal"))}
          >
            <FolderGlyph isExpanded={false} className="ui-icon-14" />
          </IconButton>
        </>
      }
      onClose={() => view.setState({ openedFile: null })}
    >
      {error !== undefined ? (
        <p className="text-ui-base text-ink-soft [overflow-wrap:anywhere]">
          这个文件打不开：{error}
        </p>
      ) : file?.kind === "image" ? (
        <img
          alt={name}
          src={`data:${file.mime};base64,${file.content}`}
          className="max-w-full"
        />
      ) : /\.(?:md|markdown)$/i.test(name) ? (
        <MarkdownView text={stripFrontMatter(text)} />
      ) : (
        <pre className="font-mono text-ui-sm text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">
          {text}
        </pre>
      )}
    </DocPanel>
  );
}
