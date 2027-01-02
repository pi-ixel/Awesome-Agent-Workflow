/** 展示名保留模型内部的路径，协议和存储始终保留完整标识。 */
export function modelDisplay(id: string, name = id) {
  const slash = id.indexOf("/");
  return slash > 0 && name.startsWith(id.slice(0, slash + 1))
    ? name.slice(slash + 1)
    : name;
}
