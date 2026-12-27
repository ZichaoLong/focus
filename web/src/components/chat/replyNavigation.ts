import { onBeforeUnmount, provide, shallowReactive, shallowRef, watch, type InjectionKey, type Ref } from 'vue';
import type { MarkdownChunk, ReplyHeading } from '../../lib/markdownChunks';
import { firstReplyNode } from './transcriptScrollAnchor';

export interface OutlineEntry extends ReplyHeading {
  parent?: OutlineEntry;
  hasChildren: boolean;
  depth: number;
}

export function replyOutline(headings: ReplyHeading[]): OutlineEntry[] {
  const parents: OutlineEntry[] = [];
  return headings.map(heading => {
    while (parents.length && parents.at(-1)!.level >= heading.level) parents.pop();
    const parent = parents.at(-1);
    if (parent) parent.hasChildren = true;
    const entry = { ...heading, parent, hasChildren: false, depth: parents.length };
    parents.push(entry);
    return entry;
  });
}

interface Reply {
  id: string;
  root: HTMLElement;
  headings: ReplyHeading[];
  chunks?: MarkdownChunk[] | null;
}
export type ReplyTarget = 'start' | 'end' | number;
export const replyNavigationKey: InjectionKey<ReturnType<typeof provideReplyNavigation>> = Symbol('replyNavigation');

// On narrow panes keep the button clear of code copy controls and table scrollbars.
function bottomInset(root: HTMLElement, pane: DOMRect) {
  if (root.getBoundingClientRect().right < pane.right - 60) return 12;
  const obstacles = [];
  for (const control of root.querySelectorAll<HTMLElement>('.md-copy-control, .table-node-wrapper')) {
    const table = control.classList.contains('table-node-wrapper');
    if (table && control.scrollWidth <= control.clientWidth + 1) continue;
    const box = control.getBoundingClientRect();
    if (box.right < pane.right - 60 || box.bottom <= pane.top || box.top >= pane.bottom) continue;
    obstacles.push({ top: table ? box.bottom - 18 : box.top, bottom: box.bottom });
  }
  for (const inset of [12, 60, 108]) {
    const bottom = pane.bottom - inset;
    if (bottom < pane.top + 96) break;
    if (!obstacles.some(box => bottom >= box.top && bottom - 36 <= box.bottom)) return inset;
  }
  return 12;
}

/** One outline dialog per pane. Only mounted message bodies register. */
export function provideReplyNavigation(
  pane: Ref<HTMLElement | null>,
  following: Readonly<Ref<boolean>>,
  topInset: () => number,
  go: (id: string, target: ReplyTarget) => void,
) {
  const replies = shallowReactive(new Map<string, Reply>());
  const floating = shallowRef<string>();
  const inset = shallowRef(12);
  const dialog = shallowRef<{ id: string; entries: OutlineEntry[]; current?: number }>();
  let frame: number | undefined;

  function update() {
    frame = undefined;
    const bounds = pane.value?.getBoundingClientRect();
    let active: string | undefined;
    if (bounds) {
      const center = (bounds.top + bounds.bottom) * 0.5;
      for (const { id, root } of replies.values()) {
        const box = root.getBoundingClientRect();
        if (box.top > center || box.bottom <= center) continue;
        // Take account of wrapped footer actions on very narrow screens.
        const footer = root.closest('.a-msg, .u-turn')?.querySelector('.message-links');
        if (box.height < bounds.height - topInset() && !replies.get(id)?.headings.length) continue;
        if (footer && footer.getBoundingClientRect().bottom <= bounds.bottom) break;
        active = id;
        inset.value = bottomInset(root, bounds);
        break;
      }
    }
    floating.value = active;
  }

  function schedule() {
    if (!following.value && frame === undefined && (replies.size || floating.value)) frame = requestAnimationFrame(update);
  }

  function hideFloating() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    floating.value = undefined;
  }

  // The tail already has footer actions. Avoid measuring a moving layout and
  // flashing a second trigger before the last follow frame reaches the bottom.
  watch(following, atTail => atTail ? hideFloating() : schedule());

  function register(id: string, root: HTMLElement, headings: ReplyHeading[], chunks?: MarkdownChunk[] | null) {
    const reply = { id, root, headings, chunks };
    replies.set(id, reply);
    schedule();
    return () => {
      if (replies.get(id) !== reply) return;
      replies.delete(id);
      if (dialog.value?.id === id) dialog.value = undefined;
      schedule();
    };
  }

  function open(id: string) {
    const reply = replies.get(id);
    if (!reply || !pane.value) return;
    const bounds = pane.value.getBoundingClientRect();
    const line = bounds.top + topInset() + 2;
    let at = -1;
    for (const chunk of reply.root.querySelectorAll<HTMLElement>('[data-node-start]')) {
      if (chunk.getBoundingClientRect().bottom <= line) continue;
      at = firstReplyNode(chunk, line)?.node ?? Number(chunk.dataset.nodeStart);
      break;
    }
    const current = reply.headings.findLast(entry => entry.node <= at)?.node;
    dialog.value = { id, entries: replyOutline(reply.headings), current };
  }

  onBeforeUnmount(() => {
    hideFloating();
    replies.clear();
  });
  const api = { schedule, register, chunks: (id: string) => replies.get(id)?.chunks, hasOutline: (id: string) => !!replies.get(id)?.headings.length, floating, inset, dialog, open, go };
  provide(replyNavigationKey, api);
  return api;
}
