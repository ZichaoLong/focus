<!-- apps/kimi-web/src/components/chat/ChatPane.vue -->
<script setup lang="ts">
import { computed, inject, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { replyNavigationKey } from './replyNavigation';
import { useI18n } from 'vue-i18n';
import { useAppearance } from '../../composables/client/useAppearance';
import type { ChatTurn, ApprovalBlock, FilePreviewRequest, ToolCall as ToolCallData, ToolMedia, QueuedPromptView, TurnAttachment } from '../../types';
import ToolCall from './ToolCall.vue';
import ToolGroup from './ToolGroup.vue';
import ToolGroupHeader from './ToolGroupHeader.vue';
import Markdown from './LazyMarkdown.vue';
import ThinkingBlock from './ThinkingBlock.vue';
import ActivityNotice from './ActivityNotice.vue';
import CronNotice from './CronNotice.vue';
import PromptTime from './PromptTime.vue';
import ReplyTime from './ReplyTime.vue';
import AuthMedia from './AuthMedia.vue';
import AttachmentChip from './AttachmentChip.vue';
import MoonSpinner from '../ui/MoonSpinner.vue';
import Spinner from '../ui/Spinner.vue';
import Icon from '../ui/Icon.vue';
import Tooltip from '../ui/Tooltip.vue';
import TranscriptRow from './TranscriptRow.vue';
import { isTranscriptRowPinned, toolGroupFor } from './transcriptScrollAnchor';
import { readingLimit } from './readingBookmark';
import { createToolGroupExpansion, threadToolExpansion, projectTranscriptToolGroups, toolGroupMember, type ToolGroup as ExpansionGroup } from '../toolGroupPresentation';
import { copyTextToClipboard } from '../../lib/clipboard';
import {
  assistantRenderBlocks,
  formatDuration,
  formatTokens,
  renderBlockKey,
  turnBlocks,
  turnFinalText,
  type AssistantRenderBlock,
} from '../chatTurnRendering';

const { t } = useI18n();
const replyNavigation = inject(replyNavigationKey, null);
const { tableLayout } = useAppearance();
provide('focusFitChatTables', computed(() => tableLayout.value === 'fit'));

onUnmounted(() => {
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
});

const props = withDefaults(
  defineProps<{
    turns: ChatTurn[];
    readingThread?: string;
    approvals?: { approvalId: string; block: ApprovalBlock; agentName?: string }[];
    /**
     * True while the MAIN agent has a turn in flight (not merely "session
     * busy" — background subagents and BTW side chats don't set this). Marks
     * the last assistant turn as actively streaming so its Markdown animates
     * the smooth typewriter/fade reveal; all other turns render statically.
     */
    turnActive?: boolean;
    /**
     * The main conversation has an unfinished prompt (submitted, or a main
     * turn in flight). Renders the moon-spinner placeholder at the end of the
     * transcript.
     */
    working?: boolean;
    /** Switches the CSS-only working moon to the faster visual cadence. */
    fastMoon?: boolean;
    /**
     * True while the session turns are being fetched (e.g. after switching to
     * a historical session). Shows a lightweight loading placeholder instead of
     * the empty-conversation state.
     */
    sessionLoading?: boolean;
    transcriptError?: string;
    loadToolMembers?: (turn: ChatTurn, signal: AbortSignal) => Promise<boolean>;
    hasNewerMessages?: boolean;
    newerAutoLoadArmed?: boolean;
    loadingNewer?: boolean;
    /**
     * Live compaction state of the session: non-null while the daemon rewrites
     * history, rendered as a body-sized "Compacting context…" activity notice.
     * Completion is a persistent divider turn (role 'compaction') in `turns`.
     */
    compaction?: { status: 'running' } | null;
    /**
     * True when there are older messages available above the current viewport.
     */
    hasMoreMessages?: boolean;
    /**
     * True while older messages are being fetched (rendered at the top of the pane).
     */
    loadingMore?: boolean;
    /**
     * True when the last older-message fetch failed; blocks automatic sentinel retries.
     */
    loadingMoreError?: boolean;
    /**
     * True only after explicit user input starts browsing upward. Programmatic
     * Prompt navigation must keep this false even though it also leaves the
     * live tail, otherwise crossing the sentinel replaces the target page.
     */
    historyAutoLoadArmed?: boolean;
    /**
     * When true, clicking an Edit/Write tool card opens the right-side diff
     * panel. Off in contexts that don't wire the panel (e.g. the side chat), so
     * cards there expand inline instead.
     */
    toolDiffPanel?: boolean;
    /** Exact per-thread admission for re-fetching omitted tool detail. */
    toolDetailAvailable?: boolean;
    historyEditAvailable?: boolean;
    toolDetailTarget?: ToolCallData | null;
    downloadFile?: (fileId: string) => Promise<Blob>;
    /**
     * Pending user messages queued while the session is busy. Rendered inline
     * at the tail of the transcript (after the running turn) — click to edit,
     * × to remove, drag the grip to reorder.
     */
    queued?: QueuedPromptView[];
    /**
     * @deprecated No longer used — Composer is rendered by ConversationPane.
     */
  }>(),
  {
    approvals: () => [],
    turnActive: false,
    working: false,
    fastMoon: false,
    compaction: null,
    hasMoreMessages: false,
    loadingMore: false,
    loadingMoreError: false,
    historyAutoLoadArmed: false,
    toolDiffPanel: false,
    queued: () => [],
  },
);

// Top sentinel for lazy-loading older messages. Visible when there are older
// messages or while a page is loading; the IntersectionObserver fires as soon
// as the user scrolls (or pans) near the top of the transcript.
const topSentinelRef = ref<HTMLElement | null>(null);
const bottomSentinelRef = ref<HTMLElement | null>(null);
let bottomSentinelObserver: IntersectionObserver | null = null;
let topSentinelObserver: IntersectionObserver | null = null;

function observeTopSentinel(): void {
  if (!topSentinelRef.value || typeof IntersectionObserver === 'undefined') return;
  topSentinelObserver?.disconnect();
  topSentinelObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      // Leaving the live tail is not sufficient: Prompt navigation also does
      // that. Only explicit upward user input may arm replacement-page loads.
      if (
        entry?.isIntersecting &&
        props.hasMoreMessages &&
        !props.loadingMore &&
        !props.loadingMoreError &&
        !props.sessionLoading &&
        props.historyAutoLoadArmed
      ) {
        emit('loadOlderMessages', 'sentinel');
      }
    },
    { root: topSentinelRef.value.closest('.chat-scroll, .panes'), rootMargin: '300px 0px 0px 0px', threshold: 0 },
  );
  topSentinelObserver.observe(topSentinelRef.value);
}

