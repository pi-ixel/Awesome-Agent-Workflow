/**
 * 同一条标准写在两件事里：原来那件事，和它交给 Bot 的那一份（criterion.of 记着对应哪条）。
 * 一边的标准改了，算出另一边要跟着怎么变。
 *
 * - 往下：原来那件事改写、去掉的，Bot 那一份里对应的跟着改写、去掉；
 * - 往上：用户直接跟 Bot 改了要求，原来那件事对应的跟着改；新加的也加过去，由这一份负责。
 */
import { nextNumber } from "./numbers.ts";
import { ownersOf, type Criterion, type Matter } from "./model.ts";

export interface TermsShift {
  /** 要跟着变的是哪件事。 */
  readonly matterId: string;
  /** 从 Bot 那边传上来的。 */
  readonly isUp: boolean;
  /** 传上来时，是原来那件事的哪一份。 */
  readonly workId: string;
  /** 改了什么，说给 Supervisor 听。 */
  readonly words: readonly string[];
  readonly basis: string;
  readonly update: (matter: Matter) => Matter;
  /** 新加的传上去之后，这边记下对应哪一条。 */
  readonly link?: (matter: Matter) => Matter;
}

const rewritten = (item: Criterion, text: string): Criterion => ({
  id: item.id,
  text,
  state: "open",
  note: "",
  ...(item.of ? { of: item.of } : {}),
});

function down(before: Matter, after: Matter, child: Matter): TermsShift | null {
  const texts = new Map(after.criteria.map(({ id, text }) => [id, text]));
  const isTouched = child.criteria.some(({ of, text }) => {
    if (!of || !before.criteria.some(({ id }) => id === of)) return false;
    return texts.get(of) !== text;
  });
  if (!isTouched) return null;
  return {
    matterId: child.id,
    isUp: false,
    workId: child.parent!.workId,
    words: [],
    basis: "",
    update: (matter) => ({
      ...matter,
      criteria: matter.criteria.flatMap((item) => {
        if (!item.of) return [item];
        const text = texts.get(item.of);
        return text === undefined
          ? []
          : [text === item.text ? item : rewritten(item, text)];
      }),
    }),
  };
}

function up(before: Matter, after: Matter, parent: Matter): TermsShift | null {
  const { workId } = after.parent!;
  const changed = after.criteria.filter(({ id, of, text }) => {
    const old = before.criteria.find((item) => item.id === id);
    return of && old && old.text !== text;
  });
  const dropped = before.criteria.filter(
    ({ id, of }) => of && !after.criteria.some((item) => item.id === id),
  );
  const added = after.criteria.filter(
    ({ id, of }) => !of && !before.criteria.some((item) => item.id === id),
  );
  if (!changed.length && !dropped.length && !added.length) return null;
  const start = nextNumber(
    [
      ...parent.criteria,
      ...parent.changes.flatMap((change) => [
        ...change.before.criteria,
        ...change.after.criteria,
      ]),
    ].map(({ id }) => id),
  );
  const idOf = new Map(
    added.map(({ id }, index) => [id, `c${start + index}`] as const),
  );
  return {
    matterId: parent.id,
    isUp: true,
    workId,
    words: [
      ...changed.map(({ id, text }) => {
        const old = before.criteria.find((item) => item.id === id)!;
        return `「${old.text}」改成「${text}」`;
      }),
      ...dropped.map(({ text }) => `不要了「${text}」`),
      ...added.map(({ text }) => `新加「${text}」`),
    ],
    basis: "",
    update: (matter) => {
      // 别的几份也负责的那条还留着，只是这一份不用再管。
      const isGone = (id: string) =>
        dropped.some(({ of }) => of === id) &&
        ownersOf(matter, id).every((work) => work.id === workId);
      return {
        ...matter,
        criteria: [
          ...matter.criteria.flatMap((item) => {
            if (isGone(item.id)) return [];
            const next = changed.find(({ of }) => of === item.id);
            return [next ? rewritten(item, next.text) : item];
          }),
          ...added.map(({ id, text }): Criterion => ({
            id: idOf.get(id)!,
            text,
            state: "open",
            note: "",
          })),
        ],
        works: matter.works.map((work) =>
          work.id !== workId || (matter.works.length < 2 && !work.criteria)
            ? work
            : {
                ...work,
                criteria: [
                  ...(work.criteria ?? []).filter(
                    (id) => !dropped.some(({ of }) => of === id),
                  ),
                  ...idOf.values(),
                ],
              },
        ),
      };
    },
    ...(added.length
      ? {
          link: (matter: Matter) => ({
            ...matter,
            criteria: matter.criteria.map((item) =>
              idOf.has(item.id) && !item.of
                ? { ...item, of: idOf.get(item.id)! }
                : item,
            ),
          }),
        }
      : {}),
  };
}

export function sharedTerms(
  before: Matter,
  after: Matter,
  get: (id: string) => Matter | undefined,
): readonly TermsShift[] {
  const parent = after.parent && get(after.parent.matterId);
  const shifts = after.works.flatMap(({ matterId }) => {
    const child = matterId ? get(matterId) : undefined;
    return child ? (down(before, after, child) ?? []) : [];
  });
  const upward = parent ? up(before, after, parent) : null;
  return upward ? [...shifts, upward] : shifts;
}
