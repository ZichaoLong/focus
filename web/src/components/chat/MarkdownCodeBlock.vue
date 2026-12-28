<script setup lang="ts">
import { computed, inject, type ComputedRef } from 'vue';
import { MarkdownCodeBlockNode, PreCodeNode, type CodeBlockNodeProps } from 'markstream-vue';
import { useI18n } from 'vue-i18n';
import MarkdownCopyButton from './MarkdownCopyButton.vue';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  node: CodeBlockNodeProps['node'];
  isDark?: boolean;
  darkTheme?: string;
  lightTheme?: string;
  stream?: boolean;
}>();
const renderer = inject<ComputedRef<'pre' | 'shiki'>>('focusMarkdownCodeRenderer');
const expandTextBlocks = inject('focusExpandTextBlocks', false);
// Bypass the editor's height cap for chat diagrams, including partial fences.
const expandPlainText = computed(() => {
  if (!expandTextBlocks || props.node.diff) return false;
  const language = props.node.language?.trim().split(/\s+/, 1)[0]?.toLowerCase();
  return !language || ['text', 'txt', 'plaintext'].includes(language);
});
const { t } = useI18n();
</script>

<template>
  <div class="code-block-container md-code-block">
    <div class="code-block-header md-code-header">
      <span>{{ node.language || 'text' }}</span>
      <MarkdownCopyButton :source="node.code" :label="t('filePreview.copyCode')" />
    </div>
    <PreCodeNode
      v-if="expandPlainText || renderer === 'pre' || node.language === 'diff'"
      class="code-pre-fallback"
      :class="{ 'plain-text-block': expandPlainText }"
      :node="node"
      :show-line-numbers="expandPlainText && renderer !== 'pre'"
    />
    <MarkdownCodeBlockNode
      v-else
      :node="node"
      :is-dark="isDark"
      :dark-theme="darkTheme"
      :light-theme="lightTheme"
      :stream="stream"
      :loading="false"
      :show-header="false"
    />
  </div>
</template>

<style scoped>
.plain-text-block :deep(code) {
  white-space: pre;
}
/* A trailing newline gives the line-number rail one more row. Keep that
   empty line in the layout without inserting characters into the source. */
.plain-text-block :deep(code::after) {
  content: '';
  display: inline-block;
}
.md-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>
