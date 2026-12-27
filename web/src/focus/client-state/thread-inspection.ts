import { computed, ref, watch, type Ref } from 'vue';
import type { SearchForm } from '../conversationSearch';
import type { FocusWebApiPort } from '../api';
import type { FocusThreadInspectionUnavailableReason } from '../threadInspectionTypes';
import { FocusApiError, isStaleWebReadError } from '../types';
import type {
  FocusConversationSearchOccurrence, SearchFilters,
  FocusThreadConversationSearchPage,
  FocusThreadSnapshot,
  FocusThreadToolDetailPayload,
  FocusToolInspectionLocator,
} from '../types';

interface InspectionIdentity {
  threadId: string;
  runtimeEpoch: string;
}

export interface ThreadInspectionOptions {
  api: Pick<FocusWebApiPort, 'readToolDetail' | 'searchConversation'>;
  metaCapabilities: Readonly<Ref<{
    tool_detail: boolean;
    history_search: boolean;
  } | null>>;
  accessAvailable: Readonly<Ref<boolean>>;
  snapshot: Readonly<Ref<FocusThreadSnapshot | null>>;
  activeThreadId: Readonly<Ref<string>>;
  resolveTurnCursorTarget(turnCursor: string, rawTurnId: string, itemId?: string): Promise<string | null>;
  cancelTurnCursorTarget(): void;
  reportError(error: unknown): void;
  /** Must read the navigation owner's reactive disposal source. */
  isDisposed(): boolean;
}

export interface ConversationSearchInput {
  filters?: SearchFilters;
  form?: SearchForm;
  query: string;
  cursor?: string | null;
}

type InspectionCapability = 'history_search' | 'tool_detail';

function abortError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'name' in error
    && error.name === 'AbortError';
}

function requestUnavailableReason(
  error: unknown,
): FocusThreadInspectionUnavailableReason | null {
  if (!(error instanceof FocusApiError)) return null;
  if (error.code === 'thread_inspection_upstream_unsupported') return 'runtime_unsupported';
  if (error.code === 'thread_not_selected') return 'thread_not_materialized';
  if (error.code === 'thread_inspection_unavailable') return 'unknown_history';
  return null;
}

