<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { TableNode } from 'markstream-vue';
import { clearCache } from '@chenglou/pretext';
import { fitTableColumns, tableTextMeasure, type TableCellMeasure } from '../../lib/markdownTableLayout';
import { observeTranscriptVisibility } from './transcriptVisibility';

type Table = InstanceType<typeof TableNode>['$props']['node'];
type InlineChildren = NonNullable<Table['header']['cells'][number]['children'][number]['children']>;
const props = defineProps<{ node: Table; indexKey: string | number }>();
const rendered = ref<InstanceType<typeof TableNode> | null>(null);

function inlineText(nodes: InlineChildren): string | undefined {
  let text = '';
  for (const node of nodes) {
    if (node.type === 'text' && typeof node.content === 'string') text += node.content;
    else if (node.type === 'inline_code' && typeof node.code === 'string') text += node.code;
    else if (node.type === 'hardbreak' || node.type === 'softbreak') text += '\n';
    else if (node.children && ['paragraph', 'inline', 'strong', 'emphasis', 'strikethrough', 'link'].includes(node.type)) {
      const nested = inlineText(node.children);
      if (nested === undefined) return;
      text += nested;
    } else return; // Math, images and embedded HTML retain their native intrinsic widths.
  }
  return text;
}

function fontOf(style: CSSStyleDeclaration) {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

function horizontalInset(style: CSSStyleDeclaration): number {
  return parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
}

function prepare(node: Table, header: CSSStyleDeclaration, body: CSSStyleDeclaration) {
  const columns = node.header.cells.length;
  const rows: TableCellMeasure[][] = [];
  let onlyHan = true, characters = 0;
  // Keep the header and evenly spaced body rows (including both ends) for
  // exceptionally large tables. All source rows are still rendered.
  const samples = Math.min(node.rows.length, Math.max(1, Math.floor(768 / columns) - 1));
  const measure = (s: CSSStyleDeclaration) => tableTextMeasure(
    fontOf(s), parseFloat(s.fontSize), parseFloat(s.letterSpacing) || 0,
  );
  const headingText = measure(header), bodyText = measure(body);
  for (let i = 0; i <= samples; i++) {
    const sampleIndex = Math.floor((i - 1) * (node.rows.length - 1) / Math.max(1, samples - 1));
    const row = i === 0 ? node.header : node.rows[sampleIndex]!;
    if (row.cells.length !== columns) return;
    const cells: TableCellMeasure[] = [];
    for (const cell of row.cells) {
      characters += cell.raw.length;
      if (characters > 65_536) return;
      const text = inlineText(cell.children);
      if (text === undefined) return;
      onlyHan &&= /^\p{Unified_Ideograph}*$/u.test(text);
      cells.push((i === 0 ? headingText : bodyText).measure(text));
    }
    rows.push(cells);
  }
  return { rows, quantum: bodyText.advance / (onlyHan ? 1 : 2) };
}

let wrapper: HTMLElement | null = null, visible = false, frame: number | null = null;
let resize: ResizeObserver | undefined, stopVisibility: (() => void) | undefined;
let metricsKey = '', lastWidth = -1, model: ReturnType<typeof prepare> | null;

function update() {
  frame = null;
  if (!wrapper || !visible || document.fonts?.status === 'loading') return;
  const table = wrapper.querySelector('table');
  const heads = table?.tHead?.rows[0]?.cells;
  if (!table || !heads || heads.length < 2 || table.querySelector(':scope > colgroup')) return;
  const header = getComputedStyle(heads[0]!);
  const body = getComputedStyle(table.tBodies[0]?.rows[0]?.cells[0] ?? heads[0]!);
  const inset = horizontalInset(header), lastInset = horizontalInset(getComputedStyle(heads[heads.length - 1]!));
  const style = getComputedStyle(table);
  const width = wrapper.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
  const key = [fontOf(header), header.letterSpacing, fontOf(body), body.letterSpacing, inset, lastInset].join('|');
  if (width <= 0 || (lastWidth === width && metricsKey === key)) return;
  if (metricsKey !== key) {
    metricsKey = key;
    model = undefined;
  }
  lastWidth = width;
  const content = width - inset * (heads.length - 1) - lastInset;
  if (!props.node.loading && model === undefined && content >= heads.length * parseFloat(body.fontSize) / 2) {
    try {
      model = prepare(props.node, header, body) ?? null;
    } catch {
      // Text measurement can be unavailable in a restricted browser.
      model = null;
    }
  }
  const widths = model && fitTableColumns(model.rows, content, model.quantum);
  for (let c = 0; c < heads.length; c++) {
    const cell = heads[c]!;
    if (!widths) cell.style.removeProperty('--focus-table-column-width');
    else {
      const outer = widths[c]! + (c === heads.length - 1 ? lastInset : inset);
      cell.style.setProperty('--focus-table-column-width', `${100 * outer / width}%`);
    }
  }
}

function schedule() {
  if (visible && frame === null) frame = requestAnimationFrame(update);
}
function invalidate() {
  metricsKey = '';
  schedule();
}
function fontsLoaded() {
  if (model) clearCache();
  invalidate();
}
watch([() => props.node, () => props.node.raw, () => props.node.loading], invalidate, { flush: 'post' });
onMounted(() => {
  wrapper = rendered.value?.$el ?? null;
  if (!wrapper) return;
  stopVisibility = observeTranscriptVisibility(wrapper, shown => { visible = shown; schedule(); });
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(schedule);
    resize.observe(wrapper);
  }
  document.fonts?.addEventListener('loadingdone', fontsLoaded);
  document.fonts?.addEventListener('loadingerror', fontsLoaded);
});
onBeforeUnmount(() => {
  stopVisibility?.();
  resize?.disconnect();
  if (frame !== null) cancelAnimationFrame(frame);
  document.fonts?.removeEventListener('loadingdone', fontsLoaded);
  document.fonts?.removeEventListener('loadingerror', fontsLoaded);
});
</script>

<template>
  <TableNode ref="rendered" :node="node" :index-key="indexKey" />
</template>

<style scoped>
/* markstream inserts its own colgroup when the reader drags a column handle. */
:deep(.table-node:not(:has(> colgroup)) > thead > tr > th) {
  box-sizing: border-box;
  width: var(--focus-table-column-width, auto);
}
</style>
