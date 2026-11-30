<template>
  <Editor v-if="loaded && !readOnly" />
  <section v-else-if="loaded" class="readonly" aria-label="幻灯片预览">
    <button
      @click="slides.updateSlideIndex(slides.slideIndex - 1)"
      :disabled="!slides.slideIndex"
    >
      上一页
    </button>
    {{ slides.slideIndex + 1 }} / {{ slides.slides.length }}
    <button
      @click="slides.updateSlideIndex(slides.slideIndex + 1)"
      :disabled="slides.slideIndex + 1 === slides.slides.length"
    >
      下一页
    </button>
    <ThumbnailSlide :slide="slides.slides[slides.slideIndex]" :size="width" />
  </section>
</template>
<script setup lang="ts">
import { ref, watch, nextTick } from "vue";
import { useMainStore, useSlidesStore, useSnapshotStore } from "@/store";
import useImport from "@/hooks/useImport";
import useHistorySnapshot from "@/hooks/useHistorySnapshot";
import Editor from "@/views/Editor/index.vue";
import ThumbnailSlide from "@/views/components/ThumbnailSlide/index.vue";
import type { PPTElement } from "@/types/slides";
const main = useMainStore(),
  slides = useSlidesStore(),
  history = useSnapshotStore();
const { importPPTXFile, exporting } = useImport(),
  { flushHistorySnapshots } = useHistorySnapshot();
const loaded = ref(false),
  readOnly = ref(false),
  width = ref(innerWidth);
addEventListener("resize", () => (width.value = innerWidth));
let port: MessagePort,
  dirty = false;