function observeBottomSentinel(): void {
  bottomSentinelObserver?.disconnect();
  if (!bottomSentinelRef.value || typeof IntersectionObserver === 'undefined') return;
  bottomSentinelObserver = new IntersectionObserver((entries) => {
    if (entries[0]?.isIntersecting && props.hasNewerMessages && props.newerAutoLoadArmed
      && !props.loadingMore && !props.loadingMoreError && !props.sessionLoading) {
      emit('loadNewerMessages', 'sentinel');
    }
  }, { root: bottomSentinelRef.value.closest('.chat-scroll, .panes'), rootMargin: '0px 0px 300px 0px' });
  bottomSentinelObserver.observe(bottomSentinelRef.value);
}
onMounted(observeTopSentinel);
onMounted(observeBottomSentinel);
onUnmounted(() => {
  topSentinelObserver?.disconnect();
  topSentinelObserver = null;
  bottomSentinelObserver?.disconnect();
  bottomSentinelObserver = null;
});
watch(
  () => [
    props.hasMoreMessages,
    props.loadingMore,
    props.loadingMoreError,
    props.historyAutoLoadArmed,
    props.hasNewerMessages,
    props.newerAutoLoadArmed,
  ],
  () => {
    // Re-attach the observer after a load so that a still-visible sentinel
    // (e.g. the page was not tall enough to scroll) triggers another page.
    // Wait for the next render tick because the sentinel is rendered by v-if
    // and may not exist when this watcher first fires.
    void nextTick().then(() => { observeTopSentinel(); observeBottomSentinel(); });
  },
);

// The id of the turn that is actively streaming: the last assistant turn while
// the main turn is in flight. Its Markdown renders with `streaming`
// (final=false); every other turn renders statically.
const streamingTurnId = computed<string | null>(() => {
  if (!props.turnActive || props.turns.length === 0) return null;
  const last = props.turns.at(-1)!;
  return last.role === 'assistant' ? last.id : null;
});

type ToolStackBlock = Extract<AssistantRenderBlock, { kind: 'tool-stack' }>;
const chatElement = ref<HTMLElement | null>(null);
const toolGroupExpansion = props.readingThread ? threadToolExpansion(props.readingThread, readingLimit()) : createToolGroupExpansion();
const toolGroupExpansionRevision = ref(0);
const renderedBlocks = computed(() => new Map(props.turns.map(turn => [turn.id,
  turn.role === 'assistant' && !turn.contentDeferred ? assistantRenderBlocks(turn) : [],
])));
const deferredProjection = computed(() => projectTranscriptToolGroups(props.turns, props.hasMoreMessages, props.hasNewerMessages));

function legacyGroup(turn: ChatTurn, block: ToolStackBlock): ExpansionGroup {
  return { members: block.tools.map(item => toolGroupMember(turn.id, item.tool.id || String(item.sourceIndex))),
    collapsedByDefault: block.collapsedByDefault };
}

const expansionGroups = computed(() => {
  const groups: ExpansionGroup[] = [...deferredProjection.value.leaders.values()];
  for (const turn of props.turns) {
    for (const block of renderedBlocks.value.get(turn.id) ?? []) {
      if (block.kind === 'tool-stack') groups.push(legacyGroup(turn, block));
    }
  }
  return groups;
});

watch(expansionGroups, groups => {
  const active = chatElement.value?.ownerDocument.activeElement;
  const previousLeader = active?.closest<HTMLElement>('[data-transcript-tool-group]')?.dataset.turnId;
  if (previousLeader && active) void nextTick(() => {
    const pane = chatElement.value;
    if (pane && !active.isConnected && pane.ownerDocument.activeElement === pane.ownerDocument.body) {
      toolGroupFor(pane, previousLeader)?.querySelector('button')?.focus({ preventScroll: true });
    }
  });
  toolGroupExpansion.reconcile(groups);
  // A split or merge can move a row into a folded group during interaction.
  // Preserve that interaction before Vue removes any folded content.
  const pinned = new Set([...chatElement.value?.querySelectorAll<HTMLElement>('.turn-anchor[data-turn-id]') ?? []]
    .filter(isTranscriptRowPinned).map(row => row.dataset.turnId!));
  for (const group of deferredProjection.value.leaders.values()) {
    if (!toolGroupExpansion.isOpen(group) && group.sourceIds.some(id => pinned.has(id))) {
      toolGroupExpansion.setOpen(group, true);
    }
  }
  toolGroupExpansionRevision.value += 1;
}, { immediate: true });

function toolGroupOpen(turn: ChatTurn, block: ToolStackBlock): boolean {
  void toolGroupExpansionRevision.value;
  return toolGroupExpansion.isOpen(legacyGroup(turn, block));
}

function toggleToolGroup(turn: ChatTurn, block: ToolStackBlock): void {
  toolGroupExpansion.toggle(legacyGroup(turn, block));
  toolGroupExpansionRevision.value += 1;
}

const openGroups = computed(() => {
  void toolGroupExpansionRevision.value;
  return new Set([...deferredProjection.value.leaders.values()].filter(group => toolGroupExpansion.isOpen(group)));
});

// Preserve source indices for reply actions. A folded group produces one
// header; an expanded compact page produces one loader until explicitly read.
const presentedTurns = computed(() => {
  const seenPages = new Set<string>();
  return props.turns.flatMap((turn, ti) => {
    const group = deferredProjection.value.members.get(turn.id);
    const leader = deferredProjection.value.leaders.get(turn.id);
    const showRow = !group || openGroups.value.has(group);
    const cursor = turn.compactTool?.cursor;
    const showLoader = showRow && !!cursor && !seenPages.has(cursor);
    if (showLoader) seenPages.add(cursor!);
    return leader || (showRow && (!cursor || showLoader))
      ? [{ turn, ti, leader, showRow, showLoader, readable: readableReply(turn) }] : [];
  });
});

let memberRequest: AbortController | null = null;
const loadingMembers = ref('');
const failedMembers = ref('');
function cancelMemberRead() {
  memberRequest?.abort();
  memberRequest = null;
  loadingMembers.value = '';
  failedMembers.value = '';
}
onUnmounted(cancelMemberRead);
async function readMembers(turn: ChatTurn) {
  cancelMemberRead();
  if (!turn.compactTool || !props.loadToolMembers) return;
  const request = new AbortController();
  memberRequest = request;
  loadingMembers.value = turn.compactTool.cursor;
  try {
    if (!await props.loadToolMembers(turn, request.signal) && !request.signal.aborted) failedMembers.value = turn.compactTool.cursor;
  } finally {
    if (memberRequest === request) { memberRequest = null; loadingMembers.value = ''; }
  }
}

