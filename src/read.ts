/**
 * Reading the door's answers so that a newer door cannot break this app: a field the app does not
 * know is ignored, a missing list is an empty list, and a kind the app has no word for is `other`
 * instead of an error. The screens read what comes out of here.
 */

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

/** One of the values the app knows, or `other`. */
export const known = <T extends string>(value: unknown, values: readonly T[]): T | 'other' =>
  (typeof value === 'string' && (values as readonly string[]).includes(value) ? (value as T) : 'other');

export type HelloAnswer = { away: string | null; tailnet: string | null; edge: { host: string; gate: string } | null; version: string; features: string[] };
/** The door's hello. An older door sends no version and no features: then it has none. */
export function readHello(raw: unknown): HelloAnswer {
  const h = obj(raw);
  const edge = obj(h?.edge);
  return {
    away: typeof h?.away === 'string' && h.away ? h.away : null,
    tailnet: typeof h?.tailnet === 'string' && h.tailnet ? h.tailnet : null,
    edge: edge && typeof edge.host === 'string' && typeof edge.gate === 'string' ? { host: edge.host, gate: edge.gate } : null,
    version: text(h?.version),
    features: list(h?.features).filter((f): f is string => typeof f === 'string'),
  };
}

export const NEEDS_KINDS = ['approval', 'question', 'blocked', 'review', 'failed'] as const;
export type NeedsKind = (typeof NEEDS_KINDS)[number] | 'other';

/** The cards that wait for the owner: each keeps everything it came with, its kind made one the app knows. */
export function readNeeds<T extends { kind: NeedsKind }>(raw: unknown): T[] {
  return list(raw).flatMap((item) => {
    const n = obj(item);
    if (!n) return [];
    return [{ ...n, kind: known(n.kind, NEEDS_KINDS), id: text(n.id), title: text(n.title), detail: text(n.detail), asks: Array.isArray(n.asks) ? n.asks.filter((a) => obj(a)) : undefined } as unknown as T];
  });
}

/** An answer with the lists a screen walks through always there, so a door that leaves one out draws an empty one. */
export function withLists<T>(raw: unknown, names: readonly string[]): T {
  const out: Raw = { ...(obj(raw) ?? {}) };
  for (const name of names) if (!Array.isArray(out[name])) out[name] = [];
  if ('needsYou' in out) out.needsYou = readNeeds(out.needsYou);
  return out as T;
}

export const SUMMARY_LISTS = ['bots', 'projects', 'usage', 'needsYou', 'running', 'queued', 'finished', 'sessions'] as const;
export const MANAGER_LISTS = ['trouble', 'lines', 'bots', 'projects', 'feed', 'needsYou'] as const;

export const CARD_KINDS = ['choice', 'confirm', 'connect'] as const;
export const CARD_STATES = ['pending', 'done', 'cancelled'] as const;

/**
 * A conversation: messages and cards as lists, each card's kind one the app knows. A card in a state
 * the app has no word for is shown as settled, never as one to answer.
 */
export function readChat<T>(raw: unknown): T {
  const c: Raw = { ...(obj(raw) ?? {}) };
  c.messages = list(c.messages).filter((m) => obj(m));
  c.working = c.working === true;
  if (c.cards !== undefined) {
    c.cards = list(c.cards).flatMap((card) => {
      const k = obj(card);
      if (!k) return [];
      const state = known(k.state, CARD_STATES);
      return [{ ...k, kind: known(k.kind, CARD_KINDS), state: state === 'other' ? 'done' : state }];
    });
  }
  return c as T;
}
