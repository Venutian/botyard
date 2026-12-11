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

export const PRIORITY_IDS = ['critical', 'high', 'medium', 'low'] as const;
const priorityOf = (v: unknown) => { const p = known(v, PRIORITY_IDS); return p === 'other' ? ('' as const) : p; };

/**
 * A job's place in the line of waiting runs, in the engine's own words (studio/server/engine/start-line.mjs).
 * Null when the door sent none: an older door, a job that runs or is closed.
 */
export function readJobStart(raw: unknown) {
  const s = obj(raw);
  if (!s || !text(s.head)) return null;
  const linked = (v: unknown) => list(v).flatMap((item) => {
    const j = obj(item);
    return j && text(j.jobId) ? [{ jobId: text(j.jobId), ref: text(j.ref), title: text(j.title), why: text(j.why) }] : [];
  });
  return {
    state: text(s.state), head: text(s.head), why: text(s.why), rankNote: text(s.rankNote), bot: text(s.bot),
    busy: linked(s.busy), ahead: linked(s.ahead), moreAhead: count(s.moreAhead),
  };
}

/** The rest of a job's page: its lists always there, its summary and its place in line read as above. */
export function readJobMore<T>(raw: unknown): T {
  const m = withLists<Raw>(raw, JOB_MORE_LISTS);
  m.summary = readJobSummary(m.summary);
  m.start = readJobStart(m.start);
  m.priority = priorityOf(m.priority);
  return m as T;
}

export const WORK_TAB_IDS = ['running', 'next', 'blocked', 'backlog', 'done', 'cancelled', 'all'] as const;
export const DONE_PERIOD_IDS = ['today', 'week', 'ever'] as const;

/** A count as the door sent it: a whole number that is not below nothing, else 0. */
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const named = (v: unknown) => list(v).flatMap((item) => {
  const n = obj(item);
  return n && text(n.id) ? [{ id: text(n.id), name: text(n.name) || text(n.id) }] : [];
});

/**
 * The Work list: every piece of work as one list. A tab or a period the app has no word for is the door's own
 * default (Running now, 7 days); a row keeps every field a screen reads, and a row with no id (nothing to open)
 * is left out; a count that is missing is 0.
 */
export function readWork<T>(raw: unknown): T {
  const w = obj(raw) ?? {};
  const tab = known(w.tab, WORK_TAB_IDS);
  const period = known(w.period, DONE_PERIOD_IDS);
  const rows = list(w.rows).flatMap((item) => {
    const r = obj(item);
    if (!r || !text(r.id)) return [];
    const at = known(r.tab, WORK_TAB_IDS);
    return [{
      id: text(r.id), ref: text(r.ref), title: text(r.title), project: text(r.project), projectId: text(r.projectId), bot: text(r.bot),
      stage: text(r.stage), pill: text(r.pill), note: text(r.note), steps: list(r.steps).filter((s): s is string => typeof s === 'string'),
      fixes: count(r.fixes), since: count(r.since), late: r.late === true, at: count(r.at), tab: at === 'other' || at === 'all' ? ('' as const) : at, snippet: text(r.snippet),
      // Said on the row only when it is not the usual one, and only while the work is open.
      priority: r.open === false ? ('' as const) : priorityOf(r.priority),
    }];
  });
  const counts = obj(w.counts) ?? {};
  const periods = obj(w.periods) ?? {};
  const total = Math.max(count(w.total), rows.length);
  return {
    tab: tab === 'other' ? 'running' : tab, period: period === 'other' ? 'week' : period, rows, shown: rows.length, total, more: w.more === true && total > rows.length,
    counts: Object.fromEntries(WORK_TAB_IDS.map((id) => [id, count(counts[id])])),
    periods: Object.fromEntries(DONE_PERIOD_IDS.map((id) => [id, count(periods[id])])),
    q: text(w.q), projects: named(w.projects), bots: named(w.bots),
  } as T;
}

/** The manager's counts of work, in pieces of work. Null when the door sent none (an older door). */
export function readWorkTotals(raw: unknown) {
  const w = obj(raw);
  if (!w) return null;
  return {
    running: count(w.running), next: count(w.next), blocked: count(w.blocked), backlog: count(w.backlog), done: count(w.done), cancelled: count(w.cancelled),
    open: count(w.open), all: count(w.all),
  };
}

/** The manager's view: its lists always there, and its counts of work read as above. */
export function readManager<T>(raw: unknown): T {
  const m = withLists<Raw>(raw, MANAGER_LISTS);
  m.work = readWorkTotals(m.work);
  return m as T;
}
