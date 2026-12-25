/**
 * What a waiting card says and does besides its answer, the parts with no screen in them so they can be tested
 * (tools/card-acts-test.mjs): its facts (what happens, cost, risk, how to undo), the three ways to set it aside,
 * and the rule that a pasted key never goes through the outside link. The screens are ui/CardFacts.tsx and
 * the cards in screens/Job.tsx.
 */
import type { Way } from './connection';

/** What a card says will happen if the owner says yes: the steps, what it costs, what could go wrong, how to undo it. */
export type CardFacts = { what?: string[]; cost?: string; risk?: string; undo?: string };

/** One labelled line of a card's facts. `warn`: a card only the owner may answer that does not say how to undo it. */
export type FactRow = { label: string; text: string; warn?: boolean };

const said = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '');

/**
 * The facts as the card shows them, or null when there is nothing to show. A part that is not said is left out,
 * except the undo of a card only the owner may answer: that one says the bot did not say.
 */
export function factsShown(facts: unknown, must?: boolean): { what: string[]; rows: FactRow[] } | null {
  if (!facts || typeof facts !== 'object') return null;
  const f = facts as Record<string, unknown>;
  const what = Array.isArray(f.what) ? f.what.map(said).filter(Boolean) : [];
  const rows: FactRow[] = [];
  if (said(f.cost)) rows.push({ label: 'Cost', text: said(f.cost) });
  if (said(f.risk)) rows.push({ label: 'Risk', text: said(f.risk) });
  if (said(f.undo)) rows.push({ label: 'How to undo', text: said(f.undo) });
  else if (must) rows.push({ label: 'How to undo', text: 'the bot did not say', warn: true });
  return what.length || rows.length ? { what, rows } : null;
}

/** The ways to set a card aside. `back` brings one back. */
export type SnoozeChoice = 'hour' | 'tomorrow' | 'monday' | 'back';
export const SNOOZE_CHOICES: { id: Exclude<SnoozeChoice, 'back'>; label: string }[] = [
  { id: 'hour', label: 'For an hour' },
  { id: 'tomorrow', label: 'Tomorrow, 9:00' },
  { id: 'monday', label: 'Monday, 9:00' },
];

const pad = (n: number) => String(n).padStart(2, '0');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Set aside until Monday 09:00", in the phone's own time; empty for a time that cannot be read. */
export function asideWords(until: string | null | undefined) {
  const at = until ? new Date(until) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  return `Set aside until ${DAYS[at.getDay()]} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** What the app says when a key would go through the outside link. */
export const KEY_OVER_EDGE = 'A key is not sent through the outside link: Cloudflare can read what passes it. Paste it on the PC, or here at home or over Tailscale.';

/**
 * Sends a key only when the way the app reaches the PC now is not the outside link (`edge`, through Cloudflare,
 * which can read what passes it). `way` asks afresh which way that is; when no way answers, nothing is sent
 * either. `null` is the PC window or the browser preview, where the call never leaves the computer.
 */
export async function offEdge<T>(way: () => Promise<Way | null>, send: () => Promise<T>): Promise<T> {
  const now = await way();
  if (now === 'edge') throw new Error(KEY_OVER_EDGE);
  return send();
}

/** What "Needs you" says when no card waits for an answer: one about a repository is not to be passed over for that. */
export const nothingWaits = (cards: { left?: string; repository?: unknown; archived?: boolean }[]) =>
  cards.some((c) => c.left && !c.archived) ? 'A run left something in a repository. Look at it below before you run git there.'
    : cards.some((c) => c.repository && !c.archived) ? 'A repository needs you to look at it, below.' : 'Nothing waits for you.';
