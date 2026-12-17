/** What the Models screen says about one free model, in plain words: the same facts as the PC's table (state, last asked, why, back at). */
import type { FreeModel } from './api';

export type FreeTone = 'good' | 'warn' | 'grey';

/** Which colour a state is read in: only an answer is good; a model asked and refused is a warning; one not asked is grey, never a fault. */
export const freeTone = (state: FreeModel['state']): FreeTone => (state === 'available' ? 'good' : state === 'not_checked' ? 'grey' : 'warn');

/** How long ago, in plain words: "just now", "10 min ago", "2 h ago", "3 d ago". */
export function agoWords(stamp: number, now: number) {
  const minutes = Math.round((now - stamp) / 60);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** The lines under a model's name: its state with when it was asked, why, and when it is worth asking again. `clock` writes a time of day. */
export function freeFacts(model: FreeModel, words: Map<string, string>, now: number, clock: (stamp: number) => string) {
  const name = words.get(model.state) ?? model.state;
  const lines = [model.checkedAt ? `${name}, asked ${agoWords(model.checkedAt, now)}` : `${name}, never asked`];
  if (model.why) lines.push(`Said: ${model.why}`);
  if (model.retryAt) lines.push(model.retryAt <= now ? 'Worth asking again now' : `Back at ${clock(model.retryAt)}`);
  return { tone: freeTone(model.state), lines };
}

/** A count in plain words, never calling a model unusable for not having been asked. */
export function freeCounts(free: FreeModel[]) {
  const answering = free.filter((m) => m.state === 'available').length;
  const strong = free.filter((m) => m.state === 'available' && (m.tier ?? 'strong') === 'strong').length;
  const waiting = free.filter((m) => m.state === 'not_checked').length;
  return { answering, strong, waiting };
}
