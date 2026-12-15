export interface TranscriptScrollAnchor {
  id: string;
  chunk?: string;
  group?: boolean;
  offset: number;
  scrollTop: number;
  /** Document-wide top-level index, with a chunk offset for older readers. */
  node?: number;
  nodeOffset?: number;
}

function replyNodes(group: HTMLElement): string {
  // An ordinary section group is the renderer itself. A chunk wraps one.
  const root = group.dataset.transcriptChunk === undefined ? ':scope' : ':scope > .markdown-renderer';
  return root + ' > .node-slot[data-node-index]';
}

/** Match only top-level slots. Nested renderers reuse local indices. */
export function firstReplyNode(chunk: HTMLElement, top: number) {
  if (chunk.dataset.nodeStart === undefined) return;
  for (const slot of chunk.querySelectorAll<HTMLElement>(replyNodes(chunk))) {
    const box = slot.getBoundingClientRect();
    if (box.bottom > top && box.height > 0) {
      return { node: Number(chunk.dataset.nodeStart) + Number(slot.dataset.nodeIndex), nodeOffset: box.top - top };
    }
  }
}

export function isTranscriptRowPinned(element: HTMLElement): boolean {
  const document = element.ownerDocument;
  const selection = document.getSelection();
  return element.contains(document.activeElement)
    || !!(selection && !selection.isCollapsed
      && (element.contains(selection.anchorNode) || element.contains(selection.focusNode)));
}

export function toolGroupFor(pane: HTMLElement, member: string): HTMLElement | undefined {
  return [...pane.querySelectorAll<HTMLElement>('[data-transcript-tool-group]')].find(group => {
    try {
      const members: unknown = JSON.parse(group.dataset.transcriptToolGroup ?? 'null');
      return Array.isArray(members) && members.includes(member);
    } catch { return false; }
  });
}

/** Visual overflow (for example a copy button) does not consume a scroll gesture. */
export function canScrollVertically(element: HTMLElement, direction: 'up' | 'down'): boolean {
  return ['auto', 'scroll', 'overlay'].includes(getComputedStyle(element).overflowY)
    && element.scrollHeight > element.clientHeight + 1
    && (direction === 'up' ? element.scrollTop > 1
      : element.scrollTop + element.clientHeight < element.scrollHeight - 1);
}

/** Anchor the first visible source row, including a partially visible tall row. */
export function captureTranscriptScrollAnchor(pane: HTMLElement): TranscriptScrollAnchor | null {
  const viewport = pane.getBoundingClientRect();
  for (const row of pane.querySelectorAll<HTMLElement>('.turn-anchor[data-turn-id], [data-transcript-tool-group]')) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= box.top) continue;
    if (box.bottom > viewport.top && box.top < viewport.bottom) {
      if (row.dataset.transcriptToolGroup) {
        return { id: row.dataset.turnId!, group: true, offset: box.top - viewport.top, scrollTop: pane.scrollTop };
      }
      for (const chunk of row.querySelectorAll<HTMLElement>('[data-transcript-chunk]')) {
        const chunkBox = chunk.getBoundingClientRect();
        if (chunkBox.bottom > viewport.top && chunkBox.top < viewport.bottom) {
          return { id: row.dataset.turnId!, chunk: chunk.dataset.transcriptChunk!, ...firstReplyNode(chunk, viewport.top),
            offset: chunkBox.top - viewport.top, scrollTop: pane.scrollTop };
        }
      }
      return { id: row.dataset.turnId!, offset: box.top - viewport.top, scrollTop: pane.scrollTop };
    }
  }
  return null;
}

export function restoreTranscriptScrollAnchor(pane: HTMLElement, anchor: TranscriptScrollAnchor,
  options: { preserveScrollMotion?: boolean; landing?: boolean; end?: boolean } = {}): boolean {
  let row = [...pane.querySelectorAll<HTMLElement>('.turn-anchor[data-turn-id]')]
    .find(element => element.dataset.turnId === anchor.id);
  const box = row?.getBoundingClientRect();
  // Group headers may move when a previous page joins the run. Resolve by a
  // surviving source member, never by the group's current first row.
  if (anchor.group || !box || box.bottom <= box.top) {
    const group = toolGroupFor(pane, anchor.id);
    if (group) { row = group; anchor.group = true; delete anchor.chunk; }
    else if (box && box.bottom > box.top) delete anchor.group;
    else return false;
  }
  if (!row) return false;
  const node = anchor.node;
  const grouped = anchor.chunk !== undefined || node !== undefined;
  const chunks = grouped ? [...row.querySelectorAll<HTMLElement>(node === undefined ? '[data-transcript-chunk]' : '[data-node-start]')] : [];
  const chunk = node === undefined ? chunks.find(el => el.dataset.transcriptChunk === anchor.chunk)
    : chunks.findLast(el => Number(el.dataset.nodeStart) <= node);
  if (grouped && !chunk && !options.landing) return false;
  const target = chunk ?? row;
  const slot = chunk && node !== undefined
    ? chunk.querySelector<HTMLElement>(`${replyNodes(chunk)}[data-node-index="${node - Number(chunk.dataset.nodeStart)}"]`)
    : null;
  const top = pane.scrollTop;
  const viewport = pane.getBoundingClientRect();
  const bounds = target.getBoundingClientRect();
  const offset = bounds.top - viewport.top;
  const nodeOffset = slot ? slot.getBoundingClientRect().top - viewport.top : undefined;
  // Cold rows and chunks initially have only an estimated height. Bring that
  // placeholder into view first, then land the requested node after mount.
  const pending = options.landing && (chunk ? !chunk.childElementCount : !row.childElementCount);
  let correction = offset - anchor.offset;
  if (pending) correction = offset;
  else if (options.end) correction = bounds.bottom - viewport.bottom + 8;
  else if (nodeOffset !== undefined && anchor.nodeOffset !== undefined) correction = nodeOffset - anchor.nodeOffset;
  // Compare content coordinates: viewport movement from touch/inertia is not
  // layout movement and must never be pulled back to an old screen offset.
  // The owning pane disables native anchoring while using this correction.
  const motion = options.preserveScrollMotion === false ? 0 : top - anchor.scrollTop;
  const delta = correction + motion;
  if (Math.abs(delta) > 0.5) pane.scrollTop += delta;
  anchor.offset = offset - (pane.scrollTop - top);
  if (nodeOffset !== undefined) anchor.nodeOffset = nodeOffset - (pane.scrollTop - top);
  anchor.scrollTop = pane.scrollTop;
  return !pending;
}
