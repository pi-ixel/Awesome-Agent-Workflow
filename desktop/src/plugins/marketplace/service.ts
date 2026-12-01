import type { ComponentType } from "react";
import type { MarketplaceKind } from "../../contracts/marketplace/types.ts";

export interface MarketplaceEntryProps {
  kind: MarketplaceKind;
  onViewLocal: (name: string) => void;
}

export interface MarketplaceService {
  readonly Entry: ComponentType<MarketplaceEntryProps>;
}

declare module "cordis" {
  interface Context {
    marketplace: MarketplaceService;
  }
}
