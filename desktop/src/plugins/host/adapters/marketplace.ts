import type {
  MarketplaceDetail,
  MarketplaceHost,
  MarketplacePage,
  MarketplacePreview,
} from "../../../contracts/marketplace/types.ts";
import type { NativeInvoke } from "./invoke.ts";

export function createMarketplaceHost(invoke: NativeInvoke): MarketplaceHost {
  return {
    async open(kind) {
      const id = await invoke<number>("marketplace_open", { kind });
      return {
        list: (keyword, page) =>
          invoke<MarketplacePage>("marketplace_list", { id, keyword, page }),
        detail: (item) =>
          invoke<MarketplaceDetail>("marketplace_detail", { id, item }),
        prepare: (item, version) =>
          invoke<MarketplacePreview>("marketplace_prepare", {
            id,
            item,
            version,
          }),
        install: (draft) =>
          invoke<string>("marketplace_install", { id, draft }),
        discard: (draft) => invoke<void>("marketplace_discard", { id, draft }),
        close: () => invoke<void>("marketplace_close", { id }),
      };
    },
  };
}
