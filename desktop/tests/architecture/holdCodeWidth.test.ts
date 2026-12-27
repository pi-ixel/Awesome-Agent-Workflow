// @vitest-environment jsdom
import {expect,it} from "vitest";
import {holdCodeWidth} from "../../src/plugins/workbench/ui/right-panel/holdCodeWidth.ts";

it("右栏拖动只锁定可见换行源码，结束或取消后释放宽度",()=>{
  const panel=document.createElement("aside");
  panel.innerHTML='<div data-wrap-source></div><div data-wrap-source hidden></div><div></div>';
  const code=panel.firstElementChild as HTMLElement;
  Object.defineProperty(code,"offsetWidth",{value:720});
  const release=holdCodeWidth(panel);
  expect(code.style.width).toBe("720px");
  expect(panel.querySelectorAll("[style]")).toHaveLength(1);
  release?.();
  expect(code.style.width).toBe("");
});
