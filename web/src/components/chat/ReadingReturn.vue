<script setup lang="ts">
import { inject } from 'vue';
import { useI18n } from 'vue-i18n';
import Icon from '../ui/Icon.vue';
import { messageJumpsKey } from './messageJumps';

const { t } = useI18n();
const { pending, scanned, issue, previous, back, clear, cancel } = inject(messageJumpsKey)!;
</script>

<template>
  <div v-if="pending || issue || previous" class="reading-return">
    <template v-if="pending">
      <span role="status">{{ t('conversation.jumpScanning', { count: scanned }) }}</span>
      <button type="button" @click="cancel">{{ t('conversation.jumpCancel') }}</button>
    </template>
    <template v-else>
      <span v-if="issue" role="status">{{ t('conversation.' + issue) }}</span>
      <button v-else type="button" @click="back"><Icon name="undo" size="sm" />{{ t('conversation.jumpBack') }}</button>
      <button type="button" :aria-label="t('thinking.close')" @click="issue ? issue = '' : clear()"><Icon name="close" /></button>
    </template>
  </div>
</template>

<style scoped>
.reading-return {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  background: var(--panel);
  border-top: 1px solid var(--color-line);
  color: var(--muted);
  font-size: var(--text-sm);
}
button { display: inline-flex; gap: var(--space-1); align-items: center; padding: 6px; min-height: 34px;
  color: var(--color-accent); font: inherit; background: none; border: 0; cursor: pointer; }
button:hover { background: var(--hover); }
</style>
