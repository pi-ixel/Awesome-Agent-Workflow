/** 核对引用：说用户讲过、命令输出过、文件里写着的话，原文里要真的有。 */

/** 去掉空白和终端颜色，再比较。 */
export const squash = (value: string) =>
  value
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .trim()
    // 换行算断句；前面已经有标点的不再加一个。
    .replace(
      /([。，！？；,.!?;、:：])?\s*\n\s*/g,
      (_, stop?: string) => stop ?? "。",
    )
    .replace(/\s+/g, "");

/** 冒号后面不算一句的开头：“拒绝：推送代码”不能引成“推送代码”。 */
const starts = "。，！？；,.!?;、";
const stops = `${starts}:：`;
/** 太短的原话（“好”“可以”）只有自成一句时才说明得了什么。 */
const minQuote = 4;

/**
 * 用户说过这句话：从一句的开头引起，“不要直接改”不能引成“直接改”。
 * 短的要正好是完整的一句。
 */
export function isQuoteOf(message: string, quote: string): boolean {
  const text = squash(message);
  const said = squash(quote).replace(
    /^[。，！？；,.!?;]+|[。，！？；,.!?;]+$/g,
    "",
  );
  if (!said) return false;
  for (let at = text.indexOf(said); at >= 0; at = text.indexOf(said, at + 1)) {
    const isStart = at === 0 || starts.includes(text[at - 1]!);
    const end = text[at + said.length];
    const isEnd = end === undefined || stops.includes(end);
    if (isStart && (isEnd || [...said].length >= minQuote)) return true;
  }
  return false;
}

/** 每次跑都不一样、也说明不了什么的部分：写在括号里的耗时。 */
const timing = /[([]\s*\d+(?:\.\d+)?\s*(?:ms|µs|s|m)\s*[)\]]/g;
const bare = (value: string) =>
  squash(value.replace(timing, "")).replaceAll("。", "");

/**
 * 原文里有这一段；用来核对命令输出和文件内容。
 * 抄的几行中间隔着别的行、或漏了耗时的也算：每一行都要真的在同一份原文里。
 */
export const includesQuote = (text: string, quote: string) => {
  const wanted = bare(quote);
  if (!wanted) return false;
  const whole = bare(text);
  if (whole.includes(wanted)) return true;
  const lines = quote
    .split("\n")
    .map(bare)
    // 只有省略号、分隔线的不算一行。
    .filter((line) => /[\p{L}\p{N}]/u.test(line));
  return (
    lines.length > 1 &&
    lines.some((line) => line.length >= minLine) &&
    lines.every((line) => whole.includes(line))
  );
};
/** 至少有一行说得明白，不能全是“ok”这样的。 */
const minLine = 6;

/** 取出任意结构里的全部文字：各 Agent 放工具输出的位置不同。 */
export function textsOf(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (depth > 6 || typeof value !== "object" || value === null) return "";
  return Object.values(value)
    .map((item) => textsOf(item, depth + 1))
    .filter(Boolean)
    .join("\n");
}
