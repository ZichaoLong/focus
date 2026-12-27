<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAppearance } from '../../composables/client/useAppearance';
import type { ChatTurn } from '../../types';
import Icon from '../ui/Icon.vue';
import { messageJumpsKey } from './messageJumps';
import { replyNavigationKey } from './replyNavigation';

const props = defineProps<{ turn: ChatTurn }>();
const { t } = useI18n();
const navigation = inject(replyNavigationKey)!;
const jumps = inject(messageJumpsKey, null);
const prompt = computed(() => props.turn.role === 'user');
const remote = computed(() => !!jumps?.access() && !!props.turn.rawTurnId && !!props.turn.itemId && !props.turn.injectedPrompt);
const { promptLinks, replyLinks } = useAppearance();
const mode = computed(() => prompt.value ? promptLinks.value : replyLinks.value);
const label = computed(() => t(prompt.value ? 'conversation.promptJump' : 'conversation.replyJump'));
const root = ref<HTMLElement>();
const tall = ref(false);
let resize: ResizeObserver | undefined;
let unregister: (() => void) | undefined;
onMounted(() => {
  const body = root.value?.closest('.u-turn')?.querySelector<HTMLElement>('.u-bub');
  if (body && prompt.value) {
    unregister = navigation.register(props.turn.id, body, []);
    const pane = body.closest<HTMLElement>('.panes');
    if (pane && typeof ResizeObserver !== 'undefined') {
      resize = new ResizeObserver(() => { tall.value = body.offsetHeight > pane.clientHeight * 0.75; });
      resize.observe(body);
      resize.observe(pane);
    }
  }
});
onBeforeUnmount(() => { resize?.disconnect(); unregister?.(); });
</script>

<template>
  <div ref="root" v-show="!prompt || remote || tall" class="message-links" :class="mode" role="group" :aria-label="label">
    <button class="jump-menu" type="button" :aria-label="label" :title="label"
      aria-haspopup="dialog" @click="navigation.open(turn.id)">
      <Icon name="sort" size="sm" />
    </button>
    <div class="jump-buttons">
      <template v-if="prompt">
        <button v-if="tall" type="button" :aria-label="t('conversation.replyStart')"
          :title="t('conversation.replyStart')" @click="navigation.go(turn.id, 'start')"><Icon name="arrow-up" size="sm" /></button>
        <button type="button" v-for="action in (remote ? ['previous_prompt', 'final_answer', 'next_prompt'] as const : [])"
          :key="action" :aria-label="t('conversation.' + action)" :title="t('conversation.' + action)"
          @click="jumps?.jump(turn, action)">
          <Icon :name="action === 'previous_prompt' ? 'chevron-up' : action === 'next_prompt' ? 'chevron-down' : 'message'" />
        </button>
      </template>
      <template v-else>
        <button type="button" class="reply-action" :aria-label="t('conversation.replyStart')"
          :title="t('conversation.replyStart')" @click="navigation.go(turn.id, 'start')">
          <Icon name="arrow-up" size="sm" /><span>{{ t('conversation.replyStart') }}</span>
        </button>
        <button v-if="remote" type="button" :aria-label="t('conversation.related_prompt')"
          :title="t('conversation.related_prompt')" @click="jumps?.jump(turn, 'related_prompt')">
          <Icon name="undo" size="sm" /><span>{{ t('conversation.related_prompt') }}</span>
        </button>
        <button v-if="navigation.hasOutline(turn.id) || remote" type="button" aria-haspopup="dialog"
          :aria-label="navigation.hasOutline(turn.id) ? t('conversation.replyOutline') : label"
          :title="navigation.hasOutline(turn.id) ? t('conversation.replyOutline') : label" @click="navigation.open(turn.id)">
          <Icon name="list" size="sm" />
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.message-links, .jump-buttons { display: inline-flex; align-items: center; flex: none; max-width: 100%; }
.jump-buttons { flex-wrap: wrap; }
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  border: 0;
  border-radius: var(--radius-sm);
  padding: 2px 4px;
  min-width: 32px;
  min-height: 22px;
  color: var(--color-text-muted);
  font: var(--text-sm) / var(--leading-normal) var(--font-ui);
  background: none;
  cursor: pointer;
}
button:hover { color: var(--color-accent); background: var(--hover); }
button:focus-visible { box-shadow: var(--p-focus-ring); }
.jump-menu, .menu .jump-buttons, button span { display: none; }
.menu .jump-menu { display: inline-flex; }
@container (min-width: 540px) {
  .auto button span { display: inline; }
}
@container (max-width: 339px) {
  .auto .jump-buttons { display: none; }
  .auto .jump-menu { display: inline-flex; }
}
@media (hover: none) {
  button { min-width: 38px; min-height: 36px; }
  /* Use the existing footer gap as part of the touch target. */
  .a-msg-ft .message-links { margin-block: -6px; }
}
</style>