function toggleDeferredGroup(turn: ChatTurn): void {
  const group = deferredProjection.value.leaders.get(turn.id);
  if (!group) return;
  toolGroupExpansion.toggle(group);
  toolGroupExpansionRevision.value += 1;
  cancelMemberRead();
  if (toolGroupExpansion.isOpen(group)) {
    const first = props.turns.find(row => row.compactTool && deferredProjection.value.members.get(row.id) === group);
    if (first) void readMembers(first);
  }
}

// Trailing "working" moon: shown while the main conversation has an unfinished
// prompt. `working` is the union of the optimistic submit window and the main
// turn's liveness (restored from the snapshot's inFlightTurn after a refresh);
// background agents and BTW side chats never show here — the moon belongs to
// the main conversation only.
const showWorking = computed(() => props.working);

const emit = defineEmits<{
  openFullContent: [turn: ChatTurn];
  loadNewerMessages: [source: 'sentinel' | 'button'];
  retryTranscript: [];
  openFile: [target: FilePreviewRequest];
  openMedia: [media: ToolMedia];
  /** Show a thinking block's full text in the right-side panel. */
  openThinking: [target: { turnId: string; blockIndex: number }];
  /** Show a compaction divider's summary text in the right-side panel. */
  openCompaction: [target: { turnId: string }];
  /** Show a subagent's live detail in the right-side panel (keyed by the
   *  spawning `Agent` tool-call id). */
  openAgent: [toolCallId: string];
  /** Show an Edit/Write tool call's diff in the right-side panel. */
  openToolDiff: [tool: ToolCallData];
  editPrompt: [target: { turn_id: string; item_id: string }];
  /** Fetch the next older page of messages (triggered by top sentinel visibility or click). */
  loadOlderMessages: [source: 'sentinel' | 'button'];
  /** Remove a queued message by index. */
  unqueue: [index: number];
  /** Load a queued message back into the composer for editing (and dequeue it). */
  editQueued: [index: number];
  /** Drag-to-reorder a queued message within the active session's queue. */
  reorderQueue: [payload: { from: number; to: number }];
}>();

// ---- Inline queue (pending messages while running) ------------------------
// Edit/remove are one-click; reorder is HTML5 drag-and-drop initiated from the
// grip handle (the body stays a click-to-edit button).
const dragFrom = ref<number | null>(null);
const dragOver = ref<{ index: number; position: 'before' | 'after' } | null>(null);

function hasAttachments(item: QueuedPromptView): boolean {
  return (item.attachments?.length ?? 0) > 0;
}

function onQueueEdit(index: number): void {
  // Image/video attachments round-trip through the composer now (the composer
  // can hold fileIds), so a queued prompt can be loaded back for edit whether or
  // not it carries media.
  emit('editQueued', index);
}

function onQueueDragStart(index: number, event: DragEvent): void {
  dragFrom.value = index;
  if (!event.dataTransfer) return;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', String(index));
  // Use the whole row as the drag image instead of just the grip handle.
  const row = (event.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.q-turn');
  if (row) event.dataTransfer.setDragImage(row, 24, 24);
}

function onQueueDragOver(index: number, event: DragEvent): void {
  if (dragFrom.value === null) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  dragOver.value = { index, position };
}

function onQueueDrop(index: number, event: DragEvent): void {
  event.preventDefault();
  const from = dragFrom.value;
  const position = dragOver.value?.position ?? 'before';
  dragFrom.value = null;
  dragOver.value = null;
  if (from === null) return;
  // Convert the "before/after target row" into a final insertion index,
  // adjusting for the source row being removed first on downward moves.
  let to = position === 'before' ? index : index + 1;
  if (from < to) to -= 1;
  if (from === to) return;
  emit('reorderQueue', { from, to });
}

function onQueueDragEnd(): void {
  dragFrom.value = null;
  dragOver.value = null;
}

function userTurnHasPresentation(turn: ChatTurn): boolean {
  return turn.text.length > 0
    || (turn.attachments?.length ?? 0) > 0
    || turn.skillActivation !== undefined
    || turn.pluginCommand !== undefined;
}

/** Divider label: "Context compacted"/"auto-compacted" + optional token stats. */
function compactionDividerLabel(turn: ChatTurn): string {
  const c = turn.compaction;
  const base =
    c?.trigger === 'auto' ? t('conversation.compactedAuto') : t('conversation.compactedPlain');
  if (typeof c?.tokensBefore === 'number' && typeof c?.tokensAfter === 'number') {
    return (
      base +
      t('conversation.compactedTokens', {
        before: formatTokens(c.tokensBefore),
        after: formatTokens(c.tokensAfter),
      })
    );
  }
  return base;
}

// Per-turn copy button state (keyed by turn id)
const copiedTurn = ref<string | null>(null);

function assistantRunEndingAt(index: number): ChatTurn[] {
  const run: ChatTurn[] = [];
  for (let i = index; i >= 0; i--) {
    const turn = props.turns[i];
    if (!turn || turn.role !== 'assistant') break;
    run.unshift(turn);
  }
  return run;
}

function assistantRunFinalText(index: number): string {
  const turn = props.turns[index];
  if (turn?.itemId) return turn.contentDeferred ? '' : turnFinalText(turn);
  return assistantRunEndingAt(index)
    .map((t) => turnFinalText(t))
    .filter(Boolean)
    .join('\n\n');
}

function isAssistantRunEnd(index: number): boolean {
  const turn = props.turns[index];
  if (!turn || turn.role !== 'assistant') return false;
  if (turn.itemId) return true;
  const next = props.turns[index + 1];
  return !next || next.role !== 'assistant';
}

function hasReplyTime(turn: ChatTurn): boolean {
  return turn.reply?.completedAtMs !== undefined || turn.reply?.startedAtMs !== undefined;
}

function showAssistantActions(index: number): boolean {
  const turn = props.turns[index];
  return !!turn && turn.id !== streamingTurnId.value && isAssistantRunEnd(index)
    && (assistantRunFinalText(index).trim().length > 0 || turn.durationMs !== undefined);
}

// A completed item can be read even while a later part of the turn is active.
// Historical and saved replies may have no lifecycle metadata.
function readableReply(turn: ChatTurn): AssistantRenderBlock | undefined {
  if (!replyNavigation || turn.role !== 'assistant' || turn.reply?.state === 'generating') return;
  // Legacy turns can include several blocks. Bind the footer to its final text.
  const block = renderedBlocks.value.get(turn.id)?.findLast(b => b.kind === 'text' && b.text.trim().length > 0);
  if (block?.kind === 'text' && block.reply?.state !== 'generating' && !isStreamingRenderBlock(turn, block)) return block;
}

// One shared timer: copying B within 1.4s of copying A must not let A's stale
// timer hide B's checkmark early. Cleared on unmount.
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
function copyAssistantRun(index: number): void {
  const turn = props.turns[index];
  if (!turn) return;
  const text = assistantRunFinalText(index);
  if (!text.trim()) return;
  void copyTextToClipboard(text).then((ok) => {
    if (!ok) return;
    copiedTurn.value = turn.id;
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedTimer = null;
      copiedTurn.value = null;
    }, 1400);
  }).catch(() => {/* ignore */});
}

