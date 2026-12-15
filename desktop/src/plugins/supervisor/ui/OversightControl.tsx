/** 主动跟进的开关；替你定多少、每天最多看几次收在设置里，次数用完时才写出来。 */
import { useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { useAnchoredPopover } from "../../../shared/ui/controls/useAnchoredPopover.ts";
import { ToggleSwitch } from "../../../shared/ui/controls.tsx";
import { SlidersHorizontalIcon } from "../../../shared/ui/icons.tsx";
import {
  dailyLimits,
  stances,
  usedToday,
  type Stance,
} from "../oversight/overseer.ts";
import { useSupervisor } from "./supervisorHooks.ts";

export function OversightControl() {
  const { overseer } = useSupervisor();
  const state = useStore(overseer.store);
  const used = usedToday(state);
  const isUsedUp = state.isOn && used >= state.dailyLimit;
  return (
    <div className="flex items-center gap-2 text-ui-caption text-ink-soft">
      {isUsedUp && (
        <span className="text-warn tabular-nums">
          今天 {state.dailyLimit} 次已用完
        </span>
      )}
      {state.isOn && (
        <Settings
          used={used}
          limit={state.dailyLimit}
          stance={state.stance}
          onLimitChange={overseer.setDailyLimit}
          onStanceChange={overseer.setStance}
        />
      )}
      <span data-hint="会话停下、出错或很久没动静时，Supervisor 先看一眼：能接着做的让会话接着做，需要你的再叫你">
        主动跟进
      </span>
      <ToggleSwitch
        label="主动跟进"
        checked={state.isOn}
        onChange={overseer.setOn}
      />
    </div>
  );
}

function Settings({
  used,
  limit,
  stance,
  onLimitChange,
  onStanceChange,
}: {
  readonly used: number;
  readonly limit: number;
  readonly stance: Stance;
  readonly onLimitChange: (limit: number) => void;
  readonly onStanceChange: (stance: Stance) => void;
}) {
  const [isOpen, setOpen] = useState(false);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useAnchoredPopover(isOpen, containerRef, panelRef);
  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [isOpen]);
  return (
    <div
      ref={containerRef}
      className="inline-flex"
      onKeyDown={(event) => {
        if (!isOpen || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }}
    >
      <IconButton
        ref={triggerRef}
        iconSize="compact"
        type="button"
        aria-label="主动跟进设置"
        data-hint="主动跟进设置"
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        onClick={() => setOpen(!isOpen)}
        className="rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink"
      >
        <SlidersHorizontalIcon className="ui-icon-14" />
      </IconButton>
      {isOpen && (
        <div
          ref={panelRef}
          id={panelId}
          popover={
            typeof HTMLElement.prototype.showPopover === "function"
              ? "manual"
              : undefined
          }
          role="group"
          aria-label="主动跟进设置"
          className="absolute z-40 rounded-popover border border-line-strong bg-surface px-3.5 py-3 text-ui-caption text-ink shadow-floating selection-popup"
        >
          <div
            className="mb-2"
            data-hint="会话提问、做完停下时，Supervisor 能替你回答和结束到什么程度。删除、推送、对外发送和超出目标的事总是问你"
          >
            替你定多少
          </div>
          <SegmentedControl
            groupLabel="替你定多少"
            value={stance}
            onChange={onStanceChange}
            options={stances}
          />
          <div className="mt-4 mb-2 flex items-baseline justify-between gap-6">
            <span>每天最多看几次</span>
            <span className="text-ui-sm text-ink-mute tabular-nums">
              今天 {used} 次
            </span>
          </div>
          <SegmentedControl
            groupLabel="每天最多看几次"
            value={limit}
            onChange={onLimitChange}
            options={[...new Set<number>([...dailyLimits, limit])]
              .sort((a, b) => a - b)
              .map((value) => ({ value, label: String(value) }))}
          />
        </div>
      )}
    </div>
  );
}
