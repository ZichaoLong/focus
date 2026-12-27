import type { FocusConversationSearchOccurrence as Hit } from '../../focus/types';
import type { MarkdownChunk } from '../../lib/markdownChunks';

const highlightName = 'focus-search-hit';

/** Require a unique literal or unique surrounding text. Never choose the first of ambiguous repeats. */
export function matchPosition(text: string, hit: Hit): number {
  const { snippet, snippet_match_range: { start, end } } = hit;
  const needle = snippet.slice(start, end);
  if (!needle) return -1;
  const first = text.indexOf(needle);
  if (first < 0 || text.lastIndexOf(needle) === first) return first;
  for (const radius of [64, 32, 16, 8]) {
    const before = Math.max(0, start - radius);
    const excerpt = snippet.slice(before, end + radius);
    const at = text.indexOf(excerpt);
    if (at >= 0 && text.lastIndexOf(excerpt) === at) return at + start - before;
  }
  return -1;
}

function sourceNode(chunks: MarkdownChunk[], hit: Hit) {
  const nodes = chunks.flatMap(chunk => chunk.nodes.map(node => node.raw));
  const position = matchPosition(nodes.join('\n'), hit);
  if (position < 0) return;
  let start = 0;
  for (const [index, raw] of nodes.entries()) {
    if (position < start + raw.length) return index;
    start += raw.length + 1;
  }
}

function textRange(body: HTMLElement, hit: Hit) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('button, [aria-hidden=true]')) continue;
    nodes.push(node as Text);
    text += node.textContent;
  }
  const start = matchPosition(text, hit);
  if (start < 0) return;
  const end = start + hit.snippet_match_range.end - hit.snippet_match_range.start;
  const range = document.createRange();
  let at = 0;
  for (const node of nodes) {
    if (start >= at && start < at + node.length) range.setStart(node, start - at);
    if (end <= at + node.length) {
      range.setEnd(node, end - at);
      if (range.getClientRects().length) return range;
      return;
    }
    at += node.length;
  }
}

/** Borrow the mounted Markdown parse and the pane's bounded bookmark correction pass. */
export function createSearchLanding() {
  let active: { id: string; hit: Hit; node?: number; resolved?: boolean; range?: Range } | undefined;
  function clear() {
    active = undefined;
    if (typeof CSS !== 'undefined') CSS.highlights?.delete(highlightName);
  }
  function select(id: string, hit: Hit) {
    clear();
    if (hit.snippet_match_range.end) active = { id, hit };
  }
  function node(id: string, chunks?: MarkdownChunk[] | null) {
    if (!active || active.id !== id || !chunks) return;
    if (!active.resolved) {
      active.node = sourceNode(chunks, active.hit);
      active.resolved = true;
    }
    return active.node;
  }
  function align(pane: HTMLElement, id: string, row: HTMLElement | null, inset: number) {
    if (!active || active.id !== id || !row) return;
    const body = row.querySelector<HTMLElement>('.u-text, [data-reply-body]');
    if (!body) return;
    const chunks = [...body.querySelectorAll<HTMLElement>('[data-transcript-chunk]')];
    const chunk = active.node === undefined ? undefined : chunks.findLast(el => Number(el.dataset.nodeStart) <= active!.node!);
    if (chunks.length && !chunk) return;
    const root = chunk ?? body;
    if (!active.range || !root.contains(active.range.startContainer) || active.range.collapsed) {
      active.range = textRange(root, active.hit);
      if (active.range && typeof Highlight !== 'undefined') CSS.highlights?.set(highlightName, new Highlight(active.range));
    }
    if (active.range) {
      const offset = Math.max(inset, pane.clientHeight * 0.32);
      pane.scrollTop += active.range.getBoundingClientRect().top - pane.getBoundingClientRect().top - offset;
    }
  }
  return { clear, select, node, align, has: (id: string) => active?.id === id };
}
