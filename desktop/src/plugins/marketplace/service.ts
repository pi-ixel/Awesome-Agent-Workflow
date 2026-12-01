import type { ComponentType } from "react";
import type { MarketplaceKind } from "../../contracts/marketplace/types.ts";

export interface MarketplacePageProps {
  kind: MarketplaceKind;
  initialKeyword: string;
  onSearch: (keyword: string) => void;
  onInstalled: () => void;
  onViewLocal: (name?: string) => void;
}

export interface MarketplaceService {
  readonly Page: ComponentType<MarketplacePageProps> | null;
}

declare module "cordis" {
  interface Context {
    marketplace: MarketplaceService;
  }
}