function copyUserMessage(turn: ChatTurn): void {
  const text = turn.text;
  if (!text.trim()) return;
  void copyTextToClipboard(text).then((ok) => {
    if (!ok) return;
    copiedTurn.value = turn.id;
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedTimer = null;
      copiedTurn.value = null;
    }, 1400);
  }).catch(() => {/* ignore */});
}

function userAttachmentMedia(att: TurnAttachment): ToolMedia {
  // The only user-attachment media path is a verified image. When a fileId is
  // present the preview fetches its bytes with auth (a bare URL may 401).
  return { kind: 'image', url: att.url, path: att.name, fileId: att.fileId };
}

function onAttachmentClick(att: TurnAttachment): void {
  if (att.kind === 'image') {
    emit('openMedia', userAttachmentMedia(att));
  }
}

// Keep the Markdown source projection stable when the reply actions appear.
function openMarkdownFile(target: FilePreviewRequest) {
  emit('openFile', target);
}

function isStreamingRenderBlock(turn: ChatTurn, block: { sourceIndex: number }): boolean {
  if (turn.id !== streamingTurnId.value) return false;
  const blocks = turnBlocks(turn);
  const source = blocks[block.sourceIndex];
  if (source?.kind === 'text' && (source.reply ?? turn.reply)?.state === 'complete') return false;
  return block.sourceIndex === blocks.length - 1;
}

// NOTE: the turn-summary line ("已调用 N 个工具…") was removed in f9417af. If it
// comes back, rebuild it from turnBlocks() with i18n strings — the old
// implementation lives in git history at f9417af^.
</script>

