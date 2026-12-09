/**
 * A run's feed in words: what each tool call was, said the way a person would, the key a step keeps from one
 * read to the next, and which steps show. The same wording as the PC page (studio/src/ui/run-feed.js): two
 * builds, one wording. Pure, so it is tested without a phone (tools/run-feed-test.mjs).
 */
import type { JobSummary, RunStep } from './api';

/**
 * Each AI tool names its tools its own way (Bash, shell, run_shell_command…); they are matched by what they do.
 * The word for one that is done, and the word while it is still going.
 */
const TOOL_WORDS: [RegExp, string, string][] = [
  [/^(bash|shell|sh|exec|exec_command|run_shell_command|local_shell|command|terminal)$/i, 'Ran', 'Running'],
  [/^(read|read_file|view|cat|open|notebookread|read_many_files)$/i, 'Read', 'Reading'],
  [/^(edit|multiedit|replace|str_replace|str_replace_editor|apply_patch|patch|notebookedit)$/i, 'Edited', 'Editing'],
  [/^(write|write_file|create|create_file)$/i, 'Wrote', 'Writing'],
  [/^(grep|glob|search|rg|find|ls|list|list_directory|search_file_content|codesearch)$/i, 'Searched', 'Searching'],
  [/^(webfetch|web_fetch|fetch)$/i, 'Fetched', 'Fetching'],
  [/^(websearch|web_search|google_web_search)$/i, 'Searched the web for', 'Searching the web for'],
  [/^(task|agent)$/i, 'Asked a helper:', 'Asking a helper:'],
  [/^(todowrite|todo_write|update_plan|todoread)$/i, 'Updated its plan', 'Updating its plan'],
  [/^(skill)$/i, 'Used the skill', 'Using the skill'],
];

type Tool = Pick<RunStep, 'name' | 'summary' | 'state'>;

/**
 * What a tool call was: "Ran npm test", "Read src/x.js", "Edited src/x.js". A tool that is none of the known
 * ones keeps its own name. While it is still going in a live run the word says so: "Running npm test".
 * @returns the words in front, and the rest of the line (a command, a path, a search)
 */
export function toolWords(item: Partial<Tool> | null | undefined, live = false): [string, string] {
  const name = String(item?.name || 'Tool');
  const known = TOOL_WORDS.find(([match]) => match.test(name.trim()));
  if (!known) return [name, String(item?.summary || '')];
  const going = live && item?.state === 'running';
  // The plan a bot keeps has no one line worth showing; everything else shows what it was run on.
  return [going ? known[2] : known[1], /plan$/.test(known[1]) ? '' : String(item?.summary || '')];
}

/** How a tool call stands: one still marked running in a run that has ended never got its result. */
export type ToolState = 'running' | 'done' | 'failed' | 'unfinished' | '';
export const toolState = (item: Pick<RunStep, 'state'>, live: boolean): ToolState => (item.state === 'running' && !live ? 'unfinished' : item.state);
export const TOOL_STATE_WORDS: Record<ToolState, string> = { running: 'Running', done: 'Done', failed: 'Failed', unfinished: 'No result', '': '' };

/** A short, steady hash of a text. */
function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * The key each step keeps from one read to the next: its place in the read moves as the log grows, so an opened
 * tool is found again by what it is, and a step said twice gets a count.
 */
export function feedKeys(feed: Pick<RunStep, 'kind' | 'id' | 'name' | 'input' | 'text'>[]): string[] {
  const seen = new Map<string, number>();
  return feed.map((item) => {
    const base = item.kind === 'tool' && item.id ? `t:${item.id}` : `${item.kind}:${hash(item.kind === 'tool' ? `${item.name} ${item.input}` : item.text)}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base}#${n}` : base;
  });
}

/** How many steps are held back above the last `keep` (0 keeps them all in sight). */
export const heldBack = (steps: number, keep: number) => (keep > 0 ? Math.max(0, steps - keep) : 0);

/** The first line of a text that says something. */
export const firstLine = (text: string) => text.split('\n').find((line) => line.trim())?.trim() || '';

/** A bot by its first name, as a heading says it: "What Builder is doing now". */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || 'the bot';

/** The run of a job whose steps are shown: the one going or waiting to start, else the newest. Runs come newest first. */
export function shownRun<R extends { status: string }>(runs: R[]): { run: R; live: boolean } | null {
  const going = runs.find((r) => r.status === 'running' || r.status === 'queued');
  const run = going ?? runs[0];
  return run ? { run, live: Boolean(going) } : null;
}

/** How a job's outcome was judged, in the chip's words, and whether that is good, bad or neither. */
export const OUTCOME_WORDS: Record<Exclude<JobSummary['outcome'], ''>, { words: string; tone: 'good' | 'bad' | 'plain' }> = {
  met: { words: 'Outcome met', tone: 'good' },
  'not met': { words: 'Outcome not met', tone: 'bad' },
  'report only': { words: 'Report only', tone: 'plain' },
  pass: { words: 'Check passed', tone: 'good' },
  fail: { words: 'Check failed', tone: 'bad' },
};

/** The line under the feed's heading: how live it is, or how much there is. */
export function feedSays(steps: number, live: boolean, trimmed: boolean) {
  if (!steps) return live ? 'Started: nothing written yet. This updates by itself.' : 'The run wrote nothing a person reads.';
  if (live) return 'Live. This updates by itself.';
  return `${steps} step${steps === 1 ? '' : 's'}${trimmed ? ', the end of a long run' : ''}.`;
}
