export type MarketplaceKind = "skill" | "mcp";

export interface MarketplaceEntry {
  id: string;
  name: string;
  version: string;
  publisher: string;
  description: string;
  tags: string[];
  categories: string[];
  downloads: number | null;
  rating: number | null;
}

export interface MarketplacePage {
  entries: MarketplaceEntry[];
  more: boolean;
  total: number | null;
  pageSize: number;
}

export interface MarketplaceDetail {
  entry: MarketplaceEntry;
  content: string;
  incompatible: string | null;
  manualConfiguration?: MarketplaceMcpConfiguration;
}

export interface MarketplaceMcpConfiguration {
  name: string;
  headers: string[];
}

export interface MarketplacePreview {
  id: number;
  target: string;
  files: string[];
  endpoint: string | null;
  command: string[] | null;
  credentials: string[];
}

export interface MarketplaceSession {
  list(keyword: string, page: number): Promise<MarketplacePage>;
  detail(item: string): Promise<MarketplaceDetail>;
  prepare(item: string, version: string): Promise<MarketplacePreview>;
  install(draft: number): Promise<string>;
  discard(draft: number): Promise<void>;
  close(): Promise<void>;
}

export interface MarketplaceHost {
  open(kind: MarketplaceKind): Promise<MarketplaceSession>;
}
