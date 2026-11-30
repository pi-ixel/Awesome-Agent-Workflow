// iframe 仅持有当前编辑历史，持久化草稿由 OfficeDocument 负责。
import { defineStore } from "pinia";
import { useSlidesStore } from "./slides";
import { useMainStore } from "./main";

export const useSnapshotStore = defineStore("snapshot", {
  state: () => ({ history: [], snapshotCursor: -1 }),
  getters: {
    canUndo: (s) => s.snapshotCursor > 0,
    canRedo: (s) => s.snapshotCursor + 1 < s.history.length,
  },
  actions: {
    async addSnapshot(previousSlideIndex) {
      const s = useSlidesStore();
      const value = {
        slides: JSON.parse(JSON.stringify(s.slides)),
        index: s.slideIndex,
      };
      if (this.history[this.snapshotCursor])
        this.history[this.snapshotCursor].index =
          previousSlideIndex ?? s.slideIndex;
      if (
        JSON.stringify(value.slides) ===
        JSON.stringify(this.history[this.snapshotCursor]?.slides)
      )
        return;
      this.history.splice(this.snapshotCursor + 1, Infinity, value);
      if (this.history.length > 50) this.history.shift();
      this.snapshotCursor = this.history.length - 1;
    },
    restore(index) {
      const snap = this.history[index];
      if (!snap) return;
      const s = useSlidesStore();
      s.setSlides(JSON.parse(JSON.stringify(snap.slides)));
      s.updateSlideIndex(snap.index);
      useMainStore().setActiveElementIdList([]);
      this.snapshotCursor = index;
    },
    unDo() {
      if (this.canUndo) this.restore(this.snapshotCursor - 1);
    },
    reDo() {
      if (this.canRedo) this.restore(this.snapshotCursor + 1);
    },
  },
});
