/** 一行一项：名称、说明、开关；有内容可看可改的，点进去打开。 */
import type { ReactNode } from "react";
import { Badge, ToggleSwitch } from "../../../../shared/ui/controls.tsx";
import { OpenRow } from "./blocks.tsx";

export function SwitchRow({
  name,
  about,
  isOn,
  isEdited = false,
  actions,
  onOpen,
  onToggle,
}: {
  readonly name: string;
  readonly about: string;
  readonly isOn: boolean;
  /** 预置的内容改过了。 */
  readonly isEdited?: boolean;
  readonly actions?: ReactNode;
  /** 没有内容可看的不给，整行不能点。 */
  readonly onOpen?: () => void;
  readonly onToggle: (isOn: boolean) => void;
}) {
  const text = (
    <NameAndAbout name={name} about={about} isOn={isOn} isEdited={isEdited} />
  );
  return (
    <li className="group flex min-h-11 items-center gap-3 border-t border-line first:border-t-0">
      {onOpen ? (
        <OpenRow className="min-h-10" onOpen={onOpen} actions={actions}>
          {text}
        </OpenRow>
      ) : (
        <span className="flex min-w-0 flex-1 items-center py-2">{text}</span>
      )}
      <ToggleSwitch label={name} checked={isOn} onChange={onToggle} />
    </li>
  );
}

/** 名称对齐成一列，说明写在后面。 */
export function NameAndAbout({
  name,
  about,
  isOn = true,
  isEdited = false,
}: {
  readonly name: string;
  readonly about: string;
  readonly isOn?: boolean;
  readonly isEdited?: boolean;
}) {
  return (
    <>
      <span
        className={`w-[7em] shrink-0 pr-2 text-ui-base font-medium [overflow-wrap:anywhere] ${isOn ? "text-ink" : "text-ink-mute"}`}
      >
        {name}
      </span>
      <span
        className={`min-w-0 flex-1 text-ui-base ${isOn ? "text-ink-soft" : "text-ink-mute"}`}
      >
        {about}
      </span>
      {isEdited && (
        <span className="ml-2 flex shrink-0">
          <Badge compact>已修改</Badge>
        </span>
      )}
    </>
  );
}
