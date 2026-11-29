import type { OfficeFormat } from "../../../contracts/office/types.ts";

export function officeFormat(path: string): OfficeFormat | undefined {
  const suffix = /\.(docx|xlsx|pptx|pdf)$/i.exec(path)?.[1]?.toLowerCase();
  switch (suffix) {
    case "docx":
    case "xlsx":
    case "pptx":
    case "pdf":
      return suffix;
  }
}
