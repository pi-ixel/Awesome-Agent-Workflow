/** 设置里的实验性功能：一项一个开关。 */
import { useState } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { ToggleSwitch } from "../../../shared/ui/controls.tsx";
import {
  SettingCard,
  SettingRow,
} from "../../../shared/ui/SettingsPageParts.tsx";
import type { ExperimentId, Experiments } from "../types.ts";

const items: readonly {
  readonly id: ExperimentId;
  readonly label: string;
  readonly desc: string;
}[] = [
  {
    id: "supervisor",
    label: "Supervisor",
    desc: "把交代的事整理成跟进项，盯着会话做完，按你给的分寸替你定，都记在账本里。关闭后入口和看板里的对话一起隐藏，记录保留。",
  },
];

export function ExperimentsSettings({
  store,
  change,
}: {
  readonly store: StoreApi<Experiments>;
  readonly change: (id: ExperimentId, isOn: boolean) => Promise<void>;
}) {
  const experiments = useStore(store);
  const [pending, setPending] = useState<ExperimentId | null>(null);
  const [error, setError] = useState("");
  return (
    <SettingCard label="实验性功能">
      {items.map(({ id, label, desc }) => (
        <SettingRow
          key={id}
          label={label}
          desc={desc}
          footer={
            error ? (
              <p role="alert" className="text-ui-caption text-danger-ink">
                {error}
              </p>
            ) : undefined
          }
          footerAlign="start"
        >
          <ToggleSwitch
            label={label}
            checked={experiments[id]}
            pending={pending === id}
            onChange={(next) => {
              setPending(id);
              setError("");
              void change(id, next)
                .catch((cause: unknown) =>
                  setError(
                    cause instanceof Error ? cause.message : String(cause),
                  ),
                )
                .finally(() => setPending(null));
            }}
          />
        </SettingRow>
      ))}
    </SettingCard>
  );
}
