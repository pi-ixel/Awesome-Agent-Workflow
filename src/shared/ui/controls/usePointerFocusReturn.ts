import { useEffect } from "react";

/** 鼠标打开浮层后按 Esc，浏览器会给原按钮补上 :focus-visible。
 *  只在本次返回时隐藏焦点底色，保留真实焦点和下一次 Tab 的起点。 */
export function usePointerFocusReturn() {
  useEffect(() => {
    let origin: WeakRef<Element> | undefined;
    const clear = () => {
      origin?.deref()?.removeAttribute("data-pointer-return");
      origin = undefined;
    };
    const pointer = (event: PointerEvent) => {
      clear();
      const control =
        event.target instanceof Element
          ? event.target.closest('button, [role="button"], a[href], summary')
          : null;
      if (control) origin = new WeakRef(control);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        origin?.deref()?.setAttribute("data-pointer-return", "");
      } else {
        clear();
      }
    };
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("keydown", key, true);
      clear();
    };
  }, []);
}
