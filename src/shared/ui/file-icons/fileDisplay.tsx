import { UiIcon } from "../UiIcon.tsx";
import type { FileIconGlyph } from "./fileDisplayHelpers.ts";
import { fileIconVariantFor } from "./fileDisplayHelpers.ts";

// 标记只占折角下方，避免在小字号下依赖系统字体。
const MARKS: Record<FileIconGlyph, string> = {
  application: "M5.5 9.5h13v10h-13zM6 13h12",
  code: "M9 11l-4 3.5L9 18m6-7 4 3.5-4 3.5m-2-8-2 9",
  config: "M10 10Q8 10 8 12t-2 2q2 0 2 2t2 2m4-8q2 0 2 2t2 2q-2 0-2 2t-2 2",
  markdown: "M6 18v-8l4 5 4-5v8M18 11v6m-1.6-1.5L18 17l1.6-1.5",
  text: "M7 11h10M7 14.5h10M7 18h6",
  image: "M6 18l4-6 3 4 2-3 3 5ZM16 10h.5",
  audio:
    "M10 17V10l7-1v7M10 17a2 1.5 0 1 1-4 0 2 1.5 0 1 1 4 0M17 16a2 1.5 0 1 1-4 0 2 1.5 0 1 1 4 0",
  video: "M9 10v9l8-4.5Z",
  archive: "M10 8h2m0 2h2m-4 2h2m0 2h2m-4 2h4v3h-4z",
  lock: "M7 13h10v6H7zM9 13v-2a3 3 0 0 1 6 0v2",
  docker: "M6 15h12q-4 7-12 0M8 12h.3m3 0h.3m3 0h.3M11.3 9h.3",
  git: "M8 10v6a3 3 0 0 0 6 0v-2l3-3M7 10h2m7 0h2",
  database: "M6 11a6 2 0 1 0 12 0 6 2 0 1 0-12 0v6a6 2 0 0 0 12 0v-6",
};

const LANGUAGE_MARKS: Record<string, string> = {
  typescript: "M5 10h6m-3 0v8m10-8h-3a2 2 0 0 0 0 4h1a2 2 0 0 1 0 4h-3",
  javascript:
    "M10 10v6a2.5 2.5 0 0 1-5 0m13-6h-3a2 2 0 0 0 0 4h1a2 2 0 0 1 0 4h-3",
  python: "M6 18v-8h3a2.5 2.5 0 0 1 0 5H6m7-3 2.5 5 2.5-5m-2.5 5-1.5 2",
  rust: "M9 18v-8h4a2.2 2.2 0 0 1 0 4.4H9m3 0 4 4",
  go: "M11 11a3.6 4 0 1 0 0 6v-3H9m5 1a2.4 3 0 1 0 4.8 0 2.4 3 0 1 0-4.8 0",
  java: "M14 10v5a3 3 0 0 1-6 0M10 10h6",
  css: "M10 10l-2 9m8-9-2 9M6 13h12M6 16h12",
  console: "M6 11l4 3-4 3m6 1h6",
  table: "M6 10h12v9H6zM6 14h12M11 10v9",
};

const FILLED_FILE_MARKS: Readonly<Partial<Record<string, string>>> = {
  excel:
    "M6.8 10h2.7l2.5 3 2.5-3h2.7l-3.85 4.5 3.85 4.5h-2.7L12 16l-2.5 3H6.8l3.85-4.5Z",
  word: "M5 10h2.3l1.7 6 1.8-6h2.4l1.8 6 1.7-6H19l-2.7 9h-2.6L12 13l-1.7 6H7.7Z",
  pdf: "M6 17.9 11.2 10a1 1 0 0 1 1.6 0l5.2 7.9H10v-1.7h4.8L12 12l-3.9 5.9Z",
  powerpoint:
    "M8 10h4.5a3.1 3.1 0 0 1 0 6.2h-2.3V19H8Zm2.2 2v2.2h2.3a1.1 1.1 0 1 0 0-2.2Z",
};

export function FileDisplayIcon({
  name,
  className,
}: {
  /** resolveIconName 的返回（图标名，如 "docker" / "markdown"）。 */
  readonly name: string;
  readonly className?: string;
}) {
  const variant = fileIconVariantFor(name);
  const filledMark =
    Object.hasOwn(FILLED_FILE_MARKS, name) && FILLED_FILE_MARKS[name];
  const language =
    name === "react_ts" ? "typescript" : name === "react" ? "javascript" : name;
  const mark = Object.hasOwn(LANGUAGE_MARKS, language)
    ? LANGUAGE_MARKS[language]
    : MARKS[variant.glyph];
  return (
    <UiIcon viewBox="0 0 24 24" fill={variant.color} className={className}>
      <path d="M5 2h9l7 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" />
      <g fill="var(--color-file-filled-mark)">
        <path d="M14 2v5.5A1.5 1.5 0 0 0 15.5 9H21Z" opacity={0.55} />
        {filledMark ? (
          <path d={filledMark} fillRule="evenodd" />
        ) : (
          <path
            d={mark}
            fill="none"
            stroke="var(--color-file-filled-mark)"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </g>
    </UiIcon>
  );
}
