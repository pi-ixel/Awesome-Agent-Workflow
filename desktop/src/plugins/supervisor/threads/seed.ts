/** 谈这件事的那几轮，带进事项自己的对话：从用户提出它的那句起，找不到就取最近几轮。 */
import { isQuoteOf } from "../agent/quotes.ts";
import type { LiveSessionSnapshot } from "../../project/service.ts";
import { lastReplyOf, userMessagesOf } from "../works/runner.ts";
import type { SeedTurn } from "./threads.ts";

const maxRounds = 6;

export function seedTurns(
  said: LiveSessionSnapshot["items"],
  request: string,
): readonly SeedTurn[] {
  const rounds: SeedTurn[] = [];
  for (let end = said.length - 1; end >= 0 && rounds.length < maxRounds;) {
    let start = end;
    while (start > 0 && said[start]!.kind !== "user") start -= 1;
    const round = said.slice(start, end + 1);
    const user = userMessagesOf(round).at(-1) ?? "";
    const assistant = lastReplyOf(round);
    if (user || assistant) rounds.unshift({ user, assistant });
    if (user && isQuoteOf(user, request)) break;
    end = start - 1;
  }
  return rounds;
}
