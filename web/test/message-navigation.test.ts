import { expect, it, vi } from 'vitest';
import { createMessageAccess, type MessageAccess } from '../src/focus/messageAccess';
import { createNearbyPrompts } from '../src/focus/nearbyPrompts';
import { decodeMessageNavigation } from '../src/focus/httpResponseDecoder';
import type { ChatTurn } from '../src/types';
import type { FocusMessageNavigationPage } from '../src/focus/types';

function row(i: number): ChatTurn {
  return { id: `t:item:${i}:0`, rawTurnId: 't', itemId: String(i), role: 'user', no: 0, text: String(i) };
}
const page: FocusMessageNavigationPage = { thread_id: 'a', runtime_epoch: 'e', revision: 1,
  turn_id: 't', item_id: '1', action: 'next_prompt', scanned: 100, cursor: null, turns: [], next_cursor: 'c' };

it('validates message identity and rejects mismatched, repeated and injected navigation targets', () => {
  const request = { ...page, cursor: undefined };
  expect(decodeMessageNavigation(page, 'a', request)).toEqual(page);
  for (const turns of [[row(1), row(2)], [{ ...row(1), injectedPrompt: true }], [{ ...row(1), id: 'foreign' }]]) {
    expect(decodeMessageNavigation({ ...page, turns }, 'a', request)).toBeNull();
  }
  expect(decodeMessageNavigation({ ...page, cursor: 'c' }, 'a', { ...request, cursor: 'c' })).toBeNull();
});

it('continues across tool-only pages and drops responses after cancellation or epoch change', async () => {
  let epoch = 'e';
  const api = { messageNavigation: vi.fn().mockResolvedValueOnce(page)
    .mockResolvedValue({ ...page, turns: [row(3)], next_cursor: null }) };
  const access = createMessageAccess(api, () => ({ thread: 'a', epoch }), vi.fn());
  const controller = new AbortController();
  const read = () => access.scan(row(1), 'next_prompt', 'asc', controller.signal, 1);
  expect((await read()).rows).toEqual([row(3)]);
  expect(api.messageNavigation.mock.calls[1]?.[1].cursor).toBe('c');
  const stale = read();
  epoch = 'other';
  await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
  const cancelled = read();
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
});

it('keeps a bounded reversible directory around prompt 1500 of 3000', async () => {
  const directory = createNearbyPrompts();
  const access: MessageAccess = {
    locate: vi.fn(),
    async scan(origin, _, direction, _signal, count) {
      const start = Number(origin.itemId);
      return { rows: Array.from({ length: count }, (_x, i) => row(start + (direction === 'asc' ? i + 1 : -i))), more: true };
    },
  };
  await directory.load(access, row(1500));
  expect(directory.rows.value).toHaveLength(21);
  expect(directory.active.value).toBe(row(1500).id);
  for (let i = 0; i < 12; i++) await directory.load(access, directory.rows.value[0]!, 'older');
  expect(directory.rows.value).toHaveLength(200);
  expect(directory.rows.value[0]).toEqual(row(1250));
  await directory.load(access, directory.rows.value.at(-1)!, 'newer');
  expect(directory.rows.value[0]).toEqual(row(1270));
  expect(directory.items().at(-1)?.title).toBe('1469');
});
