<script setup lang="ts">
import { computed, ref, onMounted } from 'vue';
import type { ConversationSearchInput } from './client-state/thread-inspection';
import { periods, splitConversationSearchSnippet, searchFilters, emptySearchForm, type SearchView } from './conversationSearch';
import Select from '../components/ui/Select.vue';
import { useI18n } from 'vue-i18n';
import Button from '../components/ui/Button.vue';
import Input from '../components/ui/Input.vue';
import PanelHeader from '../components/ui/PanelHeader.vue';
import type {
  FocusConversationSearchOccurrence, FocusThreadConversationSearchPage,
  FocusThreadInspectionUnavailableReason,
} from './types';

const props = defineProps<{
  unavailableReason: FocusThreadInspectionUnavailableReason | null;
  view?: SearchView;
  loading: boolean;
  error: boolean;
  page: FocusThreadConversationSearchPage | null;
}>();

const emit = defineEmits<{
  close: [];
  search: [input: ConversationSearchInput];
  move: [direction: 'previous' | 'next' | 'resume'];
  pause: [];
  select: [occurrence: FocusConversationSearchOccurrence];
}>();

const { t, locale } = useI18n();
const form = ref({ ...(props.view?.form ?? emptySearchForm()) });
const filters = computed(() => searchFilters(form.value));
const list = ref<HTMLElement>();
onMounted(() => list.value?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' }));
const available = computed(() => props.unavailableReason === null);
const unavailableMessageKey = computed(() => {
  const reason = props.unavailableReason;
  if (reason === null) return '';
  const keys: Record<FocusThreadInspectionUnavailableReason, string> = {
    build_unsupported: 'focus.conversationSearchUnavailableBuild',
    document_unavailable: 'focus.conversationSearchUnavailableDocument',
    legacy_history: 'focus.conversationSearchUnavailableLegacy',
    no_active_thread: 'focus.conversationSearchUnavailableNoThread',
    runtime_unsupported: 'focus.conversationSearchUnavailableRuntime',
    thread_not_materialized: 'focus.conversationSearchUnavailableMaterializing',
    unknown_history: 'focus.conversationSearchUnavailableUnknown',
  };
  return keys[reason];
});
const normalizedQuery = computed(() => form.value.query.trim());
const queryLength = computed(() => Array.from(normalizedQuery.value).length);
const queryInvalid = computed(() => queryLength.value > 256);
const results = computed(() => (
  props.page?.occurrences.map((occurrence, index) => ({
    occurrence,
    parts: splitConversationSearchSnippet(occurrence),
    key: [
      index,
      occurrence.turn_cursor,
      occurrence.snippet_match_range.start,
      occurrence.snippet_match_range.end,
    ].join(':'),
  })) ?? []
));
const canSubmit = computed(() => (
  available.value
  && !props.loading
  && !!filters.value && (queryLength.value > 0 || form.value.period !== 'any')
  && !queryInvalid.value
));

function submit(): void {
  const current = searchFilters(form.value);
  if (canSubmit.value && current) emit('search', { query: normalizedQuery.value, filters: current, form: { ...form.value } });
}
</script>

<template>
  <div class="conversation-search-panel">
    <PanelHeader
      :title="t('focus.conversationSearchTitle')"
      :close-label="t('thinking.close')"
      @close="emit('close')"
    />
    <form class="conversation-search-form" @submit.prevent="submit">
      <Input
        v-model="form.query"
        :placeholder="t('focus.conversationSearchPlaceholder')"
        :disabled="!available"
        :error="queryInvalid"
        :aria-label="t('focus.conversationSearchTitle')"
      />
      <Button v-if="loading" type="button" variant="secondary" @click="emit('pause')">{{ t('focus.searchPause') }}</Button>
      <Button v-else type="submit" :disabled="!canSubmit">{{ t('focus.conversationSearchSubmit') }}</Button>
      <div v-if="available" class="filters">
        <Select v-model="form.scope" size="sm" :aria-label="t('focus.searchScope')">
          <option v-for="scope in ['all', 'prompts', 'replies', 'final']" :key="scope" :value="scope">
            {{ t('focus.scope_' + scope) }}
          </option>
        </Select>
        <Select v-model="form.period" size="sm" :aria-label="t('focus.searchPeriod')">
          <option v-for="period in periods" :key="period" :value="period">{{ t('focus.period_' + period) }}</option>
        </Select>
        <template v-if="form.period === 'custom'">
          <label v-for="side in (['start', 'end'] as const)" :key="side" class="date-row">
            {{ t('focus.search_' + side) }}
            <input v-model="form[side]" type="date" :aria-label="t('focus.search_' + side)" />
            <input v-model="form[side === 'start' ? 'from' : 'to']" type="time" :aria-label="t('focus.time_' + side)" />
          </label>
        </template>
        <label v-if="form.scope === 'all' || form.scope === 'replies'" class="filter-toggle">
          <input type="checkbox" v-model="form.process" /> {{ t('focus.searchProcess') }}
        </label>
        <label v-if="form.period !== 'any'" class="filter-toggle">
          <input type="checkbox" v-model="form.unknown" /> {{ t('focus.searchUnknown') }}
        </label>
      </div>
    </form>
    <p class="conversation-search-scope">
      {{ t('focus.conversationSearchScope') }}
    </p>
    <p v-if="unavailableReason" class="conversation-search-state" role="note">
      {{ t(unavailableMessageKey) }}
    </p>
    <p v-else-if="queryInvalid" class="conversation-search-error" role="alert">
      {{ t('focus.conversationSearchQueryTooLong') }}
    </p>
    <p v-else-if="!filters" class="conversation-search-error" role="alert">{{ t('focus.searchInvalidDate') }}</p>
    <p v-else-if="error" class="conversation-search-error" role="alert">
      {{ t('focus.conversationSearchFailed') }}
    </p>

    <p v-if="view && (loading || view.paused || view.scanned)" class="conversation-search-state" role="status">
      {{ t(view.paused ? 'focus.searchPaused' : 'focus.searchProgress', { count: view.scanned }) }}
    </p>
    <div ref="list" class="conversation-search-results" :aria-busy="loading">
      <button
        v-for="(result, i) in results"
        :disabled="loading"
        :aria-current="view?.selected === i ? 'location' : undefined"
        :key="result.key"
        type="button"
        class="conversation-search-result"
        @click="emit('select', result.occurrence)"
      >
        <small v-if="result.occurrence.kind">
          {{ t('focus.kind_' + result.occurrence.kind) }} · {{ result.occurrence.time_ms == null
            ? t('focus.timeUnknown') : new Date(result.occurrence.time_ms).toLocaleString(locale) }}
        </small>
        <span v-if="!result.occurrence.snippet">{{ t('conversation.attachmentPrompt') }}</span>
        <span>{{ result.parts.before }}</span><mark v-if="result.parts.match">{{ result.parts.match }}</mark><span>{{ result.parts.after }}</span>
      </button>
      <p
        v-if="page && page.occurrences.length === 0 && !loading && !view?.paused"
        class="conversation-search-state"
      >
        {{ t(page.next_cursor ? 'focus.searchMore' : view?.previous ? 'focus.searchEnd' : 'focus.conversationSearchEmpty') }}
      </p>
    </div>

    <div v-if="!loading && (page?.next_cursor || view?.previous || view?.paused)" class="conversation-search-footer">
      <Button v-if="view?.previous" size="sm" variant="ghost" @click="emit('move', 'previous')">{{ t('focus.searchPreviousPage') }}</Button>
      <Button v-if="view?.paused" variant="secondary" size="sm" @click="emit('move', 'resume')">{{ t('focus.searchContinue') }}</Button>
      <Button v-else-if="page?.next_cursor" variant="secondary" size="sm" @click="emit('move', 'next')">
        {{ t(page.occurrences.length ? 'focus.conversationSearchNext' : 'focus.searchContinue') }}
      </Button>
    </div>
  </div>
</template>

<style scoped>
.conversation-search-panel {
  height: 100%;
  overflow: auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
}
.conversation-search-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-3) 0;
}
.conversation-search-scope,
.conversation-search-state,
.conversation-search-error {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
}
.conversation-search-error { color: var(--color-danger); }
.conversation-search-results {
  flex: 1;
  min-height: 110px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3) var(--space-3);
}
.conversation-search-result {
  flex: none;
  width: 100%;
  padding: var(--space-3);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
  color: var(--color-text);
  font: var(--text-sm) / var(--leading-relaxed) var(--font-ui);
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.conversation-search-result:hover { border-color: var(--color-line-strong); }
.conversation-search-result:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.conversation-search-result mark {
  border-radius: var(--radius-xs);
  background: var(--color-accent-soft);
  color: var(--color-accent-hover);
}
.conversation-search-footer {
  flex: none;
  display: flex;
  justify-content: flex-end;
  padding: var(--space-2) var(--space-3) var(--space-3);
  border-top: 1px solid var(--color-line);
}
.filters { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(126px, 100%), 1fr));
  gap: var(--space-2); font-size: var(--text-sm); }
.filters select { min-width: 0; width: 100%; }
.date-row, .filter-toggle { grid-column: 1 / -1; display: flex; align-items: center; gap: var(--space-1); }
.date-row { flex-wrap: wrap; }
.date-row input { flex: 1; min-width: 0; padding: 4px; background: var(--panel); color: inherit;
  font: inherit; border: 1px solid var(--color-line); border-radius: var(--radius-sm); }
.date-row input[type=date] { flex-grow: 2; }
.conversation-search-result small { display: block; color: var(--color-text-muted); margin-bottom: var(--space-1); }
.conversation-search-result[aria-current] { border-color: var(--color-accent); }
.conversation-search-footer { gap: var(--space-2); flex-wrap: wrap; }
</style>