export function createThreadInspection(options: ThreadInspectionOptions) {
  const toolDetail = ref<FocusThreadToolDetailPayload | null>(null);
  // The payload deliberately contains only the wire detail. Keep its exact
  // request locator beside the one browser-local slot so a replaced selection
  // can never render a stale preview/full source while its next request runs.
  const toolDetailLocator = ref<FocusToolInspectionLocator | null>(null);
  const toolDetailLoading = ref(false);
  const toolDetailError = ref(false);
  const toolDetailScanStatus = ref<'idle' | 'loading' | 'scanning' | 'not_found' | 'found' | 'cancelled' | 'error'>('idle');
  const toolDetailScannedItems = ref(0);
  const searchPage = ref<FocusThreadConversationSearchPage | null>(null);
  const searchInput = ref<ConversationSearchInput>();
  const searchScanned = ref(0);
  const searchHistory = ref<(string | null)[]>([]);
  const searchPaused = ref(false);
  const searchLoading = ref(false);
  let continuation: string | null = null;
  let previousPending = false;
  const searchError = ref(false);
  const toolRequestUnavailableReason = ref<FocusThreadInspectionUnavailableReason | null>(null);
  const searchRequestUnavailableReason = ref<FocusThreadInspectionUnavailableReason | null>(null);

  const disposed = ref(false);
  let toolGeneration = 0;
  let searchGeneration = 0;
  let searchNavigationGeneration = 0;
  let toolController: AbortController | null = null;
  let searchController: AbortController | null = null;
  let searchNavigationPending = false;

  function unavailableReason(
    capability: InspectionCapability,
    requestReason: FocusThreadInspectionUnavailableReason | null,
  ): FocusThreadInspectionUnavailableReason | null {
    if (disposed.value || options.isDisposed() || !options.accessAvailable.value) {
      return 'document_unavailable';
    }
    const threadId = options.activeThreadId.value;
    if (!threadId) return 'no_active_thread';
    const snapshot = options.snapshot.value;
    if (!snapshot || snapshot.thread.id !== threadId) return 'thread_not_materialized';
    if (snapshot.thread.history_mode === 'legacy') return 'legacy_history';
    const capabilities = options.metaCapabilities.value;
    if (capabilities === null) return 'document_unavailable';
    if (capabilities[capability] !== true) return 'build_unsupported';
    if (snapshot.thread.history_mode !== 'paginated') return 'unknown_history';
    if (requestReason !== null) return requestReason;
    return null;
  }

  function activeIdentity(): InspectionIdentity | null {
    if (disposed.value || options.isDisposed() || !options.accessAvailable.value) return null;
    const snapshot = options.snapshot.value;
    const threadId = options.activeThreadId.value;
    if (
      !snapshot
      || !threadId
      || snapshot.thread.id !== threadId
      || snapshot.thread.history_mode !== 'paginated'
    ) return null;
    return { threadId, runtimeEpoch: snapshot.runtime_epoch };
  }

  const toolDetailUnavailableReason = computed(() => unavailableReason(
    'tool_detail',
    toolRequestUnavailableReason.value,
  ));
  const historySearchUnavailableReason = computed(() => unavailableReason(
    'history_search',
    searchRequestUnavailableReason.value,
  ));
  const toolDetailAvailable = computed(() => toolDetailUnavailableReason.value === null);
  const historySearchAvailable = computed(() => historySearchUnavailableReason.value === null);

  function identityIsCurrent(identity: InspectionIdentity): boolean {
    const current = activeIdentity();
    return !disposed.value
      && !options.isDisposed()
      && current?.threadId === identity.threadId
      && current.runtimeEpoch === identity.runtimeEpoch;
  }

  function clearToolDetail(): void {
    toolGeneration += 1;
    toolController?.abort();
    toolController = null;
    toolDetail.value = null;
    toolDetailLocator.value = null;
    toolDetailLoading.value = false;
    toolDetailError.value = false;
    toolDetailScanStatus.value = 'idle';
    toolDetailScannedItems.value = 0;
  }

  function cancelToolDetail(): void {
    if (!toolDetailLoading.value) return;
    toolGeneration += 1;
    toolController?.abort();
    toolController = null;
    toolDetailLoading.value = false;
    toolDetailError.value = false;
    toolDetailScanStatus.value = 'cancelled';
  }

  function cancelSearchNavigation(): void {
    searchNavigationGeneration += 1;
    if (!searchNavigationPending) return;
    searchNavigationPending = false;
    options.cancelTurnCursorTarget();
  }

  function pauseSearch(): void {
    if (!searchLoading.value) return;
    searchGeneration += 1;
    searchController?.abort();
    searchController = null;
    searchLoading.value = false;
    searchPaused.value = true;
  }

  function clearSearch(): void {
    searchInput.value = undefined;
    searchHistory.value = [];
    searchScanned.value = 0;
    searchPaused.value = false;
    continuation = null;
    searchGeneration += 1;
    searchController?.abort();
    searchController = null;
    cancelSearchNavigation();
    searchPage.value = null;
    searchLoading.value = false;
    searchError.value = false;
  }

  function beginToolDetailRead(): { generation: number; controller: AbortController } {
    toolGeneration += 1;
    toolController?.abort();
    const controller = new AbortController();
    toolController = controller;
    toolDetail.value = null;
    toolDetailLocator.value = null;
    toolDetailLoading.value = true;
    toolDetailError.value = false;
    toolDetailScanStatus.value = 'loading';
    toolDetailScannedItems.value = 0;
    return { generation: toolGeneration, controller };
  }

  async function readToolDetail(
    locator: FocusToolInspectionLocator,
  ): Promise<boolean> {
    const identity = activeIdentity();
    if (!identity || !toolDetailAvailable.value) return false;
    const { generation, controller } = beginToolDetailRead();
    let cursor: string | null = null;
    const seenCursors = new Set<string>();
    try {
      while (true) {
        const page = await options.api.readToolDetail(
          identity.threadId,
          locator,
          'full',
          controller.signal,
          cursor,
        );
        if (
          generation !== toolGeneration
          || controller.signal.aborted
          || !identityIsCurrent(identity)
          || page.thread_id !== identity.threadId
          || page.runtime_epoch !== identity.runtimeEpoch
        ) return false;
        toolDetailScannedItems.value += page.scanned_items;
        if (page.status === 'found' && page.detail !== null) {
          toolDetail.value = page.detail;
          toolDetailLocator.value = { ...locator };
          toolDetailScanStatus.value = 'found';
          toolRequestUnavailableReason.value = null;
          return true;
        }
        if (page.status === 'not_found') {
          toolDetailScanStatus.value = 'not_found';
          return false;
        }
        const nextCursor = page.next_cursor;
        if (nextCursor === null || seenCursors.has(nextCursor)) {
          throw new FocusApiError('Focus returned a non-progressing tool-detail cursor.', {
            status: 502,
            code: 'invalid_gateway_response',
          });
        }
        seenCursors.add(nextCursor);
        cursor = nextCursor;
        toolDetailScanStatus.value = 'scanning';
      }
    } catch (error) {
      if (generation === toolGeneration && !abortError(error)) {
        if (isStaleWebReadError(error)) return false;
        toolRequestUnavailableReason.value = requestUnavailableReason(error);
        toolDetailError.value = true;
        toolDetailScanStatus.value = 'error';
        options.reportError(error);
      }
      return false;
    } finally {
      if (generation === toolGeneration) {
        if (toolController === controller) toolController = null;
        toolDetailLoading.value = false;
      }
    }
  }

  async function searchConversation(input: ConversationSearchInput,
    mode: 'new' | 'previous' | 'next' | 'resume' = 'new'): Promise<boolean> {
    const identity = activeIdentity();
    const query = input.query.trim();
    const { filters } = input;
    if (!identity || !historySearchAvailable.value || Array.from(query).length > 256
      || (!query && filters?.after_ms === undefined && filters?.before_ms === undefined)) return false;
    const generation = ++searchGeneration;
    searchController?.abort();
    const controller = new AbortController();
    searchController = controller;
    cancelSearchNavigation();
    const prior = searchPage.value;
    if (mode === 'new') {
      searchInput.value = { ...input, query };
      searchPage.value = null;
      searchHistory.value = [];
      searchScanned.value = 0;
    }
    searchPaused.value = false;
    searchLoading.value = true;
    searchError.value = false;
    if (mode !== 'resume') previousPending = mode === 'previous';
    continuation = input.cursor ?? null;
    const seen = new Set<string>();
    try {
      for (let reads = 0; reads < 8; reads++) {
        const read = () => options.api.searchConversation(
          identity.threadId, query, continuation, controller.signal, ...(filters ? [filters] : []),
        );
        const page = await read().catch(error => {
          if (!filters || !isStaleWebReadError(error, 'stale_thread_read') || controller.signal.aborted
            || generation !== searchGeneration || !identityIsCurrent(identity)) throw error;
          return read();
        });
        if (generation !== searchGeneration || controller.signal.aborted || !identityIsCurrent(identity)
          || page.thread_id !== identity.threadId || page.runtime_epoch !== identity.runtimeEpoch) return false;
        searchScanned.value += page.scanned ?? page.occurrences.length;
        if (page.next_cursor && (seen.has(page.next_cursor) || page.next_cursor === continuation)) {
          throw new Error('Search cursor did not advance.');
        }
        if (page.occurrences.length || !page.next_cursor || !filters || reads === 7) {
          if (previousPending) searchHistory.value.pop();
          else if (mode !== 'new' && prior?.occurrences.length) {
            searchHistory.value = [...searchHistory.value, prior.cursor].slice(-200);
          }
          searchPage.value = page;
          searchRequestUnavailableReason.value = null;
          return true;
        }
        seen.add(page.next_cursor);
        continuation = page.next_cursor;
      }
      return false;
    } catch (error) {
      if (generation === searchGeneration && !abortError(error)) {
        if (isStaleWebReadError(error)) {
          if (filters && error.code === 'stale_thread_read') searchError.value = true;
          return false;
        }
        searchRequestUnavailableReason.value = requestUnavailableReason(error);
        searchError.value = true;
        options.reportError(error);
      }
      return false;
    } finally {
      if (generation === searchGeneration) {
        if (searchController === controller) searchController = null;
        searchLoading.value = false;
      }
    }
  }

  async function changeSearchPage(direction: 'previous' | 'next' | 'resume') {
    const input = searchInput.value;
    if (!input || searchLoading.value) return false;
    const cursor = direction === 'resume' ? continuation
      : direction === 'previous' ? searchHistory.value.at(-1) : searchPage.value?.next_cursor;
    if (cursor === undefined || (direction === 'next' && !cursor)) return false;
    return searchConversation({ ...input, cursor }, direction);
  }

  async function resolveSearchOccurrence(
    occurrence: FocusConversationSearchOccurrence,
  ): Promise<string | null> {
    const identity = activeIdentity();
    if (
      !identity
      || !historySearchAvailable.value
      || !searchPage.value?.occurrences.includes(occurrence)
    ) return null;
    cancelSearchNavigation();
    const generation = ++searchNavigationGeneration;
    searchNavigationPending = true;
    try {
      const anchorId = await options.resolveTurnCursorTarget(
        occurrence.turn_cursor ?? '',
        occurrence.turn_id,
        occurrence.item_id,
      );
      return generation === searchNavigationGeneration
        && identityIsCurrent(identity)
        ? anchorId
        : null;
    } finally {
      if (generation === searchNavigationGeneration) {
        searchNavigationPending = false;
      }
    }
  }

  const stopIdentityWatch = watch(
    () => {
      const snapshot = options.snapshot.value;
      return [
        options.activeThreadId.value,
        options.accessAvailable.value ? 'access' : '',
        snapshot?.thread.id ?? '',
        snapshot?.runtime_epoch ?? '',
        snapshot?.thread.history_mode ?? '',
        options.isDisposed() ? 'disposed' : '',
        options.metaCapabilities.value?.tool_detail === true ? 'tool' : '',
        options.metaCapabilities.value?.history_search === true ? 'search' : '',
      ].join('\u0000');
    },
    (current, previous) => {
      if (previous !== undefined && current !== previous) {
        toolRequestUnavailableReason.value = null;
        searchRequestUnavailableReason.value = null;
        clearToolDetail();
        clearSearch();
      }
    },
    { flush: 'sync' },
  );

  function clearAll(): void {
    clearToolDetail();
    clearSearch();
  }

  function dispose(): void {
    if (disposed.value) return;
    disposed.value = true;
    clearAll();
    stopIdentityWatch();
  }

  return {
    toolDetail,
    toolDetailLocator,
    toolDetailLoading,
    toolDetailError,
    toolDetailScanStatus,
    toolDetailScannedItems,
    searchPage, searchInput, searchScanned, searchPaused, searchHistory, changeSearchPage, pauseSearch, cancelSearchNavigation,
    searchLoading,
    searchError,
    toolDetailAvailable,
    toolDetailUnavailableReason,
    historySearchAvailable,
    historySearchUnavailableReason,
    readToolDetail,
    searchConversation,
    resolveSearchOccurrence,
    clearToolDetail,
    cancelToolDetail,
    clearSearch,
    clearAll,
    dispose,
  };
}
