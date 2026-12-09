/**
 * The Work list in words: its tabs, the word and tone of a row's chip, what an empty tab says, and "last touched"
 * in short. The same wording as the PC page (studio/src/ui/studio-work.js) and the same tabs as the door
 * (studio/server/lib/work-list.mjs): two builds, one wording. Pure, so it is tested without a phone
 * (tools/work-list-test.mjs).
 */
import type { DonePeriod, JobPile, WorkRow, WorkTab } from './api';

/** The tabs, in the order they are shown, with the words on each. One row stands in exactly one of the first six. */
export const WORK_TABS: [WorkTab, string][] = [
  ['running', 'Running now'], ['next', 'Up next'], ['blocked', 'Blocked'], ['backlog', 'Backlog'],
  ['done', 'Done'], ['cancelled', 'Cancelled'], ['all', 'All'],
];
/** How far back the Done tab looks. */
export const DONE_PERIODS: [DonePeriod, string][] = [['today', 'Today'], ['week', '7 days'], ['ever', 'All time']];
/** Rows asked for at a time; "Show 40 more" asks for that many again. */
export const WORK_PAGE = 40;

/** What a chip's colour says: nothing (quiet), working or done well, being checked, slow, held up, or waits for the owner. */
export type ChipTone = 'quiet' | 'good' | 'info' | 'warn' | 'bad' | 'yours';

/** Where a piece of work stands, in a word, and the tone of its chip. */
export const STAGE: Record<string, [string, ChipTone]> = {
  queued: ['Waiting', 'quiet'], build: ['Building', 'good'], fix: ['Failed its check', 'bad'], check: ['Checking', 'info'],
  ruling: ['Checking', 'info'], ruled: ['Ruling', 'info'], blocked: ['Blocked', 'bad'], failed: ['Failed', 'bad'], merge: ['To merge', 'good'],
  push: ['To push', 'good'], done: ['Done', 'good'], stopped: ['Cancelled', 'quiet'], replaced: ['Replaced', 'quiet'],
  passed: ['To merge', 'warn'], built: ['Built', 'good'], merged: ['Merged', 'good'], pushed: ['Pushed', 'good'], kept: ['Kept here', 'good'],
  waits: ['Waits for you', 'yours'],
};

/** A row's chip: its pill's word when it has one, else its stage's. Work nobody has been given yet says Backlog. A stage the app has no word for keeps its own. */
export function workChip(row: Pick<WorkRow, 'tab' | 'stage' | 'pill'>): [string, ChipTone] {
  if (row.tab === 'backlog' && row.stage === 'queued') return ['Backlog', 'quiet'];
  return STAGE[row.pill || row.stage] ?? [row.pill || row.stage || 'Open', 'quiet'];
}

/** Who is on it and what they are doing, with the bot said by its first name, as everywhere else. */
export function workNote(row: Pick<WorkRow, 'bot' | 'note'>): string {
  const first = row.bot.trim().split(/\s+/)[0] || '';
  return row.bot && first ? row.note.split(row.bot).join(first) : row.note;
}

const EMPTY: Record<Exclude<WorkTab, 'done'>, string> = {
  running: 'No bot is working on anything right now.',
  next: 'Nothing waits to start.',
  blocked: 'Nothing is blocked.',
  backlog: 'The backlog is empty.',
  cancelled: 'Nothing was cancelled.',
  all: 'No work yet. Give the crew a job.',
};
const DONE_EMPTY: Record<DonePeriod, string> = { today: 'Nothing was finished today.', week: 'Nothing was finished in the last 7 days.', ever: 'Nothing is finished yet.' };

/** What a tab with no rows says. With a filter on, it says the filters hide them (and the screen offers to clear them). */
export function emptyWords(tab: WorkTab, period: DonePeriod, filtered: boolean): string {
  if (filtered) return `No work matches these filters${tab === 'all' ? '' : ' in this tab'}.`;
  return tab === 'done' ? DONE_EMPTY[period] : EMPTY[tab];
}

/** How long ago, short: "now", "12 min", "3 h", "4 d", then the date (with its year when it is far back). */
export function shortAgo(then: number | null | undefined, now = Date.now()): string {
  if (!then) return '';
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  if (minutes < 30 * 1440) return `${Math.round(minutes / 1440)} d`;
  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(now - then > 300 * 86_400_000 ? { year: 'numeric' } : {}) });
}

/** The words on "Show more": as many as the next ask brings. */
export const moreWords = (shown: number, total: number) => `Show ${Math.max(1, Math.min(WORK_PAGE, total - shown))} more`;

/**
 * The tab an older "pile" of jobs opens: a link made for the piles (a line on Home, a widget) lands on the
 * tab that holds the same work. "Done today" opens Done on today.
 */
export function tabOfPile(pile: JobPile | undefined): { tab: WorkTab; period?: DonePeriod } {
  switch (pile) {
    case 'inhand': case 'active': return { tab: 'running' };
    case 'waiting': return { tab: 'next' };
    case 'blocked': return { tab: 'blocked' };
    case 'backlog': return { tab: 'backlog' };
    case 'today': return { tab: 'done', period: 'today' };
    case 'done': return { tab: 'done' };
    case 'cancelled': return { tab: 'cancelled' };
    case 'all': return { tab: 'all' };
    default: return { tab: 'running' };
  }
}
