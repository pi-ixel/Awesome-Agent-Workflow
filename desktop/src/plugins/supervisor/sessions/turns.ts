import type {
  SessionRecordsHost,
  SessionRecordTurn,
} from "../../host/types.ts";
import { scopeOf } from "../agent/sessionTools.ts";

const maxPages = 5;
const pageTurns = 10;

/** 会话记录里最近的几十轮。一次读不完长会话，从最近的往前分几次读。 */
export async function recentTurns(
  records: SessionRecordsHost | undefined,
  session: Parameters<typeof scopeOf>[0],
): Promise<readonly SessionRecordTurn[]> {
  if (!records) return [];
  const scopes = [scopeOf(session)];
  const turns: SessionRecordTurn[] = [];
  const [latest] = await records.read({ scopes, recentTurns: 1 });
  let to = latest?.totalTurns ?? 0;
  for (let page = 0; page < maxPages && to > 0; page++) {
    const fromTurn = Math.max(1, to - pageTurns + 1);
    const [read] = await records.read({
      scopes,
      fromTurn,
      toTurn: to,
      maxChars: 900,
    });
    turns.unshift(...(read?.turns ?? []));
    to = fromTurn - 1;
  }
  return turns;
}
