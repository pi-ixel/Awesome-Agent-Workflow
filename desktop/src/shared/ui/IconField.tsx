import type { ReactNode } from "react";
import { ActionButton } from "./controls.tsx";
import { embeddedFieldClass } from "./inputStyles.ts";

type IconFieldProps = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
} & (
  | {
      readonly kind: "text";
      readonly value: string;
      readonly onChange: (value: string) => void;
    }
  | {
      readonly kind: "action";
      readonly onClick?: () => void;
      readonly children?: ReactNode;
    }
);

const frame =
  "flex min-w-0 w-full overflow-hidden rounded-control border border-line-strong bg-surface";
const row = "min-h-10 text-ui-sm";

/** 图标列和外框统一绘制，文字字段由标签聚焦，选择字段保留整行按钮语义。 */
export function IconField(props: IconFieldProps) {
  const icon = (
    <span
      aria-hidden="true"
      className="flex w-10 shrink-0 items-center justify-center self-stretch border-r border-line text-ink-mute"
    >
      {props.icon}
    </span>
  );
  if (props.kind === "text") {
    return (
      <label className={`${frame} cursor-text`}>
        {icon}
        <input
          type="text"
          aria-label={props.label}
          placeholder={props.label}
          value={props.value}
          disabled={props.disabled}
          onChange={(event) => props.onChange(event.target.value)}
          className={`${embeddedFieldClass} ${row} px-3`}
        />
      </label>
    );
  }
  return (
    <div className={`${frame} flex-col`}>
      {props.children}
      {props.onClick && (
        <ActionButton
          tone="ghost"
          align="start"
          disabled={props.disabled}
          onClick={props.onClick}
          className={`${row} w-full gap-3 rounded-flat`}
          leadingIcon={icon}
        >
          {props.label}
        </ActionButton>
      )}
    </div>
  );
}
