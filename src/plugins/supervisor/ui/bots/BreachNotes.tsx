/** 这句话之后用过的未启用能力：应用不拦截，但要让用户看到。 */
import { useStore } from "zustand";
import { Callout } from "../../../../shared/ui/Callout.tsx";
import { useLatestTalk } from "../Asks.tsx";
import { useSupervisor } from "../supervisorHooks.ts";

export function BreachNotes({ threadId }: { readonly threadId: string }) {
  const { breaches } = useSupervisor();
  const { saidAt } = useLatestTalk();
  const shown = new Set(
    useStore(breaches)
      .filter((item) => item.threadId === threadId && item.at >= saidAt)
      .map(({ text }) => text),
  );
  if (!shown.size) return null;
  return (
    <Callout tone="warn" title="使用了未启用的能力" className="self-stretch">
      <ul>
        {[...shown].map((text) => (
          <li key={text} className="[overflow-wrap:anywhere]">
            {text}
          </li>
        ))}
      </ul>
    </Callout>
  );
}
