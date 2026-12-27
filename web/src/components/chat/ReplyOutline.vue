<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Dialog from '../ui/Dialog.vue';
import Icon from '../ui/Icon.vue';
import { messageJumpsKey } from './messageJumps';
import type { JumpAction } from '../../focus/messageAccess';
import { replyNavigationKey, type ReplyTarget } from './replyNavigation';

defineProps<{ bottom: number }>();
const { t } = useI18n();
const { dialog, floating, inset, open, go, hasOutline } = inject(replyNavigationKey)!;
const jumps = inject(messageJumpsKey, null);
const activeRow = computed(() => jumps?.row(dialog.value?.id ?? floating.value ?? ''));
const prompt = computed(() => activeRow.value?.role === 'user');
const title = computed(() => t(prompt.value ? 'conversation.promptJump'
  : hasOutline(activeRow.value?.id ?? '') ? 'conversation.replyOutline' : 'conversation.replyJump'));
const actions = computed<JumpAction[]>(() => !activeRow.value?.itemId || !jumps?.access() ? []
  : prompt.value ? ['previous_prompt', 'final_answer', 'next_prompt'] : ['related_prompt', 'first_prompt']);
function jump(action: JumpAction) {
  const row = activeRow.value;
  dialog.value = undefined;
  if (row) void jumps?.jump(row, action);
}
const expanded = ref(new Set<number>());

watch(dialog, value => {
  const active = value?.entries.find(entry => entry.node === value.current);
  expanded.value = new Set<number>();
  for (let entry = active; entry; entry = entry.parent) expanded.value.add(entry.node);
});
const visible = computed(() => dialog.value?.entries.filter(entry => {
  for (let parent = entry.parent; parent; parent = parent.parent) {
    if (!expanded.value.has(parent.node)) return false;
  }
  return true;
}));
function toggle(node: number) {
  if (expanded.value.has(node)) expanded.value.delete(node);
  else expanded.value.add(node);
}
function select(target: ReplyTarget) {
  const reply = dialog.value;
  dialog.value = undefined;
  if (reply) go(reply.id, target);
}
</script>

<template>
  <button v-if="floating" type="button" class="reply-outline-trigger"
    :style="{ bottom: `${bottom + inset}px` }" aria-haspopup="dialog" :aria-expanded="!!dialog"
    :title="title" :aria-label="title" @click="open(floating)">
    <Icon name="list" />
  </button>
  <Dialog :open="!!dialog" :title="title" :padded="false"
    :initial-focus="dialog?.current === undefined ? '.reply-outline-start' : '[aria-current=location]'"
    @update:open="dialog = undefined">
    <nav v-if="dialog" class="reply-outline" :aria-label="title">
      <button class="reply-outline-start" type="button" @click="select('start')">
        <Icon name="arrow-up" size="sm" />{{ t('conversation.replyStart') }}
      </button>
      <button v-for="action in actions" :key="action" type="button" @click="jump(action)">
        <Icon :name="action === 'previous_prompt' ? 'chevron-up' : action === 'next_prompt' ? 'chevron-down'
          : action === 'final_answer' ? 'message' : action === 'first_prompt' ? 'user' : 'undo'" size="sm" />
        {{ t('conversation.' + action) }}
      </button>
      <div v-if="visible?.length" class="reply-sections">
        <div v-for="entry in visible" :key="entry.node" class="reply-section"
          :style="{ paddingInlineStart: `${entry.depth * 12}px` }">
          <button v-if="entry.hasChildren" type="button" class="branch"
            :aria-label="t(expanded.has(entry.node) ? 'conversation.foldSection' : 'conversation.expandSection', { title: entry.title })"
            :aria-expanded="expanded.has(entry.node)" @click="toggle(entry.node)">
            <Icon :name="expanded.has(entry.node) ? 'chevron-down' : 'chevron-right'" />
          </button>
          <button type="button" class="section-title"
            :aria-current="dialog.current === entry.node ? 'location' : undefined" @click="select(entry.node)">
            <span>{{ entry.title }}</span>
            <small v-if="dialog.current === entry.node">{{ t('conversation.currentSection') }}</small>
          </button>
        </div>
      </div>
      <button type="button" @click="select('end')">
        <Icon name="arrow-down" size="sm" />{{ t(prompt ? 'conversation.promptEnd' : 'conversation.replyEnd') }}
      </button>
    </nav>
  </Dialog>
</template>

<style scoped>
.reply-outline-trigger {
  position: absolute;
  right: max(var(--space-3), var(--safe-right));
  z-index: var(--z-base);
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  color: var(--color-text-muted);
  background: var(--panel);
  border: 1px solid var(--color-line);
  border-radius: 999px;
  box-shadow: var(--shadow-sm);
  cursor: pointer;
}
.reply-outline-trigger:hover { color: var(--color-accent); }
.reply-outline { max-height: 76dvh; overflow-y: auto; padding: 0 var(--space-2) var(--space-2); }
.reply-outline button {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 38px;
  padding: var(--space-2) var(--space-3);
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  font: var(--text-sm) / var(--leading-normal) var(--font-ui);
  text-align: start;
  cursor: pointer;
}
.reply-outline button:hover { background: var(--hover); }
.reply-outline button:focus-visible, .reply-outline-trigger:focus-visible { box-shadow: var(--p-focus-ring); }
.reply-sections {
  max-height: min(52dvh, 480px);
  overflow: auto;
  overscroll-behavior: contain;
  border-block: 1px solid var(--color-line);
  padding-block: var(--space-1);
}
.reply-section { display: flex; align-items: center; }
.reply-section .branch { width: 36px; flex: none; justify-content: center; padding: 0; color: var(--color-text-muted); }
.reply-section .section-title { min-width: 0; padding-inline: var(--space-2); overflow-wrap: anywhere; }
.section-title:first-child { margin-inline-start: 36px; }
.reply-section [aria-current] { background: var(--color-accent-soft); color: var(--color-accent); font-weight: 500; }
.section-title small { flex: none; margin-inline-start: auto; font-size: var(--text-xs); }
@media (hover: none) { .reply-outline button { min-height: 44px; } }
</style>
