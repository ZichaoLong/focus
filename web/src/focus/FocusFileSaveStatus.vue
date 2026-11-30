<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { formatFileSize } from './fileTransfer';
import type { FileSaveTask } from './fileSaveTasks';

const props = defineProps<{ task: FileSaveTask }>();
const { t } = useI18n();
const progress = computed(() => {
  const { received, total } = props.task;
  const size = formatFileSize(received);
  if (total === null || total === 0) return t('focus.fileSaving', { size });
  return t('focus.fileSavingTotal', { size, total: formatFileSize(total), percent: Math.min(100, Math.floor(received * 100 / total)) });
});
</script>

<template>
  <p v-if="task.phase === 'failed'" role="alert">{{ t(task.errorKey, { filename: task.errorFilename }) }}</p>
  <p v-else-if="task.phase === 'saving'">{{ progress }}</p>
  <p v-else role="status">{{ t({ finishing: 'focus.fileSaveFinishing', cancelling: 'focus.fileSaveCancelling', saved: 'focus.fileSaved' }[task.phase]) }}</p>
</template>
