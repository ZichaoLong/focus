import { describe, expect, it } from 'vitest';
import { fitTableColumns, type TableCellMeasure } from '../src/lib/markdownTableLayout';

function textRows(lengths: number[][]): TableCellMeasure[][] {
  return lengths.map(row => row.map(n => ({
    natural: n,
    lines: (width: number) => Math.max(1, Math.ceil(n / Math.max(1, Math.floor(width)))),
  })));
}

function totalLines(rows: TableCellMeasure[][], widths: number[]): number {
  return rows.reduce((sum, row) => sum + Math.max(...row.map((cell, c) => cell.lines(widths[c]!))), 0);
}

describe('static fit-to-width table layout', () => {
  it.each([0, 1, 2])('finds the minimum row-height sum with the labels in column %s', position => {
    const lengths = [[2, 2, 2], [8, 128, 119], ...Array.from({ length: 11 }, () => [8, 18, 17])];
    const rows = textRows(lengths.map(row => [...row.slice(position), ...row.slice(0, position)]));
    const widths = fitTableColumns(rows, 18, 1)!;
    let minimum = Infinity;
    for (let a = 1; a < 17; a++) {
      for (let b = 1; b < 18 - a; b++) minimum = Math.min(minimum, totalLines(rows, [a, b, 18 - a - b]));
    }
    expect(widths.reduce((a, b) => a + b)).toBe(18);
    expect(totalLines(rows, widths)).toBe(minimum);
    expect(widths[(3 - position) % 3]).toBeGreaterThan(1);
  });

  it('improves a wide allocation with too many combinations to enumerate', () => {
    const rows = textRows(Array.from({ length: 80 }, (_, i) =>
      [18, 26, 34, 24, 22, i % 20 === 0 ? 420 : 8]));
    const widths = fitTableColumns(rows, 64.5, 1)!;
    expect(widths.every(w => w >= 1)).toBe(true);
    expect(widths.reduce((a, b) => a + b)).toBeCloseTo(64.5);
    expect(totalLines(rows, widths)).toBeLessThan(totalLines(rows, [3, 4, 5, 4, 4, 44.5]));
  });

  it('leaves room for native sizing when the text already fits or the minimum widths exceed the pane', () => {
    const rows = textRows([[2, 2, 2], [3, 8, 4]]);
    expect(fitTableColumns(rows, 30, 1)).toBeUndefined();
    expect(fitTableColumns(rows, 2.5, 1)).toBeUndefined();
  });
});
