export interface OfficeEditTarget {
  description: string;
  apply(value: string): void | Promise<void>;
}

// Bind a reply to the exact mounted editor and edit generation that supplied its selection.
export function prepareOfficeEdit(
  target: OfficeEditTarget,
  revision: () => number,
) {
  const version = revision();
  const token = crypto.randomUUID();
  let consumed = false;
  return {
    token,
    instruction: [
      "直接修改当前 Office 草稿。仅返回一行 JSON，Desktop 会把 value 写入选区。",
      "无需使用文件工具。选区：" + target.description,
      JSON.stringify({ officeEdit: token, value: "替换后的内容" }),
    ].join("\n"),
    receive(text: string): boolean | Promise<boolean> {
      let reply: unknown;
      try {
        reply = JSON.parse(
          text
            .trim()
            .replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, ""),
        );
      } catch {
        return false;
      }
      if (
        consumed ||
        !reply ||
        typeof reply !== "object" ||
        !("officeEdit" in reply) ||
        !("value" in reply) ||
        reply.officeEdit !== token ||
        typeof reply.value !== "string"
      )
        return false;
      consumed = true;
      if (version !== revision())
        throw new Error("等待 Agent 时文档已编辑，请重新选择并发送。");
      const result = target.apply(reply.value);
      return result ? result.then(() => true) : true;
    },
  };
}
