import type { ChatTurn } from '../types';
import type { FocusWebApiPort } from './api';
import { isStaleWebReadError, type FocusMessageNavigationQuery, type MessageAction } from './types';

export type MessageRef = { id: string; rawTurnId?: string; itemId?: string };
export type JumpAction = Exclude<MessageAction, 'nearby_prompts'>;
export interface MessageAccess {
  scan(origin: MessageRef, action: MessageAction, direction: 'asc' | 'desc', signal: AbortSignal,
    count: number, progress?: (scanned: number) => void): Promise<{ rows: ChatTurn[]; more: boolean }>;
  locate(target: MessageRef, signal: AbortSignal): Promise<string | null>;
}

/** Each operation borrows the current transcript and its identity, never a second body window. */
export function createMessageAccess(api: Pick<FocusWebApiPort, 'messageNavigation'>,
  identity: () => { thread: string; epoch: string } | null,
  locate: (turn: string, item: string, signal: AbortSignal) => Promise<string | null>): MessageAccess {
  return {
    locate: (row, signal) => row.rawTurnId && row.itemId && identity() && !signal.aborted
      ? locate(row.rawTurnId, row.itemId, signal) : Promise.resolve(null),
    async scan(origin, action, direction, signal, count, progress) {
      const current = identity();
      if (!current || !origin.rawTurnId || !origin.itemId || !api.messageNavigation) throw new Error('Missing source.');
      const { thread, epoch } = current;
      const request: FocusMessageNavigationQuery = {
        action, turn_id: origin.rawTurnId, item_id: origin.itemId,
        ...(action === 'nearby_prompts' && { direction }),
      };
      const rows: ChatTurn[] = [];
      const seen = new Set<string>();
      const check = () => {
        const scope = identity();
        if (signal.aborted || scope?.thread !== thread || scope.epoch !== epoch) throw new DOMException('Cancelled', 'AbortError');
      };
      let scanned = 0;
      for (;;) {
        check();
        const read = () => api.messageNavigation!(thread, { ...request }, signal);
        const page = await read().catch(error => {
          if (!isStaleWebReadError(error)) throw error;
          check();
          return read();
        });
        check();
        if (page.thread_id !== thread || page.runtime_epoch !== epoch) throw new Error('Message scope changed.');
        scanned += page.scanned;
        progress?.(scanned);
        rows.push(...page.turns);
        if (!page.next_cursor || rows.length >= count) {
          return { rows: rows.slice(0, count), more: rows.length > count || !!page.next_cursor };
        }
        if (seen.has(page.next_cursor)) throw new Error('Message cursor did not advance.');
        seen.add(page.next_cursor);
        if (seen.size > 256) seen.delete(seen.values().next().value!);
        request.cursor = page.next_cursor;
      }
    },
  };
}
