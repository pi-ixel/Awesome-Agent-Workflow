import { useLayoutEffect, useState } from "react";

// 按一次用户操作创建的对象识别请求。同一目标再次点击会得到新对象。
// 弱引用不会延长页签、项目或会话的寿命。
const consumed = new WeakSet<object>();
export function takeNavigation(request: object) {
  if (consumed.has(request)) return false;
  consumed.add(request);
  return true;
}

// 仅在视图提交后领取。异步加载期间保留本次参数，重新挂载不再领取。
export function useNavigationOnce<T extends object>(request: T | undefined) {
  const read = () => ({
    request,
    value: request && !consumed.has(request) ? request : undefined,
  });
  const [state, set] = useState(read);
  if (state.request !== request) set(read());
  useLayoutEffect(() => {
    if (state.value) takeNavigation(state.value);
  }, [state]);
  return state.value;
}
