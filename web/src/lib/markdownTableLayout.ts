import { layout, measureNaturalWidth, prepareWithSegments } from '@chenglou/pretext';

export interface TableCellMeasure {
  natural: number;
  lines(width: number): number;
}

/** Reuse measured text within a table, including across container resizes. */
export function tableTextMeasure(font: string, em: number, letterSpacing: number) {
  const cache = new Map<string, TableCellMeasure>();
  const advance = measureNaturalWidth(prepareWithSegments('汉', font, { letterSpacing })) || em;
  function measure(text: string): TableCellMeasure {
    const cached = cache.get(text);
    if (cached) return cached;
    let cell: TableCellMeasure;
    if (/^\p{Unified_Ideograph}*$/u.test(text)) {
      const length = Array.from(text).length;
      cell = {
        natural: length * advance,
        lines: width => Math.max(1, Math.ceil(length / Math.max(1, Math.floor((width + 0.001) / advance)))),
      };
    } else {
      const prepared = prepareWithSegments(text, font, { whiteSpace: 'pre-wrap', letterSpacing });
      cell = { natural: measureNaturalWidth(prepared), lines: width => Math.max(1, layout(prepared, width, 1).lineCount) };
    }
    cache.set(text, cell);
    return cell;
  }
  return { measure, advance };
}

// Count work in cell scores rather than allocations alone. Wide desktops can
// have millions of allocations even for a table with just a handful of rows.
const SCORE_BUDGET = 1_000_000;

function affordableCompositions(slots: number, columns: number, limit: number): boolean {
  // Positive allocations of integer slots have C(slots - 1, columns - 1) possibilities.
  let count = 1;
  const k = Math.min(columns - 1, slots - columns);
  for (let i = 1; i <= k; i++) {
    count *= (slots - i) / i;
    if (count > limit) return false;
  }
  return true;
}

// Approximate the convex sum of the tallest fractional cell in each row.
// Project each subgradient step onto widths >= 1 with the same total width.
function relaxedWidths(rows: TableCellMeasure[][], slots: number, step: number, seed: number[]): number[] {
  let widths = seed;
  let best = seed, bestCost = Infinity;
  for (let pass = 0; pass < 16; pass++) {
    const gain = widths.map(() => 0);
    let cost = 0;
    for (const row of rows) {
      let tallest = 1, column = -1;
      for (let c = 0; c < widths.length; c++) {
        const height = row[c]!.natural / (widths[c]! * step);
        if (height > tallest) { tallest = height; column = c; }
      }
      cost += tallest;
      if (column >= 0) gain[column]! += tallest / widths[column]!;
    }
    if (cost < bestCost) { best = widths; bestCost = cost; }
    const norm = Math.hypot(...gain);
    if (!norm) break;
    const distance = (slots - widths.length) / (4 * Math.sqrt(pass + 1));
    const moved = widths.map((w, c) => w + distance * gain[c]! / norm);
    const sorted = [...moved].sort((a, b) => b - a);
    let sum = 0, offset = 0;
    for (let i = 0; i < sorted.length; i++) {
      sum += sorted[i]!;
      offset = (sum + sorted.length - i - 1 - slots) / (i + 1);
      if (i + 1 === sorted.length || sorted[i + 1]! - offset <= 1) break;
    }
    widths = moved.map(w => Math.max(1, w - offset));
  }
  return best;
}

function roundWidths(widths: number[], slots: number): number[] {
  const result = widths.map(Math.floor);
  const remaining = slots - result.reduce((a, b) => a + b, 0);
  const order = widths.map((w, i) => ({ i, fraction: w - result[i]! })).sort((a, b) => b.fraction - a.fraction);
  for (const { i } of order.slice(0, remaining)) result[i]!++;
  return result;
}

/** Allocate content widths in memory. The caller budgets cell padding and
 * borders separately. An empty result leaves the native auto layout in charge. */
export function fitTableColumns(rows: TableCellMeasure[][], available: number, quantum: number): number[] | undefined {
  const columns = rows[0]?.length ?? 0;
  if (columns < 2 || !(quantum > 0) || !Number.isFinite(available)) return;
  const slots = Math.floor(available / quantum);
  if (slots < columns) return;
  const natural = Array<number>(columns).fill(0);
  for (const row of rows) {
    if (row.length !== columns) return;
    for (let c = 0; c < columns; c++) natural[c] = Math.max(natural[c]!, row[c]!.natural);
  }
  const sum = natural.reduce((a, b) => a + b, 0);
  if (sum <= available) return;
  const step = available / slots;
  const seed = natural.map(w => 1 + (slots - columns) * w / sum);
  const limit = Math.max(1, Math.floor(SCORE_BUDGET / (rows.length * columns)));
  const cache = natural.map(() => new Map<number, number[]>());
  function counts(column: number, units: number): number[] {
    let values = cache[column]!.get(units);
    if (!values) {
      values = rows.map(row => row[column]!.lines(units * step));
      cache[column]!.set(units, values);
    }
    return values;
  }
  function totalHeight(widths: number[], cutoff = Infinity): number {
    const heights = widths.map((w, c) => counts(c, w));
    let cost = 0;
    for (let r = 0; r < rows.length; r++) {
      let tallest = 1;
      for (const column of heights) tallest = Math.max(tallest, column[r]!);
      cost += tallest;
      if (cost >= cutoff) break;
    }
    return cost;
  }
  // Native auto layout distributes space between the min-content and
  // max-content widths. Keep it when the static model predicts no saving.
  const minima = natural.map(w => Math.min(w, quantum));
  const minimum = minima.reduce((a, b) => a + b, 0);
  const fraction = (available - minimum) / (sum - minimum);
  const nativeHeight = totalHeight(minima.map((w, c) => (w + fraction * (natural[c]! - w)) / step));
  let best = roundWidths(seed, slots), bestCost = totalHeight(best), tried = 1;
  function consider(widths: number[]) {
    tried++;
    const height = totalHeight(widths, bestCost);
    if (height < bestCost) {
      bestCost = height;
      best = [...widths];
    }
  }
  if (affordableCompositions(slots, columns, limit)) {
    const widths = [...best];
    function enumerate(c: number, left: number) {
      if (c === columns - 1) { widths[c] = left; consider(widths); return; }
      for (let w = 1; w <= left - (columns - c - 1); w++) {
        widths[c] = w;
        enumerate(c + 1, left - w);
      }
    }
    enumerate(0, slots);
  } else {
    consider(roundWidths(relaxedWidths(rows, slots, step, seed), slots));
    // Try transfers across several wrap thresholds before fine-tuning. Each
    // pass compares against the same starting allocation and preserves its sum.
    for (let move = 2 ** Math.floor(Math.log2(slots / columns)); move >= 1 && tried < limit; move /= 2) {
      const start = best;
      for (let from = 0; from < columns && tried < limit; from++) {
        if (start[from]! <= move) continue;
        for (let to = 0; to < columns && tried < limit; to++) {
          if (to === from) continue;
          const next = [...start];
          next[from]! -= move;
          next[to]! += move;
          consider(next);
        }
      }
    }
  }
  if (bestCost < nativeHeight) return best.map(units => units * step);
}