const version = ref(0);
const plain = <T,>(s: T): T => JSON.parse(JSON.stringify(s));
function state() {
  return {
    pptist: 1,
    slides: plain(slides.slides),
    theme: plain(slides.theme),
    width: slides.viewportSize,
    ratio: slides.viewportRatio,
  };
}
function publish() {
  if (dirty) {
    dirty = false;
    port.postMessage({ type: "state", state: state() });
  }
}
function html(el?: PPTElement) {
  return el?.type === "text"
    ? el.content
    : el?.type === "shape"
      ? el.text?.content
      : undefined;
}
function dom(content: string) {
  const box = document.createElement("div");
  box.innerHTML = content;
  return box;
}
function selection() {
  const page = slides.slides[slides.slideIndex],
    el = page?.elements.find(
      (e) =>
        main.activeElementIdList.length === 1 &&
        e.id === main.activeElementIdList[0],
    );
  const markup = html(el);
  return el && markup !== undefined
    ? {
        page: page.id,
        id: el.id,
        markup,
        version: version.value,
        description:
          "幻灯片 " + (slides.slideIndex + 1) + " · " + dom(markup).textContent,
      }
    : null;
}
watch(
  () => [
    slides.slides,
    slides.theme,
    slides.viewportSize,
    slides.viewportRatio,
  ],
  () => {
    if (!loaded.value || readOnly.value) return;
    version.value++;
    dirty = true;
    queueMicrotask(publish);
  },
  { deep: true, flush: "sync" },
);
watch(
  () => [main.activeElementIdList, slides.slideIndex, version.value],
  () => {
    if (loaded.value)
      port.postMessage({ type: "selection", selection: selection() });
  },
  { deep: true },
);
async function init(input) {
  readOnly.value = input.readOnly;
  if (input.state.pptist === 1) {
    slides.setSlides(input.state.slides);
    slides.setTheme(input.state.theme);
    slides.setViewportSize(input.state.width);
    slides.setViewportRatio(input.state.ratio);
  } else {
    if (typeof input.state.pptxBytes !== "string")
      throw Error("当前草稿使用旧编辑格式，请先保留草稿并使用文件内容重新打开");
    const bytes = Uint8Array.from(atob(input.state.pptxBytes), (c) =>
      c.charCodeAt(0),
    );
    const done = new Promise<void>((resolve) => {
      const stop = watch(
        exporting,
        (v) => {
          if (!v) {
            stop();
            resolve();
          }
        },
        { flush: "sync" },
      );
    });
    importPPTXFile([new File([bytes], "文稿.pptx")], { cover: true });
    await done;
    if (!slides.slides.length) throw Error("PPTist 未能读取该文稿");
  }
  await flushHistorySnapshots();
  await history.addSnapshot();
  loaded.value = true;
  await nextTick();
  port.postMessage({ type: "ready", state: state() });
}
async function command(msg) {
  switch (msg.action) {
    case "flush":
      dispatchEvent(new Event("aaw-office-flush"));
      (document.activeElement as HTMLElement)?.blur();
      await nextTick();
      await flushHistorySnapshots();
      publish();
      return;
    case "undo":
      if (readOnly.value) return false;
      await flushHistorySnapshots();
      if (!history.canUndo) return false;
      history.unDo();
      publish();
      return true;
    case "apply": {
      if (readOnly.value) throw Error("当前文稿仅供预览");
      const t = msg.target,
        page = slides.slides.find((p) => p.id === t.page),
        el = page?.elements.find((e) => e.id === t.id),
        markup = html(el);
      if (!el || version.value !== t.version || markup !== t.markup)
        throw Error("等待 Agent 时文稿已变化，请重新选择文本框");
      const box = dom(markup);
      const paragraphs = Array.from(box.querySelectorAll("p"));
      if (!paragraphs.length) throw Error("该对象没有可编辑段落");
      await flushHistorySnapshots();
      const lines = msg.value.split(/\r\n|\r|\n/);
      const template = paragraphs.at(-1)!.cloneNode(true);
      while (paragraphs.length < lines.length) {
        const next = template.cloneNode(true) as HTMLParagraphElement;
        paragraphs.at(-1)!.after(next);
        paragraphs.push(next);
      }
      paragraphs.forEach((paragraph, index) => {
        if (index >= lines.length) {
          paragraph.remove();
          return;
        }
        const walker = document.createTreeWalker(
          paragraph,
          NodeFilter.SHOW_TEXT,
        );
        const runs: Node[] = [];
        let node;
        while ((node = walker.nextNode())) runs.push(node);
        if (!runs.length)
          runs.push(paragraph.appendChild(document.createTextNode("")));
        let offset = 0;
        runs.forEach((run, i) => {
          const end = offset + (run.textContent?.length ?? 0);
          run.textContent = lines[index].slice(
            offset,
            i === runs.length - 1 ? undefined : end,
          );
          offset = end;
        });
      });
      slides.updateElement({
        slideId: page.id,
        id: el.id,
        props:
          el.type === "text"
            ? { content: box.innerHTML }
            : { text: { ...el.text, content: box.innerHTML } },
      });
      await history.addSnapshot();
      publish();
      return true;
    }
  }
}
function connect(event: MessageEvent) {
  if (
    event.source !== parent ||
    event.data !== "aaw-office-connect" ||
    !event.ports[0]
  )
    return;
  removeEventListener("message", connect);
  port = event.ports[0];
  port.onmessage = async ({ data }) => {
    try {
      if (data.type === "init") await init(data);
      else
        port.postMessage({
          type: "reply",
          id: data.id,
          value: await command(data),
        });
    } catch (error) {
      port.postMessage({ type: "error", id: data.id, message: String(error) });
    }
  };
}
addEventListener("message", connect);
addEventListener("pagehide", () => {
  dispatchEvent(new Event("aaw-office-flush"));
  publish();
  port?.postMessage({ type: "detached" });
});
parent.postMessage("aaw-office-frame-ready", "*");
</script>
<style>
#app {
  width: 100%;
  height: 100%;
}
.readonly {
  height: 100%;
  overflow: auto;
}
.pptist-editor .layout-content-center {
  flex: 1 1 0%;
  min-width: 0;
}
.pptist-editor .layout-content-right {
  max-width: 32vw;
}
.layout-content-left {
  max-width: 15vw;
}
@media (max-width: 720px) {
  .pptist-editor .layout-content-right {
    display: none;
  }
}
</style>