<template>
  <!-- Chat bubbles: user turns are right-aligned soft-blue bubbles; assistant
       turns are left-aligned ordered semantic blocks with no role/name label.
       A derived thin line marks only a local work-to-reply transition. -->
  <div ref="chatElement" class="chat" :data-table-layout="tableLayout">
    <div v-if="transcriptError" role="status" class="transcript-notice">
      <span>{{ t('conversation.transcriptError') }}</span>
      <button type="button" @click="emit('retryTranscript')">{{ t('conversation.retryTranscript') }}</button>
    </div>
    <div v-if="sessionLoading" class="chat-loading">
      <Spinner size="sm" />
      <span class="chat-loading-text">{{ t('conversation.loading') }}</span>
    </div>
    <div v-else-if="turns.length === 0 && (!approvals || approvals.length === 0)" class="chat-empty" />

    <div
      v-if="hasMoreMessages || loadingMore"
      ref="topSentinelRef"
      class="top-sentinel"
      :class="{ 'top-sentinel-loading': loadingMore }"
    >
      <button
        v-if="!loadingMore || loadingNewer"
        type="button"
        :disabled="loadingMore"
        class="top-sentinel-btn"
        @click="emit('loadOlderMessages', 'button')"
      >
        {{ t('conversation.loadOlder') }}
      </button>
      <span v-else class="top-sentinel-text">
        <Spinner size="sm" />
        {{ t('conversation.loadingOlder') }}
      </span>
    </div>

    <template v-for="{ turn, ti, leader, showRow, showLoader, readable } in presentedTurns" :key="turn.id">
      <div v-if="turn.savedToolCount" class="transcript-tool-group"
        :data-turn-id="turn.id" :data-transcript-tool-group="JSON.stringify([turn.id])">
        <ToolGroupHeader :tools="[]" :open="false" :saved-count="turn.savedToolCount" />
      </div>
      <div v-else-if="leader" class="transcript-tool-group"
        :data-turn-id="turn.id"
        :data-transcript-tool-group="JSON.stringify(leader.sourceIds)">
        <ToolGroupHeader :tools="leader.tools" :summary="leader.summary"
          :open="showRow" @toggle="toggleDeferredGroup(turn)" />
      </div>
      <button v-if="showLoader" type="button" class="top-sentinel-btn tool-member-page"
        :disabled="!!loadingMembers" @click="readMembers(turn)">
        {{ t(failedMembers === turn.compactTool!.cursor ? 'tools.group.retryPage' : 'tools.group.loadPage', { count: turn.compactTool!.count }) }}
      </button>
      <TranscriptRow v-else-if="showRow && !turn.compactTool && !turn.savedToolCount" :turn="turn">
      <!-- User turn → right-aligned soft-blue bubble with actions below. -->
      <template v-if="turn.role === 'user'">
        <div v-if="userTurnHasPresentation(turn)" class="u-turn">
          <div class="u-bub" :class="{ 'turn-anchor': !turn.itemId }" :data-turn-id="turn.itemId ? undefined : turn.id">
            <!-- Images may open a controlled preview; all other attachments
                 remain inert metadata chips. -->
            <div v-if="turn.attachments && turn.attachments.length > 0" class="u-atts">
              <AttachmentChip
                v-for="(att, ai) in turn.attachments"
                :key="ai"
                :kind="att.kind"
                :name="att.name"
                :url="att.url"
                :file-id="att.fileId"
                :load-blob="downloadFile"
                :media-type="att.mediaType"
                :size="att.size"
                :activatable="att.kind === 'image'"
                @activate="onAttachmentClick(att)"
              />
            </div>
            <!-- Skill activation card (replaces raw XML) -->
            <div v-if="turn.skillActivation" class="skill-act">
              <div class="skill-act-head">
                <span class="skill-act-arrow">▶</span>
                <span>{{ t('conversation.activatedSkill', { name: turn.skillActivation.name }) }}</span>
              </div>
              <div v-if="turn.skillActivation.args" class="skill-act-args">{{ turn.skillActivation.args }}</div>
            </div>
            <!-- Plugin command card (replaces expanded body) -->
            <div v-else-if="turn.pluginCommand" class="skill-act">
              <div class="skill-act-head">
                <span class="skill-act-arrow">▶</span>
                <span>/{{ turn.pluginCommand.pluginId }}:{{ turn.pluginCommand.commandName }}</span>
              </div>
              <div v-if="turn.pluginCommand.args" class="skill-act-args">{{ turn.pluginCommand.args }}</div>
            </div>
            <!-- User input renders verbatim (pre-wrap), never through Markdown -->
            <div v-else class="u-text">{{ turn.text }}</div>
          </div>
          <div v-if="turn.createdAt || turn.itemId || (turn.text.trim().length > 0 && !turn.contentDeferred)" class="u-meta">
            <button v-if="historyEditAvailable && turn.rawTurnId && turn.itemId"
              type="button" class="u-edit"
              :aria-label="t('focus.revertAndEdit')"
              :title="t('focus.revertAndEditHelp')"
              @click="emit('editPrompt', { turn_id: turn.rawTurnId, item_id: turn.itemId })"
            >{{ t('focus.revertAndEdit') }}</button>
            <button
              v-if="turn.text.trim().length > 0 && !turn.contentDeferred"
              type="button"
              class="u-copy"
              :aria-label="t('filePreview.copy')"
              @click.stop="copyUserMessage(turn)"
            >
              <Icon v-if="copiedTurn !== turn.id" name="copy" size="sm" />
              <Icon v-else name="check" size="sm" />
            </button>
            <PromptTime :turn="turn" />
          </div>
        </div>
        <div
          v-else
          class="turn-anchor empty-user-anchor"
          :data-turn-id="turn.id"
          aria-hidden="true"
        />
      </template>

      <!-- Compaction divider — prior turns stay untouched; summary opens in
           the right-side panel on click. -->
      <div v-else-if="turn.role === 'compaction'" class="compact-divider turn-anchor" :data-turn-id="turn.id" role="separator">
        <span class="cd-line" aria-hidden="true" />
        <button
          v-if="turn.text"
          type="button"
          class="cd-label cd-btn"
          @click="emit('openCompaction', { turnId: turn.id })"
        >
          <span>{{ compactionDividerLabel(turn) }}</span>
          <span class="cd-view">{{ t('conversation.viewSummary') }}</span>
        </button>
        <span v-else class="cd-label">{{ compactionDividerLabel(turn) }}</span>
        <span class="cd-line" aria-hidden="true" />
      </div>

      <!-- Cron notice — a turn triggered by a scheduled reminder, rendered as
           a lightweight in-transcript notice rather than a user bubble. -->
      <CronNotice v-else-if="turn.role === 'cron'" :text="turn.text" :cron="turn.cron" :turn-id="turn.id" :created-at="turn.createdAt" />

      <!-- Assistant turn → left-aligned, no name/role label. -->
      <div v-else class="a-msg" :class="{ 'turn-anchor': !turn.itemId }" :data-turn-id="turn.itemId ? undefined : turn.id">
        <template v-if="turn.contentDeferred && turn.tools?.length">
          <ToolCall v-for="tool in turn.tools" :key="tool.id" :tool="tool" summary-only
            :tool-diff-panel="toolDiffPanel" :tool-detail-available="toolDetailAvailable" :tool-detail-target="toolDetailTarget"
            @open-tool-diff="emit('openToolDiff', $event)" @open-full-content="emit('openFullContent', turn)" />
        </template>
        <template v-for="(blk, bi) in renderedBlocks.get(turn.id)" :key="renderBlockKey(blk, bi)">
          <ThinkingBlock v-if="blk.kind === 'thinking'" :text="blk.thinking" :full="!!turn.itemId" :streaming="isStreamingRenderBlock(turn, blk)" @open="emit('openThinking', { turnId: turn.id, blockIndex: blk.sourceIndex })" />
          <div
            v-else-if="blk.kind === 'reply-separator'"
            class="assistant-reply-separator"
            role="separator"
          />
          <div v-else-if="blk.kind === 'text' && blk.text" class="msg" :data-reply-body="blk === readable ? '' : undefined">
            <Markdown :text="blk.text" :progressive="!!blk.reply || !!turn.itemId"
              :reply-id="blk === readable ? turn.id : undefined"
              :streaming="isStreamingRenderBlock(turn, blk)" :open-file="openMarkdownFile" />
          </div>
          <ToolGroup
            v-else-if="blk.kind === 'tool-stack'"
            :tools="blk.tools"
            :open="toolGroupOpen(turn, blk)"
            :tool-diff-panel="toolDiffPanel"
            :tool-detail-available="toolDetailAvailable" :tool-detail-target="toolDetailTarget"
            @toggle="toggleToolGroup(turn, blk)"
            @open-media="emit('openMedia', $event)"
            @open-file="emit('openFile', $event)"
            @open-tool-diff="emit('openToolDiff', $event)"
            @open-agent="emit('openAgent', $event)"
          />
          <ToolCall v-else-if="blk.kind === 'tool'" :tool="blk.tool" :tool-diff-panel="toolDiffPanel" :tool-detail-available="toolDetailAvailable" :tool-detail-target="toolDetailTarget" @open-media="emit('openMedia', $event)" @open-file="emit('openFile', $event)" @open-tool-diff="emit('openToolDiff', $event)" @open-agent="emit('openAgent', $event)" />
        </template>
        <div v-if="hasReplyTime(turn) || showAssistantActions(ti) || readable" class="a-msg-ft">
          <ReplyTime v-if="turn.reply" :reply="turn.reply" />
          <template v-if="showAssistantActions(ti)">
            <Tooltip :text="`${turn.durationMs} ms`">
              <span v-if="turn.durationMs !== undefined" class="a-duration">{{ formatDuration(turn.durationMs) }}</span>
            </Tooltip>
            <button
              v-if="assistantRunFinalText(ti).trim().length > 0"
              class="a-cpbtn"
              :aria-label="t('filePreview.copy')"
              @click="copyAssistantRun(ti)"
            >
              <Icon v-if="copiedTurn !== turn.id" name="copy" size="sm" />
              <Icon v-else name="check" size="sm" />
            </button>
          </template>
          <template v-if="replyNavigation && readable">
            <button type="button" class="a-cpbtn reply-action" @click="replyNavigation.go(turn.id, 'start')">
              <Icon name="arrow-up" size="sm" />{{ t('conversation.replyStart') }}
            </button>
            <button v-if="replyNavigation.hasOutline(turn.id)" type="button" class="a-cpbtn reply-action"
              aria-haspopup="dialog" @click="replyNavigation.open(turn.id)">
              <Icon name="list" size="sm" />{{ t('conversation.replyOutline') }}
            </button>
          </template>
        </div>
      </div>
      </TranscriptRow>
    </template>

    <div v-if="hasNewerMessages" ref="bottomSentinelRef" class="transcript-notice">
      <span v-if="loadingNewer"><Spinner size="sm" /> {{ t('conversation.loadingNewer') }}</span>
      <button v-else type="button" :disabled="loadingMore" @click="emit('loadNewerMessages', 'button')">{{ t('conversation.loadNewer') }}</button>
    </div>

    <!-- Pending approvals are rendered in the bottom dock (ConversationPane),
         alongside questions, so both blocking prompts share one position. -->

    <!-- Compaction in progress — body-sized moon activity notice -->
    <ActivityNotice v-if="compaction" :label="t('conversation.compacting')" />

    <!-- Working placeholder — moon spinner while the conversation has an
         unfinished prompt (covers a page refresh mid-stream, where the
         optimistic submit flag was lost but the main turn is still in flight). -->
    <div v-if="showWorking" class="sending-placeholder">
      <MoonSpinner :fast="fastMoon" />
    </div>

    <!-- Inline queue — pending user messages shown after the running turn.
         Click to edit, × to remove, drag the grip to reorder. -->
    <div v-if="queued.length > 0" class="q-stack">
      <div class="q-head">
        <span class="q-title">
          <Icon name="mail" size="sm" />
          {{ t('composer.queueLabel') }} · <b>{{ queued.length }}</b>
        </span>
        <span class="q-hint">{{ t('composer.queueAutoDrain') }}</span>
      </div>
      <div
        v-for="(item, qi) in queued"
        :key="qi"
        class="u-turn q-turn"
        :class="{
          'q-dragging': dragFrom === qi,
          'drop-before': dragOver?.index === qi && dragOver.position === 'before',
          'drop-after': dragOver?.index === qi && dragOver.position === 'after',
        }"
        @dragover="onQueueDragOver(qi, $event)"
        @drop="onQueueDrop(qi, $event)"
      >
        <div class="u-bub q-bub">
          <span
            class="q-grip"
            :title="t('composer.queueDragTitle')"
            draggable="true"
            @dragstart="onQueueDragStart(qi, $event)"
            @dragend="onQueueDragEnd"
          >
            <Icon name="grip" size="sm" />
          </span>
          <button
            type="button"
            class="q-body"
            :title="t('composer.editQueued')"
            @click="onQueueEdit(qi)"
          >
            <span v-if="item.text" class="u-text q-text">{{ item.text }}</span>
            <span v-else class="q-text q-text-placeholder">
              <Icon name="file" size="sm" />
              {{ t('composer.queuedAttachments', { n: item.attachments?.length ?? 0 }) }}
            </span>
          </button>
          <div v-if="hasAttachments(item)" class="q-imgs">
            <template v-for="(att, ai) in item.attachments" :key="ai">
              <span v-if="att.kind !== 'image'" class="q-file">
                <Icon name="file" size="sm" />
                {{ att.name ?? att.fileId }}
              </span>
              <AuthMedia
                v-else
                :url="att.url"
                :kind="att.kind"
                :file-id="att.fileId"
                :load-blob="downloadFile"
                media-class="q-img"
                :controls="false"
                muted
              />
            </template>
          </div>
          <span v-if="qi === 0" class="q-tag q-tag-next">{{ t('composer.queueNext') }}</span>
          <span v-else class="q-tag q-tag-idx">#{{ qi + 1 }}</span>
          <button
            type="button"
            class="q-rm"
            :aria-label="t('composer.remove')"
            @click.stop="emit('unqueue', qi)"
          >
            <Icon name="close" size="sm" />
          </button>
        </div>
      </div>
    </div>
    <span data-transcript-end aria-hidden="true" />
  </div>

