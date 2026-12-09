<!-- apps/kimi-web/src/components/chat/ConversationToc.vue -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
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
}

const props = defineProps<{
  items: ConversationTocItem[];
  /** Read the viewport when the history dialog needs its current prompt. */
  getActiveTurnId: () => string | null;
  sessionId?: string;
  narrowViewport?: boolean;
  /** Reading mode provides its own toolbar button for this dialog. */
  inlineVisible?: boolean;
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

const { t } = useI18n();

const compactOpen = ref(false);
const dialogAvailable = computed(() => Boolean(props.sessionId) && !props.sessionLoading);
const activeTurnId = computed(() => compactOpen.value ? props.getActiveTurnId() : null);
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
    if (props.selectTarget) installed = await props.selectTarget(turnId);
    else emit('select', turnId);
    if (installed && generation === selectionGeneration) compactOpen.value = false;
  } finally {
    if (generation === selectionGeneration) selecting.value = null;
  }
}

function openSearch(): void {
  selectionGeneration += 1;
  selecting.value = null;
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
      selectionGeneration += 1;
      selecting.value = null;
    }
    emit('visibility', isOpen);
  },
  { flush: 'sync' },
);

defineExpose({ openCompactDialog });

onBeforeUnmount(() => emit('visibility', false));
</script>

<template>
  <Button
    v-if="inlineVisible !== false"
    :disabled="!dialogAvailable"
    class="toc-compact-trigger"
    :class="{ 'is-narrow': narrowViewport }"
    variant="secondary"
    size="sm"
    aria-haspopup="dialog"
    :aria-expanded="compactOpen"
    @click="openCompactDialog"
  >
    {{ t('conversation.promptHistory') }}
  </Button>

  <Dialog
    v-model:open="compactOpen"
    :title="t('conversation.promptHistory')"
    :padded="false"
    size="md"
  >
    <Menu class="toc-compact-list" :aria-label="t('conversation.toc')">
      <MenuItem
        v-if="searchVisible"
        :size="narrowViewport ? 'lg' : 'md'"
        @click="openSearch"
      >
        <Icon name="search" size="sm" />
        <span>{{ t('conversation.searchConversation') }}</span>
      </MenuItem>
      <MenuItem
        v-for="item in items"
        :key="item.id"
        :active="activeTurnId === item.id"
        :aria-busy="selecting === item.id"
        :size="narrowViewport ? 'lg' : 'md'"
        @click="selectItem(item.id)"
      >
        <span class="toc-compact-number">{{ item.no }}</span>
        <span class="toc-compact-title">{{ item.title }}</span>
      </MenuItem>
    </Menu>
    <p v-if="!items.length && !hasMore && !loadingMore" class="toc-empty" role="status">
      {{ t('conversation.noPrompts') }}
    </p>
    <div v-if="selecting || truncated || hasMore" class="toc-compact-footer">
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
