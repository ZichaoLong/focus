import { nextTick, onBeforeUnmount, provide, ref, shallowRef, watch, type InjectionKey } from 'vue';
import type { ChatTurn } from '../../types';
import type { JumpAction, MessageAccess, MessageRef } from '../../focus/messageAccess';
import { captureTranscriptScrollAnchor, type TranscriptScrollAnchor } from './transcriptScrollAnchor';

export interface ReadingPosition extends MessageRef { anchor: TranscriptScrollAnchor }
export const messageJumpsKey: InjectionKey<ReturnType<typeof useMessageJumps>> = Symbol('messageJumps');

export function useMessageJumps(props: {
  turns: ChatTurn[]; sessionId?: string; messageAccess?: MessageAccess;
}, options: {
  pane(): HTMLElement | null;
  claim(): void;
  top(): number;
  land(pane: HTMLElement, anchor: TranscriptScrollAnchor): void;
}) {
  const previous = shallowRef<ReadingPosition>();
  const pending = ref(false);
  const scanned = ref(0);
  const issue = ref('');
  let request: AbortController | undefined;
  function cancel() {
    request?.abort();
    request = undefined;
    pending.value = false;
  }
  function clear() { cancel(); previous.value = undefined; issue.value = ''; }
  watch(() => [props.sessionId, props.messageAccess], clear, { flush: 'sync' });
  onBeforeUnmount(clear);

  function position(): ReadingPosition | undefined {
    const pane = options.pane();
    const anchor = pane && captureTranscriptScrollAnchor(pane);
    const row = anchor && props.turns.find(turn => turn.id === anchor.id);
    if (row && anchor) return { id: row.id, rawTurnId: row.rawTurnId, itemId: row.itemId, anchor };
  }
  function remember(origin = position()) { if (origin) previous.value = origin; }
  function center() {
    const pane = options.pane();
    if (!pane) return;
    const rect = pane.getBoundingClientRect();
    const rows = [...pane.querySelectorAll<HTMLElement>('.turn-anchor[data-turn-id], [data-transcript-tool-group]')];
    const visible = rows.filter(row => {
      const box = row.getBoundingClientRect();
      return box.height > 0 && box.bottom > rect.top && box.top < rect.bottom;
    });
    const row = visible.find(el => el.getBoundingClientRect().bottom >= rect.top + rect.height * 0.5) ?? visible.at(-1);
    return props.turns.find(turn => turn.id === row?.dataset.turnId);
  }
  async function jump(origin: MessageRef, action?: JumpAction, restore?: TranscriptScrollAnchor) {
    const access = props.messageAccess;
    const pane = options.pane();
    if (!pane) return false;
    const before = position();
    options.claim();
    cancel();
    const controller = new AbortController();
    request = controller;
    const { signal } = controller;
    pending.value = true;
    scanned.value = 0;
    issue.value = '';
    try {
      const target = action
        ? (await access?.scan(origin, action, 'desc', signal, 1, n => { scanned.value = n; }))?.rows[0]
        : origin;
      if (signal.aborted) return false;
      if (!target) {
        issue.value = action === 'final_answer' ? 'missingAnswer' : 'missingPrompt';
        return false;
      }
      const present = props.turns.some(turn => turn.id === target.id && turn.itemId === target.itemId
        && turn.rawTurnId === target.rawTurnId);
      const id = present ? target.id : await access?.locate(target, signal);
      await nextTick();
      if (signal.aborted || options.pane() !== pane) return false;
      if (!id || id !== target.id) throw new Error('Missing target.');
      if (restore) previous.value = undefined;
      else remember(before);
      options.land(pane, restore ?? { id, offset: options.top(), scrollTop: pane.scrollTop });
      return true;
    } catch {
      if (!signal.aborted) issue.value = 'jumpFailed';
      return false;
    } finally {
      if (request === controller) { request = undefined; pending.value = false; }
    }
  }
  const api = { pending, scanned, issue, previous, position, remember, jump, cancel, clear, center,
    access: () => props.messageAccess,
    row: (id: string) => props.turns.find(turn => turn.id === id),
    back: () => previous.value && jump(previous.value, undefined, previous.value.anchor),
  };
  provide(messageJumpsKey, api);
  return api;
}