</template>

<style scoped>
.transcript-tool-group {
  margin-top: var(--chat-turn-gap);
  overflow: hidden;
  border: 1px solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}

.chat-empty {
  /* Fills the chat area and centers the hint vertically (parent grows via flex). */
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px 16px;
  color: var(--faint);
  text-align: center;
}
.chat-empty-text { font-size: var(--ui-font-size-sm); }

.chat-loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 16px;
  color: var(--muted);
}
.chat-loading-text { font-size: var(--ui-font-size-sm); }

/* ===================== Bubble layout ===================== */
.chat {
  --chat-turn-gap: 16px;
  --chat-block-gap: 10px;
  --chat-section-gap: 18px;
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 16px 14px 20px;
  flex: 1;
  min-height: 0;
  position: relative;
}
.chat .chat-empty { align-self: stretch; }

.chat > .u-turn,
.chat > .a-msg,
.chat > .compact-divider,
.chat > .cron-notice,
.chat > .sending-placeholder,
.chat > :deep(.activity-notice) {
  margin-top: var(--chat-turn-gap);
}
.chat > .a-msg {
  margin-top: 10px;
}
.chat > .u-turn:first-child,
.chat > .a-msg:first-child,
.chat > .compact-divider:first-child,
.chat > .cron-notice:first-child,
.chat > .sending-placeholder:first-child,
.chat > :deep(.activity-notice:first-child) {
  margin-top: 0;
}

/* User turn — wraps the bubble + meta row so they lay out as one right-aligned group. */
.u-turn {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  align-self: flex-start;
  width: 100%;
}

/* User message → right-aligned soft-blue bubble (redesign .p-bubble-user). */
.u-bub {
  align-self: flex-end;
  max-width: 78%;
  background: var(--color-accent-soft);
  border: 1px solid var(--color-accent-bd);
  color: var(--color-text);
  border-radius: var(--radius-xl) var(--radius-xl) var(--radius-sm) var(--radius-xl);
  padding: 11px 15px;
  font-size: var(--content-font-size);
  line-height: var(--leading-normal);
  box-shadow: var(--shadow-xs);
}
.u-meta {
  align-self: flex-end;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  justify-content: flex-end;
  align-items: center;
  max-width: 100%;
  margin-top: 2px;
  margin-right: 4px;
}
.u-meta:has(.prompt-time-detail) { width: 100%; }
.u-meta .u-edit {
  min-height: 22px;
  box-sizing: border-box;
}
/* User input is shown verbatim — preserve newlines, break long tokens. */
.u-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.transcript-notice button { color: var(--color-accent); background: none; border: none; cursor: pointer; font: inherit; }
.transcript-notice { padding: 12px 0; display: flex; gap: 12px; flex-wrap: wrap; }

