/**
 * 工作方法里的一步步：一行一步。找到用户说的是哪一步，只动那一步，其余原样留着；
 * 编了号的，动完把后面的号接上。
 */
interface Row {
  /** 编号或短横之前、之后的空白，连同短横。 */
  readonly lead: string;
  readonly body: string;
  /** 编了号的才有：号后面跟的是点还是顿号。 */
  readonly mark?: string;
  /** 从几号开始数；接着上一步的没有。 */
  readonly start?: number;
}

const rowsOf = (text: string): readonly Row[] => {
  let last = 0;
  return text.split("\n").map((line): Row => {
    const numbered = /^(\s*)(\d+)([.、．)）]\s*)(.*)$/.exec(line);
    if (numbered) {
      const [, lead = "", digits, mark = "", body = ""] = numbered;
      const isNext = last > 0 && Number(digits) === last + 1;
      last = Number(digits);
      return {
        lead,
        mark,
        body: body.trim(),
        ...(isNext ? {} : { start: last }),
      };
    }
    const [, lead = "", body = ""] =
      /^(\s*(?:[-*•]\s+)?)(.*)$/.exec(line) ?? [];
    return { lead, body: body.trim() };
  });
};

const written = (rows: readonly Row[]): string => {
  let last = 0;
  return rows
    .map(({ lead, body, mark, start }) => {
      if (mark === undefined) return `${lead}${body}`.trimEnd();
      last = start ?? last + 1;
      return `${lead}${last}${mark}${body}`;
    })
    .join("\n");
};

/** 每一步说的是什么，不带编号。 */
export const stepsOf = (text: string): readonly string[] =>
  rowsOf(text).flatMap(({ body }) => (body ? [body] : []));

export interface StepEdit {
  /** 动的是原来哪一步；不写是新加一步。 */
  readonly from?: string;
  /** 改成什么；不写是去掉。 */
  readonly to?: string;
  /** 放到哪一步后面；不写就留在原处，新加的放最后。 */
  readonly after?: string;
}
export function editSteps(text: string, { from, to, after }: StepEdit): string {
  const rows = [...rowsOf(text)];
  const find = (step: string) => rows.findIndex(({ body }) => body === step);
  const at = from === undefined ? -1 : find(from);
  if (at >= 0 && to !== undefined && after === undefined) {
    rows[at] = { ...rows[at]!, body: to };
    return written(rows);
  }
  if (at >= 0) {
    const [gone] = rows.splice(at, 1);
    // 去掉的是打头的一步，由下一步接着从那个号数起。
    const next = rows.findIndex(
      ({ mark }, index) => index >= at && mark !== undefined,
    );
    if (gone!.start !== undefined && next >= 0 && !rows[next]!.start)
      rows[next] = { ...rows[next]!, start: gone!.start };
  }
  if (to !== undefined) {
    let before = after === undefined ? rows.length - 1 : find(after);
    // 末尾空着的几行不算。
    while (after === undefined && before >= 0 && !rows[before]!.body)
      before -= 1;
    const { lead = "", mark } = rows[before] ?? {};
    rows.splice(before + 1, 0, {
      lead,
      body: to,
      ...(mark === undefined ? {} : { mark }),
    });
  }
  return written(rows);
}

/** 改前改后差在哪，给人看的一句。 */
export function stepsText(before: string, after: string): string {
  const [old, now] = [stepsOf(before), stepsOf(after)];
  const gone = old.filter((step) => !now.includes(step));
  const fresh = now.filter((step) => !old.includes(step));
  if (!gone.length && !fresh.length) return "调整了先后";
  if (gone.length === 1 && fresh.length === 1)
    return `“${gone[0]}”改成“${fresh[0]}”`;
  return [
    ...fresh.map((step) => `加上“${step}”`),
    ...gone.map((step) => `去掉“${step}”`),
  ].join("，");
}
