<!-- apps/kimi-web/src/components/chat/ConversationToc.vue -->
<script setup lang="ts">
import { createNearbyPrompts } from '../../focus/nearbyPrompts';
import { messageJumpsKey } from './messageJumps';
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ChatTurn } from '../../types';
import Button from '../ui/Button.vue';
import Dialog from '../ui/Dialog.vue';
import Icon from '../ui/Icon.vue';
import Menu from '../ui/Menu.vue';
import MenuItem from '../ui/MenuItem.vue';

export interface ConversationTocItem {
  id: string;
  role: ChatTurn['role'];
  no: number;
  title: string;
  at?: number;
}

const props = defineProps<{
  items: ConversationTocItem[];
  /** Read the viewport when the history dialog needs its current prompt. */
  getActiveTurnId: () => string | null;
  sessionId?: string;
  historical?: boolean;
  narrowViewport?: boolean;
  /** Reading mode provides its own toolbar button for this dialog. */
  inlineVisible?: boolean;
  triggerHost?: HTMLElement | null;
  sessionLoading?: boolean;
  /** The external outline stopped at its explicit prompt limit. */
  truncated?: boolean;
  /** More summary-only outline pages are available on explicit demand. */
  hasMore?: boolean;
  loadingMore?: boolean;
  /** Keep search discoverable for a selected thread, including unavailable modes. */
  searchVisible?: boolean;
  /** Resolve and reveal a target through the pane's single navigation path. */
  selectTarget?: (turnId: string) => Promise<boolean>;
}>();

const emit = defineEmits<{
  select: [turnId: string];
  loadMore: [];
  search: [];
  visibility: [visible: boolean];
}>();