/* Native history revert-and-edit action below a user message. */
.u-edit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 5px;
  background: none;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--muted);
  font: inherit;
  font-size: var(--text-base);
  line-height: 1;
  cursor: pointer;
  opacity: 0.7;
  transition: opacity 0.12s, color 0.12s, background-color 0.12s;
}
.u-edit:hover { opacity: 1; color: var(--color-accent); background: var(--hover); }
/* Copy button — icon-only, shares the message action muted→hover style. */
.u-copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 5px;
  background: none;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--muted);
  font: inherit;
  font-size: var(--text-base);
  line-height: 1;
  cursor: pointer;
  opacity: 0.7;
  transition: opacity 0.12s, color 0.12s, background-color 0.12s;
  min-height: 22px;
  box-sizing: border-box;
}
.u-copy svg { display: block; flex: none; }
.u-copy:hover { opacity: 1; color: var(--color-accent); background: var(--hover); }
/* Compaction divider — a full-width separator marking where the daemon
   compacted the context. Prior turns above it are untouched; clicking the
   label opens the summary in the right-side panel. */
.compact-divider {
  display: flex;
  align-items: center;
  gap: 10px;
  align-self: stretch;
  width: 100%;
  margin: var(--chat-section-gap) 0 0;
}
.chat > .compact-divider:first-child {
  margin-top: 0;
}
.cd-line {
  flex: 1;
  height: 1px;
  background: var(--line);
}
.cd-label {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 80%;
  font-size: var(--text-base);
  color: var(--muted);
  white-space: nowrap;
}
.cd-btn {
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  font: inherit;
  font-size: var(--text-base);
  color: var(--muted);
}
.cd-view { color: var(--color-accent); }
.cd-btn:hover .cd-view { text-decoration: underline; }

/* Assistant message → left-aligned plain column, no role label */
.a-msg {
  align-self: flex-start;
  max-width: 94%;
  width: 94%;
}
.a-msg-ft {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  align-items: center;
  gap: 4px 8px;
  height: auto;
  margin-top: var(--chat-block-gap);
  overflow: visible;
}
.a-duration {
  display: inline-flex;
  align-items: center;
  font-size: var(--text-base);
  color: var(--muted);
  line-height: 1;
}

/* Copy button — icon-only, shares the message action muted→hover style so the
   message-stream controls read as one family. */
.a-cpbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 5px;
  background: none;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--muted);
  font: inherit;
  font-size: var(--text-base);
  line-height: 1;
  cursor: pointer;
  opacity: 0.7;
  transition: opacity 0.12s, color 0.12s, background-color 0.12s;
  min-height: 22px;
  box-sizing: border-box;
}
.a-cpbtn:hover {
  opacity: 1;
  color: var(--color-accent);
  background: var(--hover);
}
.a-cpbtn.reply-action { gap: var(--space-1); font-size: var(--text-sm); opacity: 1; }
@container (max-width: 374px) {
  .a-msg-ft .reply-action :deep(svg) { display: none; }
  .a-msg-ft .reply-action { padding-inline: var(--space-1); margin-inline: 0; }
}
.a-cpbtn svg {
  display: block;
  flex: none;
}
/* Touch devices: always show the copy buttons (no hover to reveal them) and
   give the bubble-layout button a comfortable tap size. */
@media (hover: none) {
  .a-msg-ft {
    height: auto;
    margin-top: var(--chat-block-gap);
    opacity: 1;
    pointer-events: auto;
  }
  .a-cpbtn {
    font-size: var(--ui-font-size-sm);
    min-height: 32px;
    padding: 8px 10px;
    margin: -4px -6px;
  }
}
.a-msg .msg {
  font-size: var(--ui-font-size);
  line-height: 1.6;
  color: var(--color-text);
  font-weight: 500;
}
.a-msg .msg :deep(p) { margin: 0; }
.a-msg .msg :deep(p + p) { margin-top: 8px; }
/* ChatPane owns block spacing; child components own only their internal layout. */
.a-msg > .msg,
.a-msg > :deep(.think),
.a-msg > :deep(.tool-group),
.a-msg > :deep(.agent-card),
.a-msg > :deep(.agent-group),
.a-msg > :deep(.box),
.a-msg > :deep(.swarm-card),
.a-msg > :deep(.media-tool) {
  margin-top: var(--chat-block-gap);
}
.assistant-reply-separator {
  width: 100%;
  height: 2px;
  margin-top: var(--chat-section-gap);
  background: var(--color-line-strong);
}
.a-msg > .msg:first-child,
.a-msg > :deep(.think:first-child),
.a-msg > :deep(.tool-group:first-child),
.a-msg > :deep(.agent-card:first-child),
.a-msg > :deep(.agent-group:first-child),
.a-msg > :deep(.box:first-child),
.a-msg > :deep(.swarm-card:first-child),
.a-msg > :deep(.media-tool:first-child) {
  margin-top: 0;
}
.a-msg :deep(code) {
  font: .9em var(--font-mono);
  background: var(--color-surface-sunken);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-sm);
  padding: 1px 6px;
  color: var(--color-accent-hover);
}

/* ===================== Wide tables ===================== */
/* 760px corresponds to the pane's --read-max. Container-query conditions cannot
   reference CSS custom properties directly. */
@container (min-width: 760px) {
  .chat[data-table-layout="fit"] {
    /* A nested table can borrow the space outside the reading column while
       keeping the indentation of its own list or blockquote. */
    --chat-table-max: min(var(--p-table-max), 100% + 100cqi - var(--read-max));
  }

  /* markstream uses both content-visibility:auto and explicit contain:content
     in nested lists. Remove paint containment only on table ancestors so wide
     tables can escape the reading column, preserving layout containment. */
  .a-msg .msg :deep(.markstream-vue.markdown-renderer:has(.table-node-wrapper)) {
    content-visibility: visible;
    contain: layout;
  }

  /* Let a table grow naturally beyond the reading column, centred within the
     conversation pane. The first-stage overflow-x:auto continues to handle
     content wider than this wrapper. */
  .a-msg .msg :deep(.table-node-wrapper) {
    position: relative;
    left: 50%;
    width: max-content;
    min-width: 100%;
    max-width: min(
      var(--chat-table-max, var(--p-table-max)),
      calc(100cqi - var(--space-5) - var(--space-5))
    ) !important;
    transform: translateX(-50%);
  }
}

