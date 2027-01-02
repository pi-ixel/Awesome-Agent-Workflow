/** 输入框现在穿的装扮：由别的插件换上、脱下，会话只管照着显示。 */
import { createStore } from "zustand/vanilla";
import type { ComposerCostume } from "../types.ts";

export function createCostumeRack() {
  const store = createStore<{ readonly worn: ComposerCostume | null }>(() => ({
    worn: null,
  }));
  return {
    store,
    wear: (costume: ComposerCostume): (() => void) => {
      store.setState({ worn: costume });
      return () => {
        // 已经换成别的一身时，不把那身也脱了。
        if (store.getState().worn === costume) store.setState({ worn: null });
      };
    },
  };
}
