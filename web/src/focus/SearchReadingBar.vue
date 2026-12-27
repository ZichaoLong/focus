<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import Icon from '../components/ui/Icon.vue';
import type { FocusConversationSearchOccurrence } from './types';
import { splitConversationSearchSnippet } from './conversationSearch';
import { computed } from 'vue';

const props = defineProps<{
  occurrence: FocusConversationSearchOccurrence;
  previous: boolean; next: boolean; loading: boolean; canReturn: boolean;
}>();
const emit = defineEmits<{ step: [amount: -1 | 1]; results: []; exit: []; back: []; pause: [] }>();
const { t } = useI18n();
const text = computed(() => splitConversationSearchSnippet(props.occurrence));
</script>

<template>
  <div class="search-reading-bar">
    <button type="button" class="excerpt" :title="occurrence.snippet" :aria-label="occurrence.snippet || t('focus.searchResults')" @click="emit('results')">
      <Icon name="search" size="sm" />
      <span v-if="occurrence.snippet">{{ text.before.slice(-14) }}<mark v-if="text.match">{{ text.match }}</mark>{{ text.after }}</span>
      <span v-else>{{ t('conversation.attachmentPrompt') }}</span>
    </button>
    <button v-if="loading" type="button" @click="emit('pause')">{{ t('focus.searchPause') }}</button>
    <template v-else>
      <button type="button" :disabled="!previous" :aria-label="t('focus.previousHit')" :title="t('focus.previousHit')" @click="emit('step', -1)">
        <Icon name="chevron-up" />
      </button>
      <button type="button" :disabled="!next" :aria-label="t('focus.nextHit')" :title="t('focus.nextHit')" @click="emit('step', 1)">
        <Icon name="chevron-down" />
      </button>
    </template>
    <button type="button" :aria-label="t('focus.searchResults')" :title="t('focus.searchResults')" @click="emit('results')"><Icon name="list" /></button>
    <button v-if="canReturn" type="button" :aria-label="t('conversation.jumpBack')" :title="t('conversation.jumpBack')" @click="emit('back')">
      <Icon name="undo" />
    </button>
    <button type="button" :aria-label="t('focus.exitSearch')" :title="t('focus.exitSearch')" @click="emit('exit')"><Icon name="close" /></button>
  </div>
</template>

<style scoped>
.search-reading-bar {
  display: flex;
  align-items: center;
  flex: none;
  padding: 2px var(--space-2);
  background: var(--color-surface-raised);
  border-bottom: 1px solid var(--color-line);
  font-size: var(--text-sm);
}
button { display: flex; gap: var(--space-1); min-height: 36px; min-width: 36px; align-items: center; justify-content: center;
  background: none; color: var(--color-text); border: none; font: inherit; cursor: pointer; border-radius: var(--radius-md); }
button:hover { background: var(--hover); }
button:disabled { opacity: 0.45; }
.excerpt { flex: 1; min-width: 0; justify-content: flex-start; }
.excerpt span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
mark { color: var(--color-accent); background: var(--color-accent-soft); }
</style>
