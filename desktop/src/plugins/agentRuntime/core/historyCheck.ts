/** 两端可能使用不同的换行和分片。只保留末尾一小段用于原位核验。 */
export function replyTail(text: string, previous = "") {
  return (previous + text.replace(/\s/g, "")).slice(-192);
}

export function verifyReply(expected: string | undefined, actual: string) {
  if (expected && !actual.endsWith(expected))
    throw new Error("原会话最近的回复与目标端不一致");
}
