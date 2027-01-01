/** 句子里能点的一截字：跟着正文换行，样子由用的地方定。 */
import type { ComponentPropsWithoutRef } from "react";
import { keyboardFocusClass } from "./controls.tsx";

export function TextSpot({
  className = "",
  ...props
}: ComponentPropsWithoutRef<"button">) {
  return (
    <button
      type="button"
      {...props}
      className={`inline text-left [overflow-wrap:anywhere] ${keyboardFocusClass} ${className}`}
    />
  );
}
