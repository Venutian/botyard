/**
 * A table of numbers drawn as bars. A bot's report often holds a table such as "bot | runs | tokens";
 * the phone draws the first column of numbers as bars against the first column of words, so the sizes
 * show at a glance. No screen code in here, so it is tested alone (tools/table-chart-test.mjs).
 */

const MOST_ROWS = 24;
const plain = (text: string) => text.replace(/[*_`~]/g, '').trim();

/** A number as people write one in a table: 1,234 · 12.5% · $3.20 · €4 · 12 h · 3.1k. Null when it is not one. */
export function cellNumber(text: string): number | null {
  const s = plain(text).replace(/\s+/g, ' ');
  const m = /^[~≈]?\s*[$€£]?\s*(-?\d{1,3}(?:[, ]\d{3})+|-?\d+)(\.\d+)?\s*([kKmM])?\s*(%|[a-zA-Z]{1,6})?$/.exec(s);
  if (!m) return null;
  const n = Number(`${m[1].replace(/[, ]/g, '')}${m[2] ?? ''}`);
  const scale = m[3] ? (/k/i.test(m[3]) ? 1e3 : 1e6) : 1;
  return Number.isFinite(n) ? n * scale : null;
}

export type TableChart = { label: string; value: string; items: { label: string; value: number; shown: string }[] };

/** The bars a table can be drawn as, or null when it holds no column of numbers to compare. */
export function tableChart(rows: string[][]): TableChart | null {
  const [head, ...body] = rows;
  if (!head || body.length < 2 || body.length > MOST_ROWS) return null;
  const numeric = (c: number) => body.every((row) => cellNumber(row[c] ?? '') !== null);
  const labelAt = head.findIndex((_, c) => !numeric(c));
  if (labelAt < 0) return null;
  const valueAt = head.findIndex((_, c) => c !== labelAt && numeric(c));
  if (valueAt < 0) return null;
  const items = body.map((row) => ({ label: plain(row[labelAt] ?? ''), value: cellNumber(row[valueAt] ?? '') as number, shown: plain(row[valueAt] ?? '') }));
  // Bars grow from nothing: a negative, or all the same, says nothing as bars.
  if (items.some((i) => i.value < 0) || items.every((i) => i.value === items[0].value)) return null;
  return { label: plain(head[labelAt]), value: plain(head[valueAt]), items };
}
