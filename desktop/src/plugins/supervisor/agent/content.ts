/**
 * Supervisor 的预制内容：人设、做事方法，各是一个文本文件，随应用发布。
 *
 * - 常驻的只有人设、底线和眼前用得上的方法，其余按需读取；
 * - 用户可以停用底线之外的段落、写自己的准则，叠加在预制之上；
 * - 每份内容按正文算出版本，运行记录写明当时用的是哪一版。
 */
import advance from "./content/advance.md?raw";
import board from "./content/board.md?raw";
import delegate from "./content/delegate.md?raw";
import discuss from "./content/discuss.md?raw";
import handsOn from "./content/hands-on.md?raw";
import persona from "./content/persona.md?raw";
import report from "./content/report.md?raw";
import schedule from "./content/schedule.md?raw";
import type { SupervisorSettings } from "../settings/settings.ts";

export interface ContentSection {
  readonly id: string;
  readonly title: string;
  /** 什么时候用到。 */
  readonly use: string;
  readonly text: string;
  /** 底线，不能停用。 */
  readonly isFixed: boolean;
}

function parse(id: string, raw: string): ContentSection {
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
    text: match[2]!.replace(/\r\n/g, "\n").trim(),
    isFixed: fields.get("fixed") === "true",
  };
}

export const sections: readonly ContentSection[] = [
  parse("persona", persona),
  parse("discuss", discuss),
  parse("delegate", delegate),
  parse("advance", advance),
  parse("hands-on", handsOn),
  parse("report", report),
  parse("board", board),
  parse("schedule", schedule),
];

/** 正文变了版本就变，不靠人记得改编号。 */
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text)
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(36);
}

export const contentVersion = digest(
  sections.map(({ text }) => text).join("\n"),
);

/** 主对话、事项对话，和到点另开的对话，各带上用得着的几段。 */
export type ThreadKind = "main" | "matter" | "run";
const carried: Readonly<Record<ThreadKind, readonly string[]>> = {
  main: ["persona", "discuss", "delegate", "hands-on"],
  matter: ["persona", "discuss", "delegate", "advance", "hands-on"],
  run: ["persona", "discuss", "hands-on"],
};

type Rules = Pick<SupervisorSettings, "rules" | "disabled">;

const isUsed = (section: ContentSection, { disabled }: Rules) =>
  section.isFixed || !disabled.includes(section.id);

export function assemble(
  kind: ThreadKind,
  rules: Rules,
): { readonly text: string; readonly version: string } {
  const wanted = carried[kind];
  const included = sections.filter(
    (section) => wanted.includes(section.id) && isUsed(section, rules),
  );
  const others = sections.filter(
    (section) => !wanted.includes(section.id) && isUsed(section, rules),
  );
  const text = [
    ...included.map((section) => section.text),
    ...(rules.rules.trim()
      ? [
          `用户自己的准则，和上面的默认做法不一致时按这里的（底线除外）：\n${rules.rules.trim()}`,
        ]
      : []),
    ...(others.length
      ? [
          `还有几份做事方法，用到时先用 guide_read 读：\n${others
            .map(({ id, title, use }) => `- ${id}（${title}）：${use}`)
            .join("\n")}`,
        ]
      : []),
  ].join("\n\n");
  return { text, version: `${contentVersion}-${digest(text)}` };
}

export function readGuide(id: string, rules: Rules): string {
  const section = sections.find((item) => item.id === id);
  if (!section || !isUsed(section, rules))
    throw new Error(
      `没有这份说明：${id}。可以读的：${sections
        .filter((item) => isUsed(item, rules))
        .map((item) => item.id)
        .join("、")}`,
    );
  return section.text;
}
