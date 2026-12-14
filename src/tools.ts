/**
 * The Tools screens' words and sums (screens/Tools.tsx): which cards show for a search, what a form starts with,
 * what it sends, and how a run reads. The PC decides what a tool may take; this only keeps the form honest
 * before it asks.
 */
import type { ToolCard, ToolInput, ToolList, ToolRunLine } from './api';

export type ToolValue = string | boolean;
export type ToolValues = Record<string, ToolValue>;

/** The cards by kind, in the PC's order, narrowed to the ones a search matches (name, what it does, kind). */
export function toolsByKind(list: Pick<ToolList, 'kinds' | 'tools'>, search = ''): { id: string; name: string; tools: ToolCard[] }[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return list.kinds
    .map((kind) => ({
      ...kind,
      tools: list.tools.filter((tool) => {
        if (tool.kind !== kind.id) return false;
        const text = `${tool.name} ${tool.does} ${kind.name}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    }))
    .filter((group) => group.tools.length);
}

/** What a tool's form shows before anything is typed: each input's default, a toggle off, the rest empty. */
export function startValues(inputs: ToolInput[], kept: Record<string, unknown> = {}): ToolValues {
  const values: ToolValues = {};
  for (const input of inputs) {
    const from = kept[input.name] ?? input.default;
    if (input.type === 'toggle') values[input.name] = from === true;
    else values[input.name] = from === undefined || from === null ? '' : String(from);
  }
  return values;
}

/** What the form sends, or the first thing that is missing or wrong, in the words the PC would use. */
export function sendValues(inputs: ToolInput[], values: ToolValues): { inputs: Record<string, string | number | boolean>; problem: string } {
  const out: Record<string, string | number | boolean> = {};
  for (const input of inputs) {
    const value = values[input.name];
    if (input.type === 'toggle') {
      out[input.name] = value === true;
      continue;
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) {
      if (input.required) return { inputs: out, problem: `${input.label} is needed` };
      continue;
    }
    if (input.type === 'number') {
      const n = Number(text.replace(',', '.'));
      if (!Number.isFinite(n)) return { inputs: out, problem: `${input.label} is a number` };
      if (input.whole && !Number.isInteger(n)) return { inputs: out, problem: `${input.label} is a whole number` };
      if (input.min !== undefined && n < input.min) return { inputs: out, problem: `${input.label} is ${input.min} at least` };
      if (input.max !== undefined && n > input.max) return { inputs: out, problem: `${input.label} is ${input.max} at most` };
      out[input.name] = n;
      continue;
    }
    out[input.name] = text;
  }
  return { inputs: out, problem: '' };
}

const STATES: Record<string, string> = { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped', over: 'Over its time limit' };
export const stateWord = (state: string) => STATES[state] ?? state;

/** How long a run took, or has taken so far. */
export function took(run: Pick<ToolRunLine, 'at' | 'endedAt'>, now = Date.now()): string {
  const s = Math.max(0, Math.round(((run.endedAt || now) - run.at) / 1000));
  return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
}

/** A run in one line: how it ended, how long it took, what it made. */
export function runLine(run: ToolRunLine, now = Date.now()): string {
  const made = run.results ? `, ${run.results} ${run.results === 1 ? 'file' : 'files'}` : '';
  return `${stateWord(run.state)} ${run.state === 'running' ? 'for' : 'in'} ${took(run, now)}${made}`;
}

/** What a card says under its name when it cannot be started, or how its last run went. */
export function cardNote(tool: ToolCard, now = Date.now()): string {
  if (!tool.runnable) return tool.why;
  if (tool.running.length) return 'Running now';
  return tool.last ? `Last run: ${runLine(tool.last, now).toLowerCase()}` : '';
}

/** A file's size in words. */
export const sizeWords = (n: number) => (n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MB` : `${Math.max(n ? 1 : 0, Math.round(n / 1024))} KB`);

/** A picked file as the form shows it: its name, then the two folders it is in. */
export function pickedWords(file: string): { name: string; where: string } {
  const parts = file.split('/').filter(Boolean);
  return { name: parts[parts.length - 1] ?? '', where: parts.slice(-3, -1).join('/') };
}

/** The end of a long output: the phone keeps the last part, and says the start is on the PC. */
export const OUTPUT_KEPT = 6_000;
export function tailOf(text: string, more: string): string {
  const all = text + more;
  return all.length > OUTPUT_KEPT ? all.slice(all.length - OUTPUT_KEPT) : all;
}
