/** 对齐 CodeAgent 1.2616.01。游标指向本页边界，翻页请求不含该条。 */
export function sdkMessagePage(
  data: unknown[] = [],
  previous: string | null = null,
  next: string | null = null,
) {
  return { data, cursor: { previous, next } };
}

/** #737 脱敏复现。serve 把同轮思考与正文合并，片段仍指向各自的原始条目。 */
export function mergedReply(sessionID: string, id: string, text: string) {
  return {
    info: { id, sessionID, role: "assistant", finish: "stop" },
    parts: [
      {
        id: "r-" + id,
        type: "reasoning",
        sessionID,
        messageID: "raw-" + id,
        text: "思考",
      },
      { id: "t-" + id, type: "text", sessionID, messageID: id, text },
    ],
  };
}
