import { useId, type ReactNode } from "react";
import { PageHeader } from "./PageHeader.tsx";
import { SegmentedControl } from "./controls/SegmentedControl.tsx";

export type CapabilityView = "local" | "market";

export interface CapabilityPageTabs {
  readonly value: CapabilityView;
  readonly onChange: (view: CapabilityView) => void;
  readonly content: ReactNode;
  readonly localRevision?: number;
}

export function CapabilityPage({
  title,
  localLabel,
  sectionLabel,
  count,
  actions,
  marketplace,
  localClassName = "",
  children,
}: {
  readonly title: string;
  readonly localLabel: string;
  readonly sectionLabel: string;
  readonly count?: ReactNode;
  readonly actions?: ReactNode;
  readonly marketplace?: CapabilityPageTabs;
  readonly localClassName?: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  const isMarket = marketplace?.value === "market";
  const localTab = `${id}-local-tab`;
  const marketTab = `${id}-market-tab`;
  const localPanel = `${id}-local-panel`;
  const marketPanel = `${id}-market-panel`;

  return (
    <section
      aria-label={sectionLabel}
      className="flex h-full min-h-0 w-full flex-1 flex-col"
    >
      <PageHeader
        title={title}
        bordered
        className="shrink-0"
        count={isMarket ? undefined : count}
        actions={isMarket ? undefined : actions}
        navigation={
          marketplace && (
            <SegmentedControl
              groupLabel={`${title}视图`}
              value={marketplace.value}
              onChange={marketplace.onChange}
              appearance="underline"
              tabs
              options={[
                {
                  value: "local",
                  label: localLabel,
                  id: localTab,
                  panelId: localPanel,
                },
                {
                  value: "market",
                  label: "企业市场",
                  id: marketTab,
                  panelId: marketPanel,
                },
              ]}
            />
          )
        }
      />
      <div
        id={marketplace && localPanel}
        role={marketplace && "tabpanel"}
        aria-labelledby={marketplace && localTab}
        hidden={isMarket}
        className={`flex min-h-0 flex-1 flex-col [&[hidden]]:hidden ${localClassName}`}
      >
        {children}
      </div>
      {marketplace && (
        <div
          id={marketPanel}
          role="tabpanel"
          aria-labelledby={marketTab}
          hidden={!isMarket}
          className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden"
        >
          {isMarket && marketplace.content}
        </div>
      )}
    </section>
  );
}
