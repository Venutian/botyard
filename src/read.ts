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

export const FEED_KINDS = ['said', 'thinking', 'tool', 'error', 'note'] as const;
export const TOOL_STATES = ['running', 'done', 'failed'] as const;
export const OUTCOMES = ['met', 'not met', 'report only', 'pass', 'fail'] as const;
export const JOB_MORE_LISTS = ['children', 'blockedBy', 'blocks', 'documents', 'files', 'products', 'runs'] as const;

/**
 * A run's steps, oldest first. A step of a kind the app has no word for is shown as a note when it has words
 * and left out when it has none; a tool in a state the app does not know has no state. An older door sends
 * no feed at all: that is null, and the screen shows the run's plain log instead.
 */
export function readFeed(raw: unknown) {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((item) => {
    const f = obj(item);
    if (!f) return [];
    const kind = known(f.kind, FEED_KINDS);
    const words = text(f.text);
    if (kind === 'other' && !words) return [];
    const state = known(f.state, TOOL_STATES);
    return [{
      kind: kind === 'other' ? ('note' as const) : kind,
      text: words, name: text(f.name), summary: text(f.summary), input: text(f.input), output: text(f.output),
      state: state === 'other' ? ('' as const) : state,
      depth: typeof f.depth === 'number' && f.depth > 0 ? Math.floor(f.depth) : 0,
      id: text(f.id),
    }];
  });
}

/** A run in full: its feed read as above, and `live` only when the door says so. */
export function readRun<T>(raw: unknown): T {
  const r: Raw = { ...(obj(raw) ?? {}) };
  r.log = list(r.log).filter((line) => obj(line));
  r.feed = readFeed(r.feed);
  r.live = r.live === true;
  r.feedTrimmed = r.feedTrimmed === true;
  return r as T;
}

/** What a job comes to, in a sentence or two. Null when the door sent none (an older door). */
export function readJobSummary(raw: unknown) {
  const s = obj(raw);
  if (!s) return null;
  const outcome = known(s.outcome, OUTCOMES);
  return {
    text: text(s.text).trim(), from: text(s.from), at: typeof s.at === 'string' && s.at ? s.at : null,
    written: s.written === true, outcome: outcome === 'other' ? ('' as const) : outcome, waiting: text(s.waiting).trim(),
  };
}

/** The rest of a job's page: its lists always there, and its summary read as above. */
export function readJobMore<T>(raw: unknown): T {
  const m = withLists<Raw>(raw, JOB_MORE_LISTS);
  m.summary = readJobSummary(m.summary);
  return m as T;
}
