/** 预制内容的一份：开头写着叫什么、什么时候用，后面是正文。 */
export interface ContentSection {
  readonly id: string;
  readonly title: string;
  /** 什么时候用到。 */
  readonly use: string;
  /** 做什么、得到什么，给用户看。 */
  readonly does: string;
  readonly text: string;
}

export function parseContent(id: string, raw: string): ContentSection {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  if (!match) throw new Error(`预制内容 ${id} 缺少说明`);
  const fields = new Map(
    match[1]!.split(/\r?\n/).map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()] as const;
    }),
  );
  return {
    id,
    title: fields.get("title") ?? id,
    use: fields.get("use") ?? "",
    does: fields.get("does") ?? "",
    text: match[2]!.replace(/\r\n/g, "\n").trim(),
  };
}

/** 正文变了版本就变，不靠人记得改编号。 */
export function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text)
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(36);
}