/* Unified attachment chips (files / images / videos) above the bubble text —
   the chip itself is AttachmentChip; this is only the row layout. */
.u-atts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

/* NOTE: Chat/bubble styles live in src/style.css (global). Scoped `.u-bub`
   rules here did NOT win the cascade, so they were moved to the global sheet. */

/* Sending placeholder */
.sending-placeholder {
  align-self: flex-start;
  padding: 10px 0;
}

/* Skill activation card (replaces raw <kimi-skill-loaded> XML) */
.skill-act {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.skill-act-head {
  font-size: var(--ui-font-size-sm);
  font-weight: 500;
  color: var(--color-accent-hover);
  display: flex;
  align-items: center;
  gap: 6px;
}
.skill-act-arrow {
  color: var(--color-accent);
  font-size: var(--text-base);
}
.skill-act-args {
  font-size: var(--text-base);
  color: var(--muted);
  padding-left: 17px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* Narrow-viewport font bump (+2px) */
@media (max-width: 640px) {
  .chat {
    box-sizing: border-box;
    width: 100%;
    padding: 14px max(12px, var(--safe-right)) 18px max(12px, var(--safe-left));
  }
  .u-bub {
    max-width: min(88%, calc(100vw - 52px));
  }
  .a-msg {
    width: 100%;
    max-width: 100%;
  }
  .u-bub .u-text,
  .a-msg .msg {
    font-size: var(--ui-font-size-xl);
  }
  .a-msg :deep(.md),
  .a-msg :deep(.markdown-renderer),
  .a-msg :deep(.code-block-container),
  .a-msg :deep(.diff-wrap),
  .a-msg :deep(pre) {
    max-width: 100%;
  }
  .a-msg :deep(.code-block-container pre),
  .a-msg :deep(.diff-pre) {
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }
  .a-msg :deep(.media-tool) {
    width: min(44vw, 160px);
  }
  .cd-label {
    min-width: 0;
    max-width: calc(100% - 48px);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .u-edit-confirm {
    flex-wrap: wrap;
    justify-content: flex-end;
    max-width: calc(100vw - 28px);
  }
  .ts {
    font-size: var(--ui-font-size-sm);
  }
  .chat-empty-text,
  .chat-loading-text {
    font-size: var(--ui-font-size-lg);
  }
  .cd-label,
  .cd-btn {
    font-size: var(--ui-font-size);
  }
}

/* Top sentinel for lazy-loading older messages */
.top-sentinel {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 0;
  min-height: 28px;
}
.top-sentinel-loading {
  opacity: 0.8;
}
.top-sentinel-btn {
  appearance: none;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--muted);
  font-size: var(--ui-font-size-sm);
  padding: 4px 12px;
  border-radius: 999px;
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease;
}
.top-sentinel-btn:hover {
  color: var(--fg);
  border-color: var(--fg);
}
.top-sentinel-text {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: var(--ui-font-size-sm);
}

.chat { background: transparent; }
.chat {
  gap: 0;
  padding: 22px 20px 26px;
}
.u-bub {
  background: var(--color-accent-soft);
  border-color: var(--color-accent-bd);
  border-radius: var(--radius-xl) var(--radius-xl) var(--radius-sm) var(--radius-xl);
  padding: 11px 15px;
  box-shadow: var(--shc);
}
.a-msg {
  max-width: 100%;
  width: 100%;
}

/* ---- Inline queue: pending user messages at the tail of the transcript ----
   Reuses .u-turn / .u-bub so the pending bubbles sit in the same right-aligned
   column as real user turns; the .q-bub modifier swaps in a lower-emphasis
   "not yet sent" treatment (surface fill + dashed border). */
.chat > .q-stack {
  margin-top: var(--chat-turn-gap);
}
.chat > .q-stack:first-child {
  margin-top: 0;
}
.q-stack {
  align-self: flex-end;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.q-head {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 0 6px;
  color: var(--color-text-faint);
  font-size: var(--ui-font-size-xs);
}
.q-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.q-title b {
  color: var(--color-accent-hover);
  font-weight: var(--weight-medium);
}
.q-hint {
  color: var(--color-text-faint);
}
.q-turn {
  position: relative;
}
.q-bub {
  display: flex;
  align-items: center;
  gap: 8px;
  width: fit-content;
  background: var(--color-surface-raised);
  border: 1px dashed var(--color-accent-bd);
  padding: 8px 8px 8px 6px;
  transition: border-color 0.12s ease, background 0.12s ease;
}
.q-bub:hover {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}
.q-grip {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 2px;
  color: var(--color-text-faint);
  cursor: grab;
  opacity: 0.7;
}
.q-grip:hover {
  opacity: 1;
}
.q-grip:active {
  cursor: grabbing;
}
.q-body {
  flex: 1;
  min-width: 0;
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  font: inherit;
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
  opacity: 0.82;
}
.q-bub:hover .q-body {
  opacity: 1;
}
.q-body:disabled {
  cursor: default;
}
.q-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.q-text-placeholder {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-text-muted);
}
.q-imgs {
  display: flex;
  gap: 4px;
  flex: none;
}
.q-img {
  width: 28px;
  height: 28px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-line);
}
.q-file {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-line);
  color: var(--color-text-muted);
  font-size: calc(var(--ui-font-size) - 3px);
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.q-tag {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  font-size: var(--ui-font-size-xs);
  font-weight: var(--weight-medium);
  line-height: 1.4;
  white-space: nowrap;
}
.q-tag-next {
  color: var(--color-accent-hover);
  background: var(--color-accent-soft);
  border: 1px solid var(--color-accent-bd);
}
.q-tag-idx {
  color: var(--color-text-faint);
  background: var(--color-surface-sunken);
  border: 1px solid var(--color-line);
}
.q-rm {
  flex: none;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--color-text-faint);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s ease, background 0.12s ease, color 0.12s ease;
}
.q-bub:hover .q-rm,
.q-bub:focus-within .q-rm,
.q-rm:focus-visible {
  opacity: 1;
}
.q-rm:hover {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}
/* Drag reorder: dim the row being dragged, show an insertion line on the target. */
.q-turn.q-dragging .q-bub {
  opacity: 0.45;
}
.q-turn.drop-before::before,
.q-turn.drop-after::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--color-accent);
  border-radius: var(--radius-full);
  z-index: 1;
}
.q-turn.drop-before::before {
  top: -5px;
}
.q-turn.drop-after::after {
  bottom: -5px;
}

</style>
