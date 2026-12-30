/**
 * 正文里提到的一样东西（文件、目录、事项）：图标加名称，浅底，点了打开。
 * 提到什么都用这一个样子，看过一次就认得。
 */
import type { ReactNode } from "react";
import { TextLink } from "./TextLink.tsx";
import "./markdown/reading.css";

export const referenceClass =
  "markdown-reply-file items-center gap-1 rounded-control bg-info-bg pl-1 pr-1.5 text-ui-base";

export function ReferenceLink({
  icon,
  hint,
  onClick,
  children,
}: {
  readonly icon: ReactNode;
  readonly hint?: string | undefined;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <TextLink className={referenceClass} data-hint={hint} onClick={onClick}>
      {icon}
      <span className="min-w-0">
        <span className="truncate">{children}</span>
      </span>
    </TextLink>
  );
}
