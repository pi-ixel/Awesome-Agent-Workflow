/** 挂在输入框上沿的彩灯，Agent 在做事时轮流闪。 */
import { memo, type ComponentType } from "react";

type Tone = "primary" | "secondary" | "tertiary";

/** 一串灯从左到右的颜色。 */
export function garland(
  bulbs: readonly Tone[],
): ComponentType<{ readonly isRunning: boolean }> {
  return memo(function Garland({ isRunning }: { readonly isRunning: boolean }) {
    return (
      <span
        aria-hidden="true"
        className="festival-garland"
        data-running={isRunning || undefined}
      >
        <span className="festival-garland-wire" />
        {bulbs.map((tone, slot) => (
          <span
            key={slot}
            className="festival-garland-bulb"
            data-slot={slot}
            data-tone={tone}
          />
        ))}
      </span>
    );
  });
}