const { t, locale } = useI18n();
const jumps = inject(messageJumpsKey, null);
const nearby = createNearbyPrompts();
const local = ref(false);
const menu = ref<InstanceType<typeof Menu>>();
const displayed = computed(() => local.value ? nearby.items() : props.items);
function stamp(ms: number) {
  return new Date(ms).toLocaleString(locale.value, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}
async function loadNearby(side?: 'older' | 'newer', automatic = false) {
  const access = jumps?.access();
  const edge = side === 'older' ? nearby.rows.value[0] : nearby.rows.value.at(-1);
  const origin = side ? edge : jumps?.center();
  if (!access || !origin?.rawTurnId || !origin.itemId) {
    if (automatic) switchDirectory(false);
    else nearby.error.value = true;
    return;
  }
  await nearby.load(access, origin, side);
  await nextTick();
  if (!compactOpen.value || !local.value) return;
  if (automatic && nearby.error.value) {
    switchDirectory(false);
    return;
  }
  const target = side ? origin.id : nearby.active.value;
  const item = [...(menu.value?.el?.querySelectorAll<HTMLElement>('[data-prompt]') ?? [])]
    .find(el => el.dataset.prompt === target);
  item?.scrollIntoView({ block: side === 'older' ? 'end' : side === 'newer' ? 'start' : 'center' });
}
function switchDirectory(value: boolean, automatic = false) {
  if (selecting.value && local.value) jumps?.cancel();
  selectionGeneration += 1;
  selecting.value = null;
  local.value = value;
  nearby.reset();
  emit('visibility', !value);
  if (value) void loadNearby(undefined, automatic);
}
watch(() => jumps?.access(), () => { if (compactOpen.value) switchDirectory(false); });

const compactOpen = ref(false);
const dialogAvailable = computed(() => Boolean(props.sessionId) && !props.sessionLoading);
const activeTurnId = computed(() => local.value ? nearby.active.value : compactOpen.value ? props.getActiveTurnId() : null);
let selectionGeneration = 0;
const selecting = ref<string | null>(null);

function openCompactDialog(): void {
  if (dialogAvailable.value) compactOpen.value = true;
}

async function selectItem(turnId: string): Promise<void> {
  const generation = ++selectionGeneration;
  selecting.value = turnId;
  try {
    let installed = true;
    if (local.value) {
      const row = nearby.rows.value.find(item => item.id === turnId);
      installed = !!row && !!await jumps?.jump(row);
    } else if (props.selectTarget) installed = await props.selectTarget(turnId);
    else emit('select', turnId);
    if (installed && generation === selectionGeneration) compactOpen.value = false;
  } finally {
    if (generation === selectionGeneration) selecting.value = null;
  }
}

function openSearch(): void {
  compactOpen.value = false;
  emit('search');
}

watch([() => props.sessionId, () => props.inlineVisible, dialogAvailable], () => {
  compactOpen.value = false;
});

// A historical resolver may outlive an Esc/overlay/close-button dismissal.
// Invalidate its UI receipt synchronously so reopening the dialog cannot be
// closed later by that older success.
watch(
  compactOpen,
  (isOpen, wasOpen) => {
    if (wasOpen && !isOpen) {
      if (selecting.value && local.value) jumps?.cancel();
      nearby.reset();
      selectionGeneration += 1;
      selecting.value = null;
    }
    if (isOpen) switchDirectory(!!props.historical && !!jumps?.access(), true);
    else emit('visibility', false);
  },
  { flush: 'sync' },
);

defineExpose({ openCompactDialog });

onBeforeUnmount(() => { nearby.reset(); emit('visibility', false); });
</script>

<template>
  <Teleport :to="triggerHost ?? 'body'" :disabled="!triggerHost">
    <Button
      v-if="inlineVisible !== false"
      :disabled="!dialogAvailable"
      class="toc-compact-trigger"
      :class="{ 'is-narrow': narrowViewport, 'in-toolbar': !!triggerHost }"
      variant="secondary"
      size="sm"
      aria-haspopup="dialog"
      :aria-expanded="compactOpen"
      @click="openCompactDialog"
    >
      {{ t('conversation.promptHistory') }}
    </Button>
  </Teleport>

  <Dialog
    v-model:open="compactOpen"
    :title="t('conversation.promptHistory')"
    :padded="false"
    size="md"
  >
    <div v-if="jumps?.access()" class="directory-tabs">
      <Button v-for="mode in [false, true]" :key="String(mode)" size="sm"
        :variant="mode === local ? 'secondary' : 'ghost'" :aria-pressed="mode === local"
        @click="switchDirectory(mode)">{{ t(mode ? 'conversation.nearby' : 'conversation.recent') }}</Button>
    </div>
    <Menu class="toc-compact-list" ref="menu" :aria-label="t('conversation.toc')">
      <MenuItem
        v-if="searchVisible"
        :size="narrowViewport ? 'lg' : 'md'"
        @click="openSearch"
      >
        <Icon name="search" size="sm" />
        <span>{{ t('conversation.searchConversation') }}</span>
      </MenuItem>
      <MenuItem v-if="local && nearby.older.value" :disabled="nearby.loading.value" @click="loadNearby('older')">
        {{ t('conversation.olderPrompts') }}
      </MenuItem>
      <MenuItem
        v-for="item in displayed"
        :data-prompt="item.id"
        :aria-current="activeTurnId === item.id ? 'location' : undefined"
        :key="item.id"
        :active="activeTurnId === item.id"
        :aria-busy="selecting === item.id"
        :size="narrowViewport ? 'lg' : 'md'"
        @click="selectItem(item.id)"
      >
        <span class="toc-compact-number">{{ item.no }}</span>
        <span class="toc-compact-title">{{ item.title || t('conversation.attachmentPrompt') }}</span>
        <time v-if="item.at !== undefined" :title="new Date(item.at).toLocaleString()">{{ stamp(item.at) }}</time>
      </MenuItem>
      <MenuItem v-if="local && nearby.newer.value" :disabled="nearby.loading.value" @click="loadNearby('newer')">
        {{ t('conversation.newerPrompts') }}
      </MenuItem>
    </Menu>
    <p v-if="local && nearby.loading.value" class="toc-empty" role="status">{{ t('conversation.locatingPrompt') }}</p>
    <Button v-else-if="local && nearby.error.value" variant="ghost" @click="loadNearby()">{{ t('conversation.jumpFailed') }}</Button>
    <p v-else-if="!displayed.length && (local || (!hasMore && !loadingMore))" class="toc-empty" role="status">
      {{ t('conversation.noPrompts') }}
    </p>
    <div v-if="selecting || (!local && (truncated || hasMore))" class="toc-compact-footer">
      <p v-if="selecting" class="toc-compact-truncated" role="status">{{ t('conversation.locatingPrompt') }}</p>
      <p v-else-if="truncated" class="toc-compact-truncated">
        {{ t('conversation.tocTruncated') }}
      </p>
      <Button
        v-else-if="hasMore"
        variant="ghost"
        size="sm"
        :loading="loadingMore"
        @click="emit('loadMore')"
      >
        {{ t('conversation.loadMoreOutline') }}
      </Button>
    </div>
  </Dialog>
</template>

<style scoped>
.toc-compact-trigger {
  position: absolute;
  z-index: var(--z-sticky);
  top: 64px;
  right: var(--space-4);
  max-width: calc(100% - var(--space-8));
}
.toc-compact-trigger.is-narrow { top: var(--space-3); }
.toc-compact-trigger.in-toolbar { position: static; max-width: none; min-height: 32px; }

.directory-tabs { display: flex; padding: var(--space-2); gap: var(--space-1); flex-wrap: wrap; }
time { flex: none; margin-inline-start: auto; font-size: var(--text-xs); color: var(--color-text-muted); }
.toc-compact-list {
  width: 100%;
  max-height: min(60vh, 520px);
  overflow-y: auto;
  padding: var(--space-2);
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.toc-compact-list :deep(.ui-menu-item) { min-width: 0; }
.toc-compact-number {
  flex: none;
  width: 3ch;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.toc-compact-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.toc-compact-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-height: 48px;
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--color-line);
}
.toc-empty { margin: 0; padding: var(--space-2) var(--space-3); }
.toc-compact-truncated { margin: 0; }
.toc-empty,
.toc-compact-truncated {
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
}
</style>
