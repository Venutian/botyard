/**
 * Standing rules for cards, the parts with no screen in them so they can be tested (tools/card-rules-test.mjs):
 * which answers a card offers for "Always for this kind", the ask that goes to the phone door, and the lines a
 * try is shown as. The screens are ui/Always.tsx (on a card) and screens/CardRules.tsx (the list).
 */
import type { Answer, Question, RuleAsk, RuleScope, RuleTry } from './api';

/** One answer a rule could repeat: its words on the button, and the answer as the door takes it. */
export type AlwaysPick = { label: string; verb: RuleAsk['verb']; answers?: Answer[] };

/**
 * The answers a card offers for a rule. None when the card may not get a rule (the server says so by leaving
 * `rule` out: money, a store release, deleting unmerged work, final art, a sign-in). A yes-or-no card offers
 * its yes and its no; a question offers each choice, when it asks one thing with one pick.
 */
export function alwaysPicks(question: Question): AlwaysPick[] {
  if (!question.rule) return [];
  if (question.kind === 'confirm') return [{ label: question.accept, verb: 'accept' }, { label: question.reject, verb: 'reject' }];
  if (question.kind !== 'choice') return [];
  const [item, ...more] = question.items;
  if (!item || more.length || item.multiple) return [];
  return item.options.map((option) => ({ label: option.label, verb: 'respond' as const, answers: [{ questionId: item.id, optionIds: [option.id] }] }));
}

/** Why a card that may get a rule offers no answer for one. */
export const NO_PICKS = 'This card asks more than one thing, so one answer cannot be a rule. Answer it above.';

/** The ask for the door: the card, the answer picked, and whose cards the rule is for. */
export const ruleAsk = (jobId: string, cardId: string, pick: AlwaysPick, always: RuleScope): RuleAsk => ({ jobId, cardId, verb: pick.verb, ...(pick.answers ? { answers: pick.answers } : {}), always });

/** The cards a try found, one line each, and how many more there were. */
export function tryLines(found: RuleTry): string[] {
  const lines = found.cards.map((card) => `${card.job ? `${card.job} · ` : ''}${card.title}: ${card.answer}`);
  const more = found.count - found.cards.length;
  return more > 0 ? [...lines, `and ${more} more`] : lines;
}
