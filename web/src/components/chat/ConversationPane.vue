<!-- apps/kimi-web/src/components/chat/ConversationPane.vue -->
<script setup lang="ts">
import { threadReading, saveReadingBookmark } from './readingBookmark';
import { useMessageJumps } from './messageJumps';
import MessageJumpStatus from './MessageJumpStatus.vue';
import type { MessageAccess } from '../../focus/messageAccess';
import { provideReplyNavigation } from './replyNavigation';
import ReplyOutline from './ReplyOutline.vue';
import { toolGroupFor, canScrollVertically, captureTranscriptScrollAnchor, restoreTranscriptScrollAnchor, type TranscriptScrollAnchor } from './transcriptScrollAnchor';
import type { SummaryExportRequest } from '../../types';
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch, type ComponentPublicInstance } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ActivationBadges, AppGoal, AppModel, AppSkill, ApprovalBlock, ChatTurn, ComposerCapabilities, ConversationStatus, FilePreviewRequest, PermissionMode, QueuedPromptView, QuestionResponse, SessionActionCapabilities, TaskItem, ThinkingLevel, TodoView, ToolCall, ToolMedia, TurnAttachment, UIQuestion, WorkspaceView } from '../../types';
import type { FileItem } from './MentionMenu.vue';
import { useAttachmentUpload } from '../../composables/useAttachmentUpload';
import ChatPane from './ChatPane.vue';
import ChatHeader from './ChatHeader.vue';
import Composer from './Composer.vue';
import type { ComposerSubmission } from './composerSubmission';
import type { ComposerSendShortcut } from './composerSendShortcut';
import ChatDock from './ChatDock.vue';
import ConversationToc, { type ConversationTocItem } from './ConversationToc.vue';
import ResizeHandle from '../ResizeHandle.vue';
import Icon from '../ui/Icon.vue';
import IconButton from '../ui/IconButton.vue';
import Spinner from '../ui/Spinner.vue';
import Tooltip from '../ui/Tooltip.vue';
import { getVisibleWorkspaces } from '../../lib/workspacePicker';
import { useComposerLayout } from './useComposerLayout';
import { safeRemove, STORAGE_KEYS } from '../../lib/storage';
import { createConversationFollowFrame, type ConversationFollowMode } from '../../focus/conversationFollowFrame';
import { MAX_TAIL_FILL_READS } from '../../focus/transcriptPageWindow';
import {
  centeredPromptScrollTop,
  createPromptNavigationIntent,
  type PromptNavigationActivity,
} from '../../focus/promptNavigationIntent';

const { t } = useI18n();

const props = withDefaults(defineProps<{
  turns: ChatTurn[];
  messageAccess?: MessageAccess;
  sessionId?: string;
  threadBookmarks?: boolean;
  /** Draft/attachment scope for the composer. It may differ from sessionId
   *  while composing a new thread in a workspace. */
  composerSessionId?: string;
  /** Whether composerSessionId is backed by a confirmed writer-scope receipt.
   *  False keeps the one Composer/attachment owner mounted, but withholds all
   *  editing, upload, submit, and draft/attachment handoff paths. */
  composerReady?: boolean;
  historyEditAvailable?: boolean;
  approvals?: { approvalId: string; block: ApprovalBlock; agentName?: string }[];
  gitInfo?: { branch: string; ahead: number; behind: number } | null;
  tasks: TaskItem[];
  /** Model-maintained todo list (TodoList tool) — shown as a floating card. */
  todos?: TodoView[];
  goal?: AppGoal | null;
  activationBadges?: ActivationBadges;
  status: ConversationStatus;
  thinking?: ThinkingLevel;
  planMode?: boolean;
  swarmMode?: boolean;
  goalMode?: boolean;
  questions?: UIQuestion[];
  /** Question ids with an in-flight respond/dismiss (drives the card loading
   *  state). Keyed by questionId with the action kind. */
  pendingQuestionActions?: Record<string, 'answer' | 'dismiss'>;
  /** Approval ids with an in-flight respond (drives the card loading state). */
  pendingApprovalActions?: Record<string, true>;
  /** Whether the current frontend still has a live delivery path to answer a
   * pending approval or question. */
  interactionEnabled?: boolean;
  /** Session busy (any agent, incl. background work) — Stop/Escape affordances. */
  running?: boolean;
  /** Whether this frontend is attached to the exact current turn and may request Stop. */
  interruptEnabled?: boolean;
  /** MAIN agent turn in flight — the conversation's streaming state (streaming
   *  reveal, turn-end scroll settle). Background-only work does NOT set this. */
  turnActive?: boolean;
  queued?: QueuedPromptView[];
  searchFiles?: (q: string) => Promise<FileItem[]>;
  uploadImage?: (file: Blob, name?: string) => Promise<{ fileId: string; name: string; mediaType: string } | null>;
  downloadFile?: (fileId: string) => Promise<Blob>;
  /** Git changed files (only used for the header diff counter dot). */
  changes?: { path: string; status: string }[];
  /** Cache-buster that remounts the chat pane when the active session changes. */
  fileReloadKey?: string | number;
  /** The main conversation has an unfinished prompt (submitted or a main turn
   *  in flight) — the working moon. */
  working?: boolean;
  /** True while the empty-composer first prompt is being created + submitted.
   *  Drives the empty-session "starting conversation…" loading state. */
  starting?: boolean;
  /** A new-thread create was dispatched, but its external effect is unknown. */
  draftCreateOutcomeUnknown?: boolean;
  fastMoon?: boolean;
  /** Width-driven narrow shell; this is not a device-type signal. */
  narrowViewport?: boolean;
  /** Browser-local keyboard chord that submits the Composer. */
  composerSendShortcut?: ComposerSendShortcut;
  /** Page-level reading mode hides shell chrome while keeping transcript owners mounted. */
  readingMode?: boolean;
  /** Whether this selected conversation can enter page-level reading mode, including while loading. */
  readingModeEnabled?: boolean;
  /** True while switching sessions and the turns array is not yet loaded. */
  sessionLoading?: boolean;
  transcriptError?: string;
  hasNewerMessages?: boolean;
  continuousTranscript?: boolean;
  savedTranscript?: boolean;
  localReadOnly?: boolean;
  updateTranscriptViewport?: (anchorId: string | null, following: boolean) => void;
  loadNewerMessages?: () => Promise<boolean>;
  /** Live compaction state of the active session (non-null while running). */
  compaction?: { status: 'running' } | null;
  /** Whether there are older messages available to load when scrolling up. */
  hasMoreMessages?: boolean;
  /** True while older messages are being fetched (scroll-up lazy load). */
  loadingMore?: boolean;
  /** True when the last older-message fetch failed; blocks sentinel auto-retry. */
  loadingMoreError?: boolean;
  /** Callback to fetch the next older page of messages. */
  loadOlderMessages?: (sessionId: string, tailContext?: AbortSignal) => Promise<boolean>;
  /** Leave a replacement history page before scrolling to the live tail. */
  returnToLiveTail?: (intent?: AbortSignal) => Promise<boolean>;
  /** Current cursor authority for filling a host-selected instance's live tail. */
  tailContext?: AbortController | null;
  tailFilled?: () => void;
  measureTail?: (anchor: string | null, filled: boolean, gap: number) => boolean;
  finishLatest?: (intent: AbortSignal) => void;
  loadToolMembers?: (turn: ChatTurn, signal: AbortSignal) => Promise<boolean>;
  cancelTailContext?: () => void;
  /** Available models for the quick-switch dropdown in the composer toolbar. */
  models?: AppModel[];
  /** Product-owned notice shown beside model/effort controls. */
  composerModelSettingsHint?: string;
  /** Starred model ids shown at the top of the composer's quick-switch dropdown. */
  starredIds?: string[];
  /** Session skills shown in the composer `/` menu. */
  skills?: AppSkill[];
  /** Workspace name shown in the empty-session hint above the centred composer. */
  workspaceName?: string;
  /** Absolute workspace root path. */
  workspaceRoot?: string;
  /** Git diff line stats for the header diff counter (mirrors kimi-cli/web). */
  gitDiffStats?: { totalAdditions: number; totalDeletions: number } | null;
  /** Workspaces for the empty-composer picker (start a conversation elsewhere). */
  workspaces?: WorkspaceView[];
  /** Active workspace id, to highlight the current entry in the picker. */
  activeWorkspaceId?: string | null;
  /** Active session title, shown in the chat header. */
  sessionTitle?: string;
  /** GitHub PR for the current branch, when known (shown in the chat header). */
  pr?: { number: number; state: string; url: string } | null;
  /** Enable the Prompt history button and dialog. */
  conversationToc?: boolean;
  conversationTocHost?: HTMLElement | null;
  /** Externally owned conversation outline. When omitted, derive the outline
   *  from the detail turns currently rendered in this pane. */
  conversationTocItems?: ConversationTocItem[];
  /** Whether the external outline reached its explicit item limit. */
  conversationTocTruncated?: boolean;
  conversationTocHasMore?: boolean;
  conversationTocLoadingMore?: boolean;
  loadMoreConversationToc?: () => Promise<void>;
  setConversationTocVisible?: (visible: boolean) => void;
  /** Resolve one outline target that is outside the current detail window.
   *  The resolver owns loading/replacing data; this pane only retries its DOM
   *  anchor after the resulting Vue render. */
  resolveConversationTocTarget?: (turnId: string) => Promise<boolean>;
  /** Cancel an in-flight outline target read so its late page cannot install. */
  cancelConversationTocTarget?: () => void;
  /** True while the bounded full-detail history page replaces the live tail. */
  viewingHistory?: boolean;
  /** Keep the search entry visible for any selected thread in this document. */
  conversationSearchVisible?: boolean;
  composerCapabilities?: Partial<ComposerCapabilities>;
  deferSubmitClear?: boolean;
  sessionActions?: boolean;
  sessionActionCapabilities?: Partial<SessionActionCapabilities>;
  threadDataExportAvailable?: boolean;
  allowWorkspaceCreate?: boolean;
  toolDiffPanel?: boolean;
  toolDetailAvailable?: boolean;
  toolDetailTarget?: ToolCall | null;
}>(), {
  composerReady: true,
  readingMode: false,
  readingModeEnabled: false,
});

const emit = defineEmits<{
  openFullContent: [turn: ChatTurn];
  retryTranscript: [];
  submit: [payload: ComposerSubmission];
  approval: [approvalId: string, response: { decision: 'approved' | 'rejected' | 'cancelled'; scope?: 'session'; feedback?: string }];
  cancelTask: [taskId: string];
  answer: [questionId: string, response: QuestionResponse];
  dismiss: [questionId: string];
  command: [cmd: string];
  interrupt: [];
  unqueue: [index: number];
  editQueued: [index: number];
  reorderQueue: [payload: { from: number; to: number }];
  setPermission: [mode: PermissionMode];
  setThinking: [level: ThinkingLevel];
  togglePlan: [];
  toggleSwarm: [];
  toggleGoal: [];
  createGoal: [objective: string];
  controlGoal: [action: 'pause' | 'resume' | 'cancel'];
  compact: [];
  pickModel: [];
  selectModel: [modelId: string];
  openFile: [target: FilePreviewRequest];
  openMedia: [media: ToolMedia];
  openThinking: [target: { turnId: string; blockIndex: number }];
  openCompaction: [target: { turnId: string }];
  openAgent: [toolCallId: string];
  openToolDiff: [tool: ToolCall];
  searchConversation: [];
  /** Chat header / files pane: focus the diff detail layer and refresh git status. */
  openChanges: [];
  refreshGitStatus: [];
  editPrompt: [target: { turn_id: string; item_id: string }];
  /** Empty-composer workspace picker: start a new conversation elsewhere. */
  selectWorkspace: [workspaceId: string];
  /** Empty-composer workspace picker: create a new workspace. */
  addWorkspace: [];
  /** Chat header: open the GitHub PR in a new tab. */
  openPr: [url: string];
  /** Chat header / session row: rename current session. */
  renameSession: [id: string, title: string];
  /** Chat header / session row: fork current session. */
  forkSession: [id: string];
  /** Chat header / session row: archive current session. */
  archiveSession: [id: string];
  /** Chat header: export current session. */
  exportSession: [request: SummaryExportRequest];
  /** Chat header: export every stored item in the current thread. */
  exportThreadData: [id: string];
  reviewSession: [id: string];
  goalSession: [id: string];
  enterReadingMode: [];
  exitReadingMode: [];
  mobileEditorExpandedChange: [expanded: boolean];
}>();

// One attachment owner spans both mutually exclusive Composer render sites.
// Empty -> docked transitions replace the visual Composer instance but never
// replace its pending-session map or upload completion callbacks.
const attachmentUpload = useAttachmentUpload({
  // Keep the controller mounted so its per-scope attachment map survives a
  // navigation round trip, while making every document-level paste/drop path
  // observe the same confirmed-scope gate as the visible Composer.
  uploadImage: () => props.composerReady ? props.uploadImage : undefined,
  downloadFile: () => props.downloadFile,
  sessionId: () => props.composerSessionId ?? props.sessionId,
});

watch(
  () => props.composerSessionId ?? props.sessionId ?? '',
  (sessionId) => attachmentUpload.adoptSessionGeneration(sessionId),
  { immediate: true },
);

// Empty-composer workspace picker.
const wsPickOpen = ref(false);
const wsPickExpanded = ref(false);

const activeWorkspaceLabel = computed(() => {
  const w = props.workspaces?.find((ws) => ws.id === props.activeWorkspaceId);
  return w?.name || props.workspaceName || props.status.cwd;
});

const showTargetlessComposer = computed(() => (
  !props.sessionId
  && props.turns.length === 0
  && !props.sessionLoading
));

// File drag/paste is document-scoped in the shared attachment owner. Reveal at
// drag entry or when a new item is added, but not when an in-flight upload merely
// settles and keeps the same item count.
watch(attachmentUpload.isDragOver, (dragging) => {
  if (dragging && props.readingMode) emit('exitReadingMode');
});
watch(() => attachmentUpload.attachments.value.length, (count, previous) => {
  if (count > previous && props.readingMode) emit('exitReadingMode');
});

const showDraftWorkspaceHint = computed(() => (
  !props.sessionId
  && props.composerReady
  && !props.starting
  && !props.draftCreateOutcomeUnknown
  && !!props.status.cwd
));

const hasWorkspaces = computed(() => (props.workspaces?.length ?? 0) > 0);

const visibleWorkspaces = computed(() =>
  getVisibleWorkspaces(props.workspaces ?? [], props.activeWorkspaceId, wsPickExpanded.value),
);

const hiddenWorkspaceCount = computed(
  () => (props.workspaces?.length ?? 0) - visibleWorkspaces.value.length,
);

// Collapse the expanded list when the dropdown closes so it doesn't stay open
// the next time the user opens the menu.
watch(wsPickOpen, (open) => {
  if (!open) wsPickExpanded.value = false;
});

function pickWorkspace(id: string): void {
  wsPickOpen.value = false;
  if (id !== props.activeWorkspaceId) emit('selectWorkspace', id);
}

// The align toggle was removed with its UI (6e50cb7) — reading layout is
// always centered now. Drop the old persisted preference so users who once
// picked 'left' aren't frozen on it with no way back.
safeRemove(STORAGE_KEYS.contentAlign);

const conversationTocRef = ref<InstanceType<typeof ConversationToc> | null>(null);
const emptyComposerRef = ref<ComposerHandle | null>(null);
const dockedComposerRef = ref<ComposerHandle | null>(null);
const goalExpandSignal = ref(0);

/** Load text (and any attachments) into whichever composer is currently mounted
    (docked vs the empty-session composer). Used when loading a draft, and by
    the queue when a pending prompt is loaded for edit.
    Returns false when no composer is actually able to receive the content (e.g.
    the dock is showing a pending question/approval and the composer is hidden),
    so the caller can avoid dropping the prompt. */
function loadComposerForEdit(
  value: string,
  attachments?: TurnAttachment[],
): boolean {
  // Loading a queued/historical draft also hands attachments to the active
  // scope, so it must not target an optimistic navigation selection.
  if (!props.composerReady) return false;
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer) return false;
  // ChatDock returns false while a question/approval owns the visible input
  // surface. A user-hidden Composer remains available and reveals itself first;
  // the empty composer's loadForEdit returns void (treat as success).
  const ok = composer.loadForEdit(value);
  if (ok === false) return false;
  attachmentUpload.loadAttachments(attachments ?? []);
  return true;
}

/**
 * Restore one fenced submission only into the exact current scope, and only
 * while that Composer is still empty. This keeps A -> B -> A navigation from
 * overwriting a newer A draft or attachment selection.
 */
function loadComposerRecovery(
  targetComposerSessionId: string,
  value: string,
  attachments?: TurnAttachment[],
): boolean {
  const currentSessionId = props.composerSessionId ?? props.sessionId ?? '';
  if (!props.composerReady || !targetComposerSessionId
    || currentSessionId !== targetComposerSessionId) return false;
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer) return false;
  if (composer.loadRecovery(value) !== true) return false;
  attachmentUpload.loadAttachments(attachments ?? []);
  return true;
}

function focusGoal(): void {
  goalExpandSignal.value++;
}

const bashTasks = computed(() => props.tasks.filter((t) => t.kind !== 'subagent'));
// The dock lists only BACKGROUND subagents. Foreground subagents render inline
// in the message flow as the `Agent` tool card, so showing them here too would
// duplicate them (and foreground ones can't be cancelled from the dock anyway).
const subagentTasks = computed(() =>
  props.tasks.filter((t) => t.kind === 'subagent' && t.runInBackground),
);
const bashRunning = computed(() => bashTasks.value.filter((t) => t.state === 'run').length);
const subagentRunning = computed(() => subagentTasks.value.filter((t) => t.state === 'run').length);

// Let AgentTool cards know whether their spawning tool-call has a matching live
// or background subagent task, so the "Open detail" button can be hidden when
// the task is gone (e.g. a completed foreground subagent after a page refresh).
function resolveAgentTaskId(toolCallId: string): string | undefined {
  const tasks = props.tasks;
  const task =
    tasks.find((tk) => tk.id === toolCallId) ?? tasks.find((tk) => tk.parentToolCallId === toolCallId);
  if (task) return task.id;
  // A subagent task synthesized from a text delta (client subscribed after the
  // spawn, so the lifecycle parentToolCallId was missed) has no parentToolCallId.
  // When exactly one such unmapped subagent task exists, attribute it to this
  // Agent tool call so the Open-detail button stays reachable.
  const unmapped = tasks.filter((tk) => tk.kind === 'subagent' && !tk.parentToolCallId);
  if (unmapped.length === 1) return unmapped[0]!.id;
  return undefined;
}
provide('resolveAgentTaskId', resolveAgentTaskId);
provide('pinScroll', pinScrollFor);
const todoDoneCount = computed(() => (props.todos ?? []).filter((td) => td.status === 'done').length);
const hasDockWork = computed(() =>
  bashTasks.value.length > 0 ||
  subagentTasks.value.length > 0 ||
  (props.todos?.length ?? 0) > 0 ||
  (props.queued?.length ?? 0) > 0,
);
const dockPanel = ref<'bash' | 'subagent' | 'todos' | null>(null);
const changesCount = computed(() => (props.gitInfo ? props.changes?.length ?? 0 : 0));

function toggleDockPanel(panel: 'bash' | 'subagent' | 'todos'): void {
  dockPanel.value = dockPanel.value === panel ? null : panel;
}

function closeDockPanel(): void {
  dockPanel.value = null;
}

watch(hasDockWork, (hasWork) => {
  if (!hasWork) closeDockPanel();
});
watch(() => props.readingMode, (reading) => {
  latestReturn?.abort();
  // A rebuilt instance can restore its saved mode after its head has arrived.
  // Measure that layout with the same return budget.
  scheduleTailMeasure();
  if (reading) closeDockPanel();
});

function tocTitle(turn: ChatTurn): string {
  if (turn.role === 'compaction') return t('conversation.compactedPlain');
  if (turn.role === 'user') {
    if (turn.skillActivation) return `/${turn.skillActivation.name}`;
    if (turn.pluginCommand) return `/${turn.pluginCommand.pluginId}:${turn.pluginCommand.commandName}`;
    const text = turn.text.trim().replaceAll(/\s+/g, ' ');
    return text.length > 0 ? text : 'user';
  }
  const text = (turn.text || turn.thinking || '').trim().replaceAll(/\s+/g, ' ');
  if (text.length > 0) return text;
  if ((turn.tools?.length ?? 0) > 0) return `${turn.tools!.length} tools`;
  return 'kimi';
}

// The TOC is keyed by user query: one entry per user turn, not per turn/block.
const localConversationTocItems = computed<ConversationTocItem[]>(() =>
  props.turns
    .filter((turn) => turn.role === 'user' && !turn.injectedPrompt)
    .map((turn, index) => ({
      id: turn.id,
      role: turn.role,
      no: index + 1,
      title: tocTitle(turn),
    })),
);
const displayedConversationTocItems = computed(
  () => props.conversationTocItems ?? localConversationTocItems.value,
);

function getActivePromptId(): string | null {
  const pane = panesRef.value;
  if (!pane) return null;
  const ids = new Set(displayedConversationTocItems.value.map(item => item.id));
  const atBottom = distanceFromBottom() <= BOTTOM_THRESHOLD;
  const bounds = pane.getBoundingClientRect();
  const middle = bounds.top + bounds.height / 2;
  let first: string | null = null;
  let current: string | null = null;
  for (const anchor of pane.querySelectorAll<HTMLElement>('.turn-anchor[data-turn-id]')) {
    const id = anchor.dataset.promptId ?? (anchor.dataset.rawTurnId ? `${anchor.dataset.rawTurnId}:user` : anchor.dataset.turnId);
    if (!id || !ids.has(id)) continue;
    first ??= id;
    if (atBottom || anchor.getBoundingClientRect().top <= middle) current = id;
  }
  return current ?? first;
}

// The first pending question (if any)
const pendingQuestion = computed<UIQuestion | undefined>(() =>
  props.questions && props.questions.length > 0 ? props.questions[0] : undefined,
);

// Action kind currently in flight for the visible question card, if any. Drives
// the submit/dismiss loading state and disables the buttons while the daemon
// processes the response.
const questionBusyKind = computed<'answer' | 'dismiss' | undefined>(() => {
  const q = pendingQuestion.value;
  if (!q) return undefined;
  return props.pendingQuestionActions?.[q.questionId];
});

// The first pending approval (if any). Rendered in the SAME bottom-dock slot as
// the question (replacing the composer) so both "agent is blocked on you"
// prompts live in one consistent place instead of approvals scrolling away at
// the end of the transcript while questions stay pinned.
const pendingApproval = computed(() =>
  props.approvals && props.approvals.length > 0 ? props.approvals[0] : undefined,
);

// True while the visible approval card has a respond in flight. Drives the
// action buttons' loading/disabled state and blocks duplicate decisions.
const approvalBusy = computed<boolean>(() => {
  const a = pendingApproval.value;
  if (!a) return false;
  return !!props.pendingApprovalActions?.[a.approvalId];
});

const editorTranscriptHeight = ref(0);
const composerHasDraft = ref(false);
const {
  composerSurfaceMode, setComposerSurfaceMode, mobileEditorExpanded,
  allowReadingSwitch, editFromReading, backFromEditor,
  conversationWidth, minEditorWidth, defaultEditorWidth, preferredEditorWidth,
  canDockRight, sideEditor, maxEditorWidth, sideWidth, toggleEditorPosition,
} = useComposerLayout(props, computed(() => !!pendingQuestion.value || !!pendingApproval.value), emit);

const showReadingInterrupt = computed(() => (
  (props.running || props.starting || props.interruptEnabled)
  && props.composerCapabilities?.interrupt !== false
));

function handleComposerDraftState(hasDraft: boolean): void {
  composerHasDraft.value = hasDraft;
}

// ---------------------------------------------------------------------------
// Auto-scroll: "following" state machine + "new messages" pill
// ---------------------------------------------------------------------------

const panesRef = ref<HTMLElement | null>(null);
const following = ref(true);
const replyTopInset = () => props.readingMode ? 8 : 54;
const jumps = useMessageJumps(props, {
  pane: () => panesRef.value, top: replyTopInset, land: beginLanding,
  claim: () => {
    claimOrdinaryScrollAuthority();
    if (mobileEditorExpanded.value) setComposerSurfaceMode('compact');
    props.cancelTailContext?.();
    historyAutoLoadArmed.value = false;
    abandonScrollbarDrag();
  },
});
const replyNavigation = provideReplyNavigation(panesRef, following, replyTopInset, async (id, target) => {
  const fence = claimOrdinaryScrollAuthority();
  props.cancelTailContext?.();
  abandonScrollbarDrag();
  historyAutoLoadArmed.value = false;
  await nextTick(); // let the closing dialog restore focus first
  const pane = fence.pane;
  if (!pane || !scrollWriteFenceIsCurrent(fence)) return;
  const inset = replyTopInset();
  const anchor: TranscriptScrollAnchor = { id, offset: inset, scrollTop: pane.scrollTop };
  if (target === 'start') {
    const row = findTurnTarget(pane, id);
    const body = row?.querySelector('[data-reply-body], .u-bub') ?? (row?.matches('.u-bub') ? row : null);
    if (!row || !body) return;
    const top = body.getBoundingClientRect().top;
    // Keep following if the entire reply is already in view at the live tail.
    if (following.value && distanceFromBottom() <= 1 && top >= pane.getBoundingClientRect().top + inset) return;
    anchor.offset -= top - row.getBoundingClientRect().top;
  } else if (typeof target === 'number' && !replyNavigation.hasOutline(id)) return;
  if (typeof target === 'number') {
    anchor.node = target;
    anchor.nodeOffset = inset;
  }
  beginLanding(pane, anchor, target === 'end');
});
const chatLayout = ref<HTMLElement | null>(null);
const dockRef = ref<HTMLElement | null>(null);
const panesScrollbarWidth = ref(0);
const dockHeight = ref(0);
const chatDockStyle = computed(() => ({
  '--panes-scrollbar-width': `${sideEditor.value ? 0 : panesScrollbarWidth.value}px`,
}));
type ComposerHandle = {
  loadForEdit: (value: string) => boolean | void;
  loadRecovery: (value: string) => boolean;
  focus: () => void;
};
type RefArg = Element | (ComponentPublicInstance & Partial<ComposerHandle>) | null;

function toHtmlEl(el: RefArg): HTMLElement | null {
  if (el instanceof HTMLElement) return el;
  if (el && '$el' in el && el.$el instanceof HTMLElement) return el.$el;
  return null;
}

function updatePanesScrollbarWidth(): void {
  const el = panesRef.value;
  panesScrollbarWidth.value = el ? Math.max(0, el.offsetWidth - el.clientWidth) : 0;
  conversationWidth.value = chatLayout.value?.clientWidth ?? 0;
  dockHeight.value = sideEditor.value ? 0 : dockRef.value?.offsetHeight ?? 0;
}

function bindChatPane(el: RefArg): void {
  const node = toHtmlEl(el);
  panesRef.value = node;
  if (node) rebindScrollObservers();
}

function bindChatDock(el: RefArg): void {
  const node = toHtmlEl(el);
  dockRef.value = node ?? null;
  if (
    el &&
    'loadForEdit' in el && typeof el.loadForEdit === 'function' &&
    'loadRecovery' in el && typeof el.loadRecovery === 'function' &&
    'focus' in el && typeof el.focus === 'function'
  ) {
    dockedComposerRef.value = {
      loadForEdit: el.loadForEdit.bind(el),
      loadRecovery: el.loadRecovery.bind(el),
      focus: el.focus.bind(el),
    };
  } else {
    dockedComposerRef.value = null;
  }
  ensureDockObserved();
}

// Silence noUnusedLocals: both are used as :ref callbacks in the template.
void bindChatPane;
void bindChatDock;

const showPill = ref(false);
// Automatic page loads require an explicit user direction.
// `following=false` also describes Prompt/search navigation and therefore
// cannot safely authorize the top sentinel by itself.
const historyAutoLoadDirection = ref<'older' | 'newer' | null>(null);
const historyLoadingDirection = ref<'older' | 'newer' | null>(null);
const historyAutoLoadArmed = computed({
  get: () => historyAutoLoadDirection.value === 'older',
  set: (value: boolean) => { historyAutoLoadDirection.value = value ? 'older' : null; },
});
const newerAutoLoadArmed = computed(() => historyAutoLoadDirection.value === 'newer');
let transcriptAnchor: TranscriptScrollAnchor | null = null;
function currentTranscriptAnchor(pane: HTMLElement): TranscriptScrollAnchor | null {
  // A correction's own scroll event must not select newly inserted content
  // above the reader's anchor before its delayed measurements have settled.
  return transcriptAnchor?.scrollTop === pane.scrollTop
    ? transcriptAnchor : captureTranscriptScrollAnchor(pane);
}
function savedPosition() { return props.threadBookmarks && props.sessionId ? threadReading(props.sessionId)?.bookmark ?? null : null; }
let bookmark = savedPosition();
// During a cold landing the Markdown layout can grow after the first scroll
// hits its limit. Keep the requested offset until layout settles or input wins.
const landingAnchor = ref<(TranscriptScrollAnchor & { end?: boolean }) | null>(null);
let landingTimer: ReturnType<typeof setTimeout> | undefined;
let landingDeadline = 0;
let landingReady = false;
function finishLanding() {
  landingAnchor.value = null;
  const pane = panesRef.value;
  if (!pane) return;
  transcriptAnchor = captureTranscriptScrollAnchor(pane);
  reportTranscriptViewport();
  if (landingReady) checkpointReading();
}
function beginLanding(pane: HTMLElement, anchor: TranscriptScrollAnchor, end = false) {
  bookmark = null;
  following.value = false;
  landingAnchor.value = { ...anchor, end };
  landingDeadline = performance.now() + 8000;
  landBookmark(pane);
  reportTranscriptViewport();
}
function landBookmark(pane: HTMLElement): boolean {
  if (!landingAnchor.value) return false;
  const anchor = { ...landingAnchor.value };
  const matching = jumps.match.has(anchor.id);
  if (matching) {
    anchor.node = jumps.match.node(anchor.id, replyNavigation.chunks(anchor.id));
    anchor.nodeOffset = replyTopInset();
  }
  landingReady = restoreTranscriptScrollAnchor(pane, anchor, {
    preserveScrollMotion: false, landing: true, end: anchor.end,
  });
  if (matching && landingReady) {
    jumps.match.align(pane, anchor.id, findTurnTarget(pane, anchor.id), replyTopInset());
    anchor.scrollTop = pane.scrollTop;
  }
  transcriptAnchor = anchor;
  lastScrollTop = pane.scrollTop;
  showPill.value = distanceFromBottom() > BOTTOM_THRESHOLD;
  clearTimeout(landingTimer);
  // Layout/visibility observers drive subsequent passes, never a polling loop.
  const remaining = landingDeadline - performance.now();
  landingTimer = setTimeout(finishLanding, landingReady ? Math.min(600, remaining) : remaining);
  return true;
}
let savingBookmark: ReturnType<typeof setTimeout> | undefined;
function checkpointReading(): void {
  clearTimeout(savingBookmark);
  savingBookmark = undefined;
  const pane = panesRef.value;
  if (!props.threadBookmarks || !pane || (!props.composerSessionId && !props.savedTranscript) || !props.sessionId || !props.turns.length || props.sessionLoading || bookmark) return;
  // A reload can precede the settling timer. Never persist an estimated placeholder.
  if (landingAnchor.value && !landingReady) return;
  if (following.value && !props.hasNewerMessages) { saveReadingBookmark(props.sessionId, null); return; }
  const anchor = landingAnchor.value ? captureTranscriptScrollAnchor(pane) : currentTranscriptAnchor(pane);
  const row = anchor && props.turns.find(turn => turn.id === anchor.id);
  if (anchor && row) saveReadingBookmark(props.sessionId, { turn: row.rawTurnId ?? '', item: row.itemId ?? '', anchor });
}
watch(() => [props.composerSessionId, props.turns, props.sessionLoading] as const, async () => {
  if (!bookmark || (!props.composerSessionId && !props.savedTranscript) || props.sessionLoading || !props.turns.length) return;
  const saved = bookmark;
  bookmark = null;
  if (!props.turns.some(row => row.id === saved.anchor.id)) return;
  const fence = claimOrdinaryScrollAuthority();
  await nextTick();
  const pane = panesRef.value;
  if (!pane || !scrollWriteFenceIsCurrent(fence)) return;
  beginLanding(pane, saved.anchor);
}, { flush: 'post' });
function reportTranscriptViewport(): void {
  const pane = panesRef.value;
  if (!props.continuousTranscript || !pane) return;
  if (landingAnchor.value) {
    props.updateTranscriptViewport?.(landingAnchor.value.id, false);
    return;
  }
  const anchor = currentTranscriptAnchor(pane);
  transcriptAnchor = !following.value && !promptNavigation.ownsScroll() && !isPinned() ? anchor : null;
  props.updateTranscriptViewport?.(anchor?.id ?? null, following.value && !props.hasNewerMessages);
}
function armNewerHistory(): void {
  if (props.continuousTranscript && !props.loadingMore && !historyLoadInProgress.value) {
    historyAutoLoadDirection.value = 'newer';
  }
}
watch(following, reportTranscriptViewport, { flush: 'sync' });
watch(mobileEditorExpanded, async expanded => {
  if (expanded) cancelTailReturn();
  const pane = panesRef.value;
  if (expanded && pane && !showTargetlessComposer.value) {
    // Keep the hidden transcript at its current size so opening the editor or
    // keyboard cannot clamp its scroll position. Reuse the existing scroll owner.
    editorTranscriptHeight.value = pane.getBoundingClientRect().height;
    if (!following.value && !promptNavigation.ownsScroll()) transcriptAnchor = currentTranscriptAnchor(pane);
  }
  emit('mobileEditorExpandedChange', expanded);
  const fence = captureScrollWriteFence();
  await nextTick();
  if (!expanded && scrollWriteFenceIsCurrent(fence)) restoreReadingAnchor();
}, { flush: 'sync' });
watch(() => props.turns, async () => {
  const pane = panesRef.value;
  if (!props.continuousTranscript || !pane || promptNavigation.ownsScroll()
    || (following.value && !historyLoadInProgress.value)) return;
  const anchor = currentTranscriptAnchor(pane);
  const fence = captureScrollWriteFence();
  await nextTick();
  if (!anchor || !scrollWriteFenceIsCurrent(fence)) return;
  // A page can replace a group header during its click animation. Transfer
  // position keeping to the source-member anchor before the old pin can write.
  if (pinEl && !pinEl.isConnected) cancelScrollPin();
  transcriptAnchor = anchor;
  // This Vue DOM transaction can clamp scrollTop when it evicts an edge page.
  // That synchronous clamp is layout movement, not touch or inertial motion.
  restoreTranscriptScrollAnchor(pane, anchor, { preserveScrollMotion: false });
  lastScrollTop = pane.scrollTop;
  reportTranscriptViewport();
});
const promptNavigationActive = ref(false);
const promptNavigationResolving = ref(false);

/** Within this many pixels from the bottom counts as "at the bottom" —
    scrolling DOWN into this zone re-enables the follow. */
const BOTTOM_THRESHOLD = 80;
const USER_ACTION_FOLLOW_LOCK_MS = 1000;
let latestReturn: AbortController | null = null;
let measuringTail: AbortController | null = null;
let tailMeasureFrame = 0;

function cancelTailReturn(): void {
  latestReturn?.abort();
  props.cancelTailContext?.();
}

function distanceFromBottom(): number {
  const el = panesRef.value;
  if (!el) return 0;
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

let lastScrollTop = 0;
let lastFollowRange = 0;
let userActionFollowUntil = 0;
let lastSmoothScroll = 0;
let scrollbarDrag: {
  pointerId: number;
  startTop: number;
  lastTop: number;
} | null = null;
// While a smooth scroll is in flight, instant `scrollToBottom(false)` calls
// (e.g. from the streaming follow) are skipped so they don't cancel the
// animation — see scrollToBottom().
let smoothScrollUntil = 0;
const SMOOTH_SCROLL_GUARD_MS = 420;
let stableFollowRaf = 0;
let stableFollowToken = 0;
let scrollWriteGeneration = 0;

type ScrollWriteFence = {
  generation: number;
  sessionId: string | undefined;
  reloadKey: string | number | undefined;
  pane: HTMLElement | null;
};

function hasUserActionFollowLock(): boolean {
  return Date.now() < userActionFollowUntil;
}

function onPanesScroll(): void {
  replyNavigation.schedule();
  if (props.threadBookmarks && savingBookmark === undefined) savingBookmark = setTimeout(checkpointReading, 500);
  reportTranscriptViewport();
  const el = panesRef.value;
  if (!el) return;
  const top = el.scrollTop;

  if (landingAnchor.value) { lastScrollTop = top; return; }
  if (scrollbarDrag) {
    if (top < scrollbarDrag.lastTop - 1) {
      historyAutoLoadArmed.value = !props.loadingMore && !historyLoadInProgress.value;
      following.value = false;
      showPill.value = distanceFromBottom() > 1;
    } else if (top > scrollbarDrag.lastTop + 1) {
      historyAutoLoadArmed.value = false;
      armNewerHistory();
    }
    scrollbarDrag.lastTop = top;
  }

  // Native smooth scrolling emits ordinary scroll events. While a Prompt
  // transaction owns the viewport, those events may update the TOC highlight
  // but may never re-enable live-tail following, even near the bottom.
  if (promptNavigation.ownsScroll()) {
    lastScrollTop = top;
    return;
  }

  if (isPinned()) {
    lastScrollTop = top;
    return;
  }

  if (performance.now() - lastSmoothScroll < 100) {
    lastScrollTop = top;
    return;
  }

  const dist = distanceFromBottom();
  if (hasUserActionFollowLock()) {
    historyAutoLoadArmed.value = false;
    following.value = true;
    showPill.value = false;
    lastScrollTop = top;
    return;
  }
  if (top < lastScrollTop - 1 && dist > 1) {
    const restore = props.tailContext;
    // Remeasuring rows can briefly clamp scrollTop at any height, then restore
    // the old range before dispatching scroll. Input cancels queued follow
    // writes first. A pending layout frame also covers live head confirmation.
    const wasAtTail = Math.abs(lastScrollTop - lastFollowRange) <= 1;
    // Scroll can precede ResizeObserver. After successive width changes the
    // last follow frame may still describe a wider, shorter transcript.
    const layoutFollowPending = props.continuousTranscript
      && (el.clientWidth !== lastObservedClientWidth || (wasAtTail && ordinaryFollowFrame.pending));
    const restoringTail = restore && !restore.signal.aborted && ((top <= 1 && wasAtTail)
      || stableFollowRaf || Math.abs(el.scrollHeight - el.clientHeight - lastFollowRange) > 1);
    if (following.value && (layoutFollowPending || restoringTail)) {
      scheduleFollow();
    } else {
      following.value = false;
      showPill.value = true;
    }
  } else if (dist <= BOTTOM_THRESHOLD && top > lastScrollTop + 1 && !props.hasNewerMessages) {
    historyAutoLoadArmed.value = false;
    following.value = true;
    showPill.value = false;
  }
  lastScrollTop = top;
}

function onPanesScrollEnd(): void {
  // Browsers may run a long-distance native smooth scroll beyond the fallback
  // delay. A final event-driven pass prevents its old destination from winning.
  if (promptNavigation.notifyLayoutChange()) return;
  if (
    !historyLoadInProgress.value
    && (following.value || hasUserActionFollowLock())
  ) scheduleStableFollow(8);
}

function scrollToBottom(smooth = false): void {
  if (promptNavigation.ownsScroll()) return;
  const el = panesRef.value;
  abandonScrollbarDrag();
  historyAutoLoadArmed.value = false;
  following.value = true;
  showPill.value = false;
  if (!el) return;
  // A smooth scroll (e.g. right after sending a message) needs time to play;
  // skip instant jumps during the guard window so the streaming follow doesn't
  // immediately snap to the bottom and cancel the animation.
  if (!smooth && performance.now() < smoothScrollUntil) return;
  if (smooth && typeof el.scrollTo === 'function') {
    lastSmoothScroll = performance.now();
    smoothScrollUntil = performance.now() + SMOOTH_SCROLL_GUARD_MS;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  } else {
    el.scrollTop = el.scrollHeight;
  }
  lastFollowRange = el.scrollHeight - el.clientHeight;
  lastScrollTop = el.scrollTop;
}

async function handleReturnToLiveTail(): Promise<void> {
  const fence = claimOrdinaryScrollAuthority();
  const intent = new AbortController();
  latestReturn = intent;
  abandonScrollbarDrag();
  historyAutoLoadArmed.value = false;
  following.value = false;
  try {
    if (props.returnToLiveTail && !await props.returnToLiveTail(intent.signal)) return;
    await nextTick();
    if (intent.signal.aborted || !scrollWriteFenceIsCurrent(fence)) return;
    scrollToBottom(true);
    scheduleStableFollow(16);
    await fillShortTail(intent, fence);
    props.finishLatest?.(intent.signal);
  } finally {
    if (latestReturn === intent) latestReturn = null;
  }
}

let shortTail: { session: string; width: number; height: number; last?: string; length: number } | null = null;

async function fillShortTail(intent: AbortController, fence: ScrollWriteFence): Promise<void> {
  for (let i = 0; i <= MAX_TAIL_FILL_READS; i++) {
    if (!props.continuousTranscript || !props.sessionId || !props.loadOlderMessages) break;
    await new Promise<void>(resolve => raf(resolve));
    const pane = fence.pane;
    if (intent.signal.aborted || !scrollWriteFenceIsCurrent(fence) || !following.value || !pane
      || mobileEditorExpanded.value || props.hasNewerMessages || document.visibilityState === 'hidden'
      || !pane.clientHeight) break;
    // Measure the flow after all rows, activity and queued prompts, before normal bottom padding.
    const end = pane.querySelector('[data-transcript-end]');
    if (!end) break;
    const gap = pane.getBoundingClientRect().bottom - end.getBoundingClientRect().top;
    const full = pane.scrollHeight > pane.clientHeight + 1 || gap <= 32;
    const viewport = pane.getBoundingClientRect();
    const prose = new Set(props.turns.filter(turn => turn.text.trim()).map(turn => turn.id));
    const anchor = [...pane.querySelectorAll<HTMLElement>('.turn-anchor[data-turn-id]')].find(row => {
      const box = row.getBoundingClientRect();
      return box.height > 0 && box.bottom > viewport.top && box.top < viewport.bottom
        && prose.has(row.dataset.turnId ?? '');
    });
    const restoring = props.measureTail?.(anchor?.dataset.turnId ?? null, full, gap);
    if (full || (!restoring && gap < Math.max(96, pane.clientHeight * 0.2))) {
      // A remounted prefix can finish measuring after the initial follow
      // frames, with the browser still at its old (short) scroll range.
      if (!isPinned() && distanceFromBottom() > 1) scheduleStableFollow(8);
      if (shortTail?.session === props.sessionId && shortTail.width === pane.clientWidth
        && pane.clientHeight >= shortTail.height && (shortTail.last !== props.turns.at(-1)?.id
          || shortTail.length !== props.turns.at(-1)?.text.length)) {
        shortTail = null;
        props.tailFilled?.();
      }
      break;
    }
    if (!props.hasMoreMessages || i === MAX_TAIL_FILL_READS) break;
    shortTail ??= { session: props.sessionId, width: pane.clientWidth, height: pane.clientHeight, last: props.turns.at(-1)?.id, length: props.turns.at(-1)?.text.length ?? 0 };
    if (!await props.loadOlderMessages(props.sessionId, intent.signal)) break;
    await nextTick();
    if (intent.signal.aborted || !scrollWriteFenceIsCurrent(fence)) return;
    scrollToBottom(false);
    scheduleStableFollow(16);
  }
}

watch(() => props.sessionId, () => { shortTail = null; });
watch(() => props.turns, () => scheduleTailMeasure(), { flush: 'post' });

function scheduleTailMeasure(): void {
  const intent = props.tailContext;
  if (!intent || intent.signal.aborted || tailMeasureFrame || measuringTail === intent
    || document.visibilityState === 'hidden' || componentDisposed) return;
  const fence = captureScrollWriteFence();
  // Coalesce viewport changes for a frame. fillShortTail measures on the next
  // frame and after each installed page, using this return's remaining reads.
  tailMeasureFrame = raf(async () => {
    tailMeasureFrame = 0;
    if (intent !== props.tailContext || intent.signal.aborted || measuringTail === intent) return;
    measuringTail = intent;
    try { await fillShortTail(intent, fence); }
    finally { if (measuringTail === intent) measuringTail = null; }
  });
}

watch(() => props.tailContext, (intent, previous) => {
  previous?.abort();
  if (tailMeasureFrame) { cancelRaf(tailMeasureFrame); tailMeasureFrame = 0; }
  if (intent) scheduleTailMeasure();
}, { flush: 'post' });

async function handleLoadOlderMessages(source: 'sentinel' | 'button'): Promise<void> {
  // ChatPane receives props on Vue's next render. Re-check a sentinel event at
  // the effect owner so a callback queued with the previous `true` prop cannot
  // replace a page after Prompt navigation has already disarmed it. The button
  // remains an explicit, independent request.
  const authorized = source === 'button' || historyAutoLoadArmed.value;
  historyAutoLoadArmed.value = false;
  if (!authorized) return;
  const loadOlderMessages = props.loadOlderMessages;
  if (
    !props.sessionId ||
    !loadOlderMessages ||
    props.loadingMore ||
    historyLoadInProgress.value ||
    !props.hasMoreMessages
  ) {
    return;
  }
  const requestedSessionId = props.sessionId;

  // One explicit upward gesture authorizes at most one page request. The
  // user can gesture again (or use the visible button) after it settles.
  const fence = claimOrdinaryScrollAuthority();
  abandonScrollbarDrag();
  setHistoryLoadInProgress(requestedSessionId, true);
  historyLoadingDirection.value = 'older';
  try {
    // Disable native anchoring before installing a page. Continuous windows
    // use the visible-row anchor; legacy replacement pages land below.
    await nextTick();
    if (!scrollWriteFenceIsCurrent(fence)) return;
    const installed = await loadOlderMessages(requestedSessionId);
    await nextTick();

    // A newer Prompt, latest-message action, manual scroll, or session switch
    // owns any subsequent landing write.
    if (!scrollWriteFenceIsCurrent(fence)) return;
    if (!installed) return;

    const el2 = panesRef.value;
    if (!el2) return;

    // Continuous pages keep the visible-row anchor. Legacy replacement pages
    // still land at the bottom to preserve their reading direction.
    historyAutoLoadArmed.value = false;
    following.value = false;
    showPill.value = true;
    if (!props.continuousTranscript) el2.scrollTop = el2.scrollHeight;
    lastScrollTop = el2.scrollTop;
    reportTranscriptViewport();
  } finally {
    setHistoryLoadInProgress(requestedSessionId, false);
    historyLoadingDirection.value = null;
  }
}

async function handleLoadNewerMessages(source: 'sentinel' | 'button' = 'button'): Promise<void> {
  const authorized = source === 'button' || newerAutoLoadArmed.value;
  historyAutoLoadArmed.value = false;
  if (!authorized || !props.sessionId || !props.loadNewerMessages || props.loadingMore
    || historyLoadInProgress.value || !props.hasNewerMessages) return;
  const fence = claimOrdinaryScrollAuthority();
  const requestedSessionId = props.sessionId;
  following.value = false;
  setHistoryLoadInProgress(requestedSessionId, true);
  historyLoadingDirection.value = 'newer';
  try {
    await nextTick();
    if (!scrollWriteFenceIsCurrent(fence)) return;
    if (!await props.loadNewerMessages()) return;
    await nextTick();
    if (!scrollWriteFenceIsCurrent(fence)) return;
    if (!props.continuousTranscript && panesRef.value) panesRef.value.scrollTop = 0;
    reportTranscriptViewport();
  } finally {
    setHistoryLoadInProgress(requestedSessionId, false);
    historyLoadingDirection.value = null;
  }
}

function attrEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replaceAll(/["\\]/g, '\\$&');
}

function findTurnTarget(container: HTMLElement, turnId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `.turn-anchor[data-turn-id="${attrEscape(turnId)}"], .turn-anchor[data-prompt-id="${attrEscape(turnId)}"]`,
  ) ?? toolGroupFor(container, turnId) ?? null;
}

function openPromptHistory(): void {
  conversationTocRef.value?.openCompactDialog();
}

function currentLayoutKey(): string {
  const el = panesRef.value;
  if (!el) return 'none';
  const content = el.firstElementChild;
  const contentHeight = content instanceof HTMLElement ? content.offsetHeight : 0;
  const dockHeight = dockRef.value?.offsetHeight ?? 0;
  return `${el.scrollHeight}:${el.clientHeight}:${contentHeight}:${dockHeight}`;
}

function raf(cb: () => void): number {
  return (typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(cb)
    : setTimeout(cb, 16)) as unknown as number;
}

function cancelRaf(id: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
  else clearTimeout(id);
}

// Prompt navigation is one transaction: it owns page resolution, the render
// fence, the native smooth scroll, and bounded correction for late Markdown,
// image, tool-row, and streaming layout writes. A generation plus pane identity
// prevents every late resolver/timer/frame from reviving an older selection.
const PROMPT_ANCHOR_STABILIZE_MS = 8_000;
type PromptNavigationIdentity = {
  sessionId: string | undefined;
  reloadKey: string | number | undefined;
  pane: HTMLElement | null;
};

type PromptNavigationRestoreState = {
  following: boolean;
  showPill: boolean;
};

function currentPromptNavigationIdentity(): PromptNavigationIdentity {
  return {
    sessionId: props.sessionId,
    reloadKey: props.fileReloadKey,
    pane: panesRef.value,
  };
}

function samePromptNavigationIdentity(
  left: PromptNavigationIdentity,
  right: PromptNavigationIdentity,
): boolean {
  return left.sessionId === right.sessionId
    && left.reloadKey === right.reloadKey
    && left.pane === right.pane;
}

function correctPromptAnchorPosition(turnId: string, target: HTMLElement): boolean {
  const pane = panesRef.value;
  if (!pane) return false;
  if (
    !target.isConnected
    || findTurnTarget(pane, turnId) !== target
  ) {
    return false;
  }

  const paneRect = pane.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextTop = centeredPromptScrollTop({
    scrollTop: pane.scrollTop,
    scrollHeight: pane.scrollHeight,
    clientHeight: pane.clientHeight,
    paneTop: paneRect.top,
    targetTop: targetRect.top,
    targetHeight: targetRect.height,
  });
  if (Math.abs(nextTop - pane.scrollTop) > 1) pane.scrollTop = nextTop;
  lastScrollTop = pane.scrollTop;
  showPill.value = distanceFromBottom() > BOTTOM_THRESHOLD;
  return true;
}

function onPromptNavigationActivity(activity: PromptNavigationActivity): void {
  promptNavigationActive.value = activity.active;
  promptNavigationResolving.value = activity.resolving;
  if (!activity.active) return;
  if (mobileEditorExpanded.value) setComposerSurfaceMode('compact');
  abandonScrollbarDrag();
  historyAutoLoadArmed.value = false;
  following.value = false;
  showPill.value = distanceFromBottom() > BOTTOM_THRESHOLD;
}

function restorePromptNavigationFailure(state: PromptNavigationRestoreState): void {
  following.value = state.following;
  showPill.value = state.following
    ? false
    : state.showPill || distanceFromBottom() > BOTTOM_THRESHOLD;
  if (state.following) scheduleStableFollow();
}

const promptNavigation = createPromptNavigationIntent<
  string,
  HTMLElement,
  PromptNavigationIdentity,
  PromptNavigationRestoreState
>({
  getIdentity: currentPromptNavigationIdentity,
  sameIdentity: samePromptNavigationIdentity,
  captureRestoreState: () => ({
    following: following.value,
    showPill: showPill.value,
  }),
  restoreAfterFailure: restorePromptNavigationFailure,
  resolveTarget: async (turnId) => (
    props.resolveConversationTocTarget
      ? props.resolveConversationTocTarget(turnId)
      : true
  ),
  cancelTargetResolution: () => props.cancelConversationTocTarget?.(),
  flushRender: async () => { await nextTick(); },
  locateTarget: (turnId) => {
    const pane = panesRef.value;
    return pane ? findTurnTarget(pane, turnId) : null;
  },
  startSmoothScroll: (target) => {
    const pane = panesRef.value;
    if (!pane) return;
    lastSmoothScroll = performance.now();
    const paneRect = pane.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    pane.scrollTo({
      top: centeredPromptScrollTop({
        scrollTop: pane.scrollTop,
        scrollHeight: pane.scrollHeight,
        clientHeight: pane.clientHeight,
        paneTop: paneRect.top,
        targetTop: targetRect.top,
        targetHeight: targetRect.height,
      }),
      behavior: 'smooth',
    });
  },
  stopScrollWrites: stopPromptCompetingScrollWrites,
  correctAnchor: correctPromptAnchorPosition,
  onActivityChange: onPromptNavigationActivity,
  initialDelayMs: SMOOTH_SCROLL_GUARD_MS,
  lifetimeMs: PROMPT_ANCHOR_STABILIZE_MS,
  requestFrame: raf,
  cancelFrame: cancelRaf,
});

async function scrollToTurn(turnId: string): Promise<boolean> {
  historyAutoLoadArmed.value = false;
  return promptNavigation.navigate(turnId);
}

/** Scroll an already-installed history result without invoking Prompt lookup. */
async function scrollToRenderedTurn(turnId: string): Promise<boolean> {
  historyAutoLoadArmed.value = false;
  return promptNavigation.navigateRendered(turnId);
}

function handleConversationSearch(): void {
  props.cancelTailContext?.();
  claimOrdinaryScrollAuthority();
  historyAutoLoadArmed.value = false;
  emit('searchConversation');
}

// --- Scroll anchoring for expand/collapse interactions ----------------------
// Toggling a tool row/group grows or shrinks its body, which would otherwise move
// the viewport: a collapse near the bottom shrinks scrollHeight and lets the
// browser clamp scrollTop, and the auto-follow may snap to the tail. While the
// transition runs we pin the toggled row's viewport position and suppress the
// auto-follow, so the row stays put and only its body opens downward / collapses
// upward.
let pinUntil = 0;
let pinRaf = 0;
let pinEl: HTMLElement | null = null;
let pinTargetTop = 0;

function isPinned(): boolean {
  return performance.now() < pinUntil;
}

function cancelScrollPin(): void {
  pinUntil = 0;
  pinEl = null;
  if (pinRaf) cancelRaf(pinRaf);
  pinRaf = 0;
}

function pinScrollFor(el: HTMLElement, ms = 260): void {
  claimUserScrollAuthority();
  historyAutoLoadArmed.value = false;
  following.value = false;
  userActionFollowUntil = 0;
  const panes = panesRef.value;
  if (!panes) return;
  pinEl = el;
  pinTargetTop = el.getBoundingClientRect().top;
  pinUntil = performance.now() + ms;
  if (pinRaf) return;
  const tick = () => {
    pinRaf = 0;
    if (performance.now() >= pinUntil || !pinEl?.isConnected) {
      cancelScrollPin();
      return;
    }
    const delta = pinEl.getBoundingClientRect().top - pinTargetTop;
    if (delta) panes.scrollTop += delta;
    pinRaf = raf(tick);
  };
  pinRaf = raf(tick);
}

function scheduleStableFollow(maxFrames = 36): void {
  if (historyLoadInProgress.value || promptNavigation.ownsScroll()) return;
  if (!following.value && !hasUserActionFollowLock()) return;
  const token = ++stableFollowToken;
  let lastKey = '';
  let stableFrames = 0;
  let frames = 0;
  if (stableFollowRaf) {
    cancelRaf(stableFollowRaf);
    stableFollowRaf = 0;
  }

  const tick = () => {
    stableFollowRaf = 0;
    if (token !== stableFollowToken) return;
    if (historyLoadInProgress.value || promptNavigation.ownsScroll()) return;
    if (!following.value && !hasUserActionFollowLock()) return;
    scrollToBottom(false);
    const key = currentLayoutKey();
    stableFrames = key === lastKey ? stableFrames + 1 : 0;
    lastKey = key;
    frames++;
    // A latest/submission smooth scroll owns a numeric destination captured at
    // its start. Keep the loop alive through its guard so the first later frame
    // can snap to a tail that grew while the animation was running.
    if (
      performance.now() < smoothScrollUntil
      || (stableFrames < 3 && frames < maxFrames)
    ) {
      stableFollowRaf = raf(tick);
    }
  };

  stableFollowRaf = raf(tick);
}

type ScrollKey = {
  length: number;
  lastId: string;
  lastTextLen: number;
  lastThinkingLen: number;
  lastToolsLen: number;
  approvalIds: string;
};

const scrollKey = computed<ScrollKey>(() => {
  const approvalIds = (props.approvals ?? []).map((a) => a.approvalId).join(',');
  const t = props.turns;
  const last = t.at(-1);
  const thinkingLen = last?.thinking?.length ?? 0;
  const toolsLen =
    last?.tools?.reduce(
      (n, tool) => n + tool.name.length + (tool.arg?.length ?? 0) + (tool.output?.join('').length ?? 0),
      0,
    ) ?? 0;
  return {
    length: t.length,
    lastId: last?.id ?? '',
    lastTextLen: last?.text.length ?? 0,
    lastThinkingLen: thinkingLen,
    lastToolsLen: toolsLen,
    approvalIds,
  };
});

watch(scrollKey, async (next, prev) => {
  // Replacement history and Prompt navigation each own their landing writes.
  if (historyLoadInProgress.value || promptNavigation.ownsScroll()) return;
  const fence = captureScrollWriteFence();
  await nextTick();
  if (
    !scrollWriteFenceIsCurrent(fence)
    || historyLoadInProgress.value
  ) return;
  if (following.value || hasUserActionFollowLock()) {
    // A paginated head can shrink before its prefix returns. A smooth scroll
    // to that intermediate height can land at the old destination after fill.
    scheduleFollow(!props.continuousTranscript && next.length < prev.length ? 'smooth' : 'instant');
  } else showPill.value = true;
});

watch(dockRef, () => {
  ensureDockObserved();
});

watch(
  () => props.narrowViewport,
  async () => {
    await nextTick();
    updatePanesScrollbarWidth();
  },
);

// Per-session scroll state: switching back to a session restores both the scroll
// position and whether the user was following the bottom, instead of always
// jumping to the bottom (which replayed the conversation when the session was
// already there) or getting yanked to the bottom by a new message after
// restoring a scrolled-up position.
const scrollStateBySession = new Map<string, { top: number; following: boolean }>();

watch(
  () => props.fileReloadKey,
  async (newKey, oldKey) => {
    const el = panesRef.value;
    if (props.threadBookmarks) {
      clearTimeout(savingBookmark);
      savingBookmark = undefined;
      clearTimeout(landingTimer);
      landingAnchor.value = null;
      bookmark = savedPosition();
    } else if (oldKey && el) {
      scrollStateBySession.set(String(oldKey), { top: el.scrollTop, following: following.value });
    }
    abandonScrollbarDrag();
    const fence = claimOrdinaryScrollAuthority();
    historyAutoLoadArmed.value = false;
    await nextTick();
    if (!scrollWriteFenceIsCurrent(fence) || props.fileReloadKey !== newKey) return;
    const el2 = panesRef.value;
    if (bookmark || landingAnchor.value) { following.value = false; return; }
    const saved = newKey ? scrollStateBySession.get(String(newKey)) : undefined;
    if (saved && el2) {
      historyAutoLoadArmed.value = false;
      following.value = saved.following;
      el2.scrollTop = saved.top;
      lastScrollTop = el2.scrollTop;
      showPill.value = !saved.following && distanceFromBottom() > 1;
      if (saved.following) {
        scheduleStableFollow();
      }
    } else {
      historyAutoLoadArmed.value = false;
      following.value = true;
      lastScrollTop = 0;
      scrollToBottom(false);
      scheduleStableFollow();
    }
  },
);

watch(
  () => props.sessionLoading,
  async (loading, was) => {
    if (loading) {
      abandonScrollbarDrag();
      historyAutoLoadArmed.value = false;
      claimOrdinaryScrollAuthority();
      return;
    }
    if (!was || bookmark || landingAnchor.value) return;
    const fence = claimOrdinaryScrollAuthority();
    historyAutoLoadArmed.value = false;
    following.value = false;
    await nextTick();
    if (!scrollWriteFenceIsCurrent(fence)) return;
    following.value = true;
    scheduleStableFollow();
  },
);

watch(
  // Settle the scroll-follow when the conversation's turn finishes (not when
  // background-only work ends — the transcript didn't move then).
  () => props.turnActive,
  async (now, was) => {
    if (now || !was) return;
    if (promptNavigation.ownsScroll() || historyLoadInProgress.value) return;
    if (!following.value && !hasUserActionFollowLock()) return;
    const fence = captureScrollWriteFence();
    await nextTick();
    if (
      !scrollWriteFenceIsCurrent(fence)
      || historyLoadInProgress.value
    ) return;
    scheduleStableFollow(48);
  },
);

function followAfterUserAction(): void {
  const fence = claimOrdinaryScrollAuthority();
  abandonScrollbarDrag();
  historyAutoLoadArmed.value = false;
  props.returnToLiveTail?.();
  following.value = true;
  showPill.value = false;
  userActionFollowUntil = Date.now() + USER_ACTION_FOLLOW_LOCK_MS;
  void nextTick(() => {
    if (!scrollWriteFenceIsCurrent(fence)) return;
    scrollToBottom(true);
    scheduleStableFollow(16);
  });
}

function handleComposerSubmit(payload: ComposerSubmission): void {
  followAfterUserAction();
  emit('submit', payload);
}

// A queued message was clicked for editing: load its text (and any attachments)
// back into the active composer, then let the parent dequeue it (mirrors the old
// dock-queue flow). Only dequeue when the load actually succeeds — if the dock is
// showing a pending question/approval the composer is hidden and the load no-ops,
// so dequeuing would drop the prompt instead of making it editable.
function handleEditQueued(index: number): void {
  const item = props.queued?.[index];
  const text = item?.text ?? '';
  const loaded = loadComposerForEdit(text, item?.attachments);
  if (loaded) emit('editQueued', index);
}

function handleReorderQueue(payload: { from: number; to: number }): void {
  emit('reorderQueue', payload);
}

function handleQuestionAnswer(qid: string, resp: QuestionResponse): void {
  followAfterUserAction();
  emit('answer', qid, resp);
}

function handleQuestionDismiss(qid: string): void {
  followAfterUserAction();
  emit('dismiss', qid);
}

function handleApproval(
  id: string | undefined,
  response: { decision: 'approved' | 'rejected' | 'cancelled'; scope?: 'session'; feedback?: string } | undefined,
): void {
  if (!id || !response) return;
  followAfterUserAction();
  emit('approval', id, response);
}

function handleCompact(): void {
  followAfterUserAction();
  emit('compact');
}

function handleControlGoal(action: 'pause' | 'resume' | 'cancel'): void {
  if (action === 'resume') followAfterUserAction();
  emit('controlGoal', action);
}

let contentObserver: MutationObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
let observedContent: Element | null = null;
let observedDock: HTMLElement | null = null;
let lastObservedScrollHeight = 0;
let lastObservedClientHeight = 0;
let lastObservedClientWidth = 0;
let componentDisposed = false;
const historyLoadingSessions = ref<ReadonlySet<string>>(new Set());
const historyLoadInProgress = computed(
  () => !!props.sessionId && historyLoadingSessions.value.has(props.sessionId),
);

function setHistoryLoadInProgress(sessionId: string, inProgress: boolean): void {
  const next = new Set(historyLoadingSessions.value);
  if (inProgress) next.add(sessionId);
  else next.delete(sessionId);
  historyLoadingSessions.value = next;
}

const ordinaryFollowFrame = createConversationFollowFrame((mode) => {
  if (historyLoadInProgress.value || promptNavigation.ownsScroll()) return;
  if (isPinned()) return;
  if (following.value || hasUserActionFollowLock()) scrollToBottom(mode === 'smooth');
}, {
  requestFrame: raf,
  cancelFrame: cancelRaf,
});

function scheduleFollow(mode: ConversationFollowMode = 'instant'): void {
  if (historyLoadInProgress.value || promptNavigation.ownsScroll()) return;
  ordinaryFollowFrame.request(mode);
}

function cancelScheduledFollow(): void {
  stableFollowToken++;
  if (stableFollowRaf) {
    cancelRaf(stableFollowRaf);
    stableFollowRaf = 0;
  }
  ordinaryFollowFrame.cancel();
}

function captureScrollWriteFence(): ScrollWriteFence {
  return {
    generation: scrollWriteGeneration,
    sessionId: props.sessionId,
    reloadKey: props.fileReloadKey,
    pane: panesRef.value,
  };
}

function scrollWriteFenceIsCurrent(fence: ScrollWriteFence): boolean {
  return fence.generation === scrollWriteGeneration
    && fence.sessionId === props.sessionId
    && fence.reloadKey === props.fileReloadKey
    && fence.pane === panesRef.value
    && !promptNavigation.ownsScroll();
}

/** Stop every non-Prompt viewport writer, including an in-flight native smooth. */
function cancelOrdinaryScrollWrites(): void {
  jumps.cancel();
  jumps.match.clear();
  latestReturn?.abort();
  clearTimeout(landingTimer);
  landingAnchor.value = null;
  transcriptAnchor = null;
  const el = panesRef.value;

  userActionFollowUntil = 0;
  cancelScheduledFollow();
  cancelScrollPin();

  if (el) {
    const top = el.scrollTop;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top, behavior: 'auto' });
    else el.scrollTop = top;
  }
  smoothScrollUntil = 0;
  lastSmoothScroll = Number.NEGATIVE_INFINITY;
  if (el) lastScrollTop = el.scrollTop;
}

/** Called by the Prompt owner before it publishes a new exclusive intent. */
function stopPromptCompetingScrollWrites(): void {
  props.cancelTailContext?.();
  scrollWriteGeneration += 1;
  cancelOrdinaryScrollWrites();
}

/** Supersede Prompt navigation and fence all older async scroll continuations. */
function claimOrdinaryScrollAuthority(): ScrollWriteFence {
  promptNavigation.cancel();
  scrollWriteGeneration += 1;
  cancelOrdinaryScrollWrites();
  return captureScrollWriteFence();
}

function claimUserScrollAuthority(): void {
  props.cancelTailContext?.();
  bookmark = null;
  // An already-authorized older-page read still owns its post-install landing.
  // A gesture may stop competing follow writes, but it must not strand the
  // replacement page at an arbitrary browser-selected position.
  if (!props.continuousTranscript && historyLoadInProgress.value && !promptNavigation.ownsScroll()) {
    cancelOrdinaryScrollWrites();
    return;
  }
  claimOrdinaryScrollAuthority();
}

// Wheel, touch, and scrollbar input arrive before the browser dispatches
// `scroll`. Stop queued writers before they can overwrite the user's movement.
function stopFollowingForUserIntent(): void {
  const el = panesRef.value;
  claimUserScrollAuthority();
  if (!el || (el.scrollHeight - el.clientHeight <= 1 && !props.hasMoreMessages && !props.hasNewerMessages)) return;

  historyAutoLoadArmed.value = !props.loadingMore && !historyLoadInProgress.value;
  following.value = false;
  if (el.scrollHeight - el.clientHeight > 1) showPill.value = true;
}

function nestedScrollerCanMove(event: Event, direction: 'up' | 'down'): boolean {
  const pane = panesRef.value;
  if (!pane) return false;
  for (const target of event.composedPath()) {
    if (target === pane) return false;
    if (
      target instanceof HTMLElement && canScrollVertically(target, direction)
    ) {
      return true;
    }
  }
  return false;
}

function onPanesWheel(event: WheelEvent): void {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.shiftKey
  ) {
    return;
  }
  if (event.deltaY === 0) return;
  const direction = event.deltaY < 0 ? 'up' : 'down';
  if (nestedScrollerCanMove(event, direction)) return;
  if (direction === 'down') {
    claimUserScrollAuthority();
    historyAutoLoadArmed.value = false;
    armNewerHistory();
    return;
  }
  stopFollowingForUserIntent();
}

function abandonScrollbarDrag(): void {
  scrollbarDrag = null;
}

function finishScrollbarDrag(event: PointerEvent): void {
  const drag = scrollbarDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const finalTop = panesRef.value?.scrollTop ?? drag.lastTop;
  scrollbarDrag = null;
  if (finalTop < drag.startTop - 1) stopFollowingForUserIntent();
  else if (finalTop > drag.startTop + 1) { historyAutoLoadArmed.value = false; armNewerHistory(); }
}

function onWindowBlur(): void {
  cancelTailReturn();
  if (promptNavigation.ownsScroll()) claimOrdinaryScrollAuthority();
  abandonScrollbarDrag();
  historyAutoLoadArmed.value = false;
}

function onPanesPointerDown(event: PointerEvent): void {
  const el = panesRef.value;
  if (!el || event.defaultPrevented || event.button !== 0 || event.pointerType === 'touch') return;
  // A release outside the browser may not deliver pointerup. Any later press
  // retires that stale drag before it can classify unrelated scroll events.
  abandonScrollbarDrag();
  if (promptNavigation.ownsScroll()) claimOrdinaryScrollAuthority();
  const rect = el.getBoundingClientRect();
  const gutterWidth = el.offsetWidth - el.clientWidth;
  const hitWidth = gutterWidth > 0 ? gutterWidth : 12;
  if (event.target === el && event.clientX >= rect.right - hitWidth) {
    historyAutoLoadArmed.value = false;
    following.value = false;
    claimUserScrollAuthority();
    scrollbarDrag = {
      pointerId: event.pointerId,
      startTop: el.scrollTop,
      lastTop: el.scrollTop,
    };
    if (el.scrollHeight - el.clientHeight > 1) showPill.value = true;
  }
}

let lastTouchY: number | null = null;
let touchDirection: 'up' | 'down' | null = null;

function onPanesTouchStart(event: TouchEvent): void {
  abandonScrollbarDrag();
  claimUserScrollAuthority();
  touchDirection = null;
  lastTouchY = event.touches.length === 1 ? event.touches[0]!.clientY : null;
}

function onPanesTouchMove(event: TouchEvent): void {
  const y = event.touches.length === 1 ? event.touches[0]!.clientY : null;
  const delta = y !== null && lastTouchY !== null ? y - lastTouchY : 0;
  // The finger moving down means the scroll container is moving up.
  if (Math.abs(delta) > 2) {
    const direction = delta > 0 ? 'up' : 'down';
    if (direction !== touchDirection && !nestedScrollerCanMove(event, direction)) {
      touchDirection = direction;
      if (direction === 'up') {
        historyAutoLoadArmed.value = !props.loadingMore && !historyLoadInProgress.value;
        following.value = false;
        if ((panesRef.value?.scrollHeight ?? 0) - (panesRef.value?.clientHeight ?? 0) > 1) {
          showPill.value = true;
        }
      } else { historyAutoLoadArmed.value = false; armNewerHistory(); }
    }
  }
  lastTouchY = y;
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  if (replyNavigation.dialog.value) return;
  const target = event.target;
  if (
    target instanceof HTMLElement
    && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  ) return;
  const upward = event.key === 'ArrowUp'
    || event.key === 'PageUp'
    || event.key === 'Home'
    || (event.key === ' ' && event.shiftKey);
  const verticalNavigation = upward
    || event.key === 'ArrowDown'
    || event.key === 'PageDown'
    || event.key === 'End'
    || event.key === ' ';
  if (!verticalNavigation) return;
  if (upward) stopFollowingForUserIntent();
  else {
    claimUserScrollAuthority();
    historyAutoLoadArmed.value = false;
    armNewerHistory();
  }
}

function ensureContentObserved(): void {
  if (!resizeObserver) return;
  const el = panesRef.value?.firstElementChild ?? null;
  if (el === observedContent) return;
  if (observedContent) resizeObserver.unobserve(observedContent);
  observedContent = el;
  if (el) resizeObserver.observe(el);
}

function ensureDockObserved(): void {
  if (!resizeObserver) return;
  const el = dockRef.value;
  if (el === observedDock) return;
  if (observedDock) resizeObserver.unobserve(observedDock);
  observedDock = el;
  if (el) resizeObserver.observe(el);
}

function rebindScrollObservers(): void {
  const el = panesRef.value;
  updatePanesScrollbarWidth();
  if (contentObserver) {
    contentObserver.disconnect();
    if (el) contentObserver.observe(el, { childList: true, subtree: true, characterData: true });
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    observedContent = null;
    observedDock = null;
    if (el) resizeObserver.observe(el);
    if (chatLayout.value) resizeObserver.observe(chatLayout.value);
    ensureContentObserved();
    ensureDockObserved();
  }
  lastObservedScrollHeight = el?.scrollHeight ?? 0;
  lastObservedClientHeight = el?.clientHeight ?? 0;
  lastObservedClientWidth = el?.clientWidth ?? 0;
}

function restoreReadingAnchor(): void {
  const pane = panesRef.value;
  if (following.value || promptNavigation.ownsScroll() || isPinned()) { transcriptAnchor = null; return; }
  if (!pane || landBookmark(pane) || !transcriptAnchor) return;
  restoreTranscriptScrollAnchor(pane, transcriptAnchor);
  lastScrollTop = pane.scrollTop;
}

function onContentMutated(): void {
  if (componentDisposed) return;
  replyNavigation.schedule();
  ensureContentObserved();
  scheduleTailMeasure();
  restoreReadingAnchor();
  promptNavigation.notifyLayoutChange();
  scheduleFollow();
}

function onVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.visibilityState === 'hidden') leaveVisibleTranscript();
  if (document.visibilityState === 'visible' && following.value) {
    scheduleStableFollow();
    scheduleTailMeasure();
  }
}

function leaveVisibleTranscript(): void {
  cancelTailReturn();
  checkpointReading();
}

function handleInterrupt(): void {
  if (props.interruptEnabled === false) return;
  emit('interrupt');
}

// When the on-screen keyboard opens, browsers without interactive-widget support
// fire a visualViewport resize instead of shrinking the layout viewport. Re-follow
// the tail so the latest turn stays visible above the keyboard. No-op while the
// user has manually scrolled away (following === false).
function onVisualViewportResize(): void {
  if (following.value) scheduleFollow();
  scheduleTailMeasure();
}

onMounted(() => {
  componentDisposed = false;
  void nextTick(() => {
    if (componentDisposed) return;
    if (typeof MutationObserver === 'function') {
      contentObserver = new MutationObserver(onContentMutated);
    }
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        if (componentDisposed) return;
        promptNavigation.notifyLayoutChange();
        replyNavigation.schedule();
        restoreReadingAnchor();
        updatePanesScrollbarWidth();
        const el = panesRef.value;
        if (!el) return;
        const { scrollHeight, clientHeight, clientWidth } = el;
        if (clientHeight !== lastObservedClientHeight || clientWidth !== lastObservedClientWidth
          || scrollHeight !== lastObservedScrollHeight) scheduleTailMeasure();
        const grew = scrollHeight > lastObservedScrollHeight + 1;
        const viewportShrank = clientHeight < lastObservedClientHeight - 1;
        lastObservedScrollHeight = scrollHeight;
        lastObservedClientHeight = clientHeight;
        lastObservedClientWidth = clientWidth;
        // Follow the tail on genuine growth (new turns, streaming, or late-loading
        // media that gain height after scrollKey has already run) or a shrinking
        // viewport (composer dock growing and hiding the last message). While a tool
        // row/group is being toggled (the pinned window) suppress follow entirely,
        // so the row opens downward / collapses upward without moving the viewport.
        if (!isPinned() && (grew || viewportShrank)) scheduleFollow();
      });
    }
    rebindScrollObservers();
    scheduleStableFollow(48);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    window.visualViewport?.addEventListener('resize', onVisualViewportResize);
    window.addEventListener('pagehide', leaveVisibleTranscript);
    window.addEventListener('focus-host-pause', leaveVisibleTranscript);
    window.addEventListener('pointerup', finishScrollbarDrag);
    window.addEventListener('pointercancel', finishScrollbarDrag);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('keydown', onWindowKeydown, true);
  });
});

onUnmounted(() => {
  componentDisposed = true;
  if (contentObserver) contentObserver.disconnect();
  if (resizeObserver) resizeObserver.disconnect();
  cancelTailReturn();
  if (tailMeasureFrame) cancelRaf(tailMeasureFrame);
  cancelScheduledFollow();
  promptNavigation.cancel();
  abandonScrollbarDrag();
  if (pinRaf) cancelRaf(pinRaf);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  window.visualViewport?.removeEventListener('resize', onVisualViewportResize);
  clearTimeout(landingTimer);
  clearTimeout(savingBookmark);
  window.removeEventListener('pagehide', leaveVisibleTranscript);
  window.removeEventListener('focus-host-pause', leaveVisibleTranscript);
  window.removeEventListener('pointerup', finishScrollbarDrag);
  window.removeEventListener('pointercancel', finishScrollbarDrag);
  window.removeEventListener('blur', onWindowBlur);
  window.removeEventListener('keydown', onWindowKeydown, true);
  emit('mobileEditorExpandedChange', false);
});

function focusComposer(): void {
  if (pendingQuestion.value || pendingApproval.value) return;
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer) return;
  composer.focus();
}

function clearComposerAttachmentsForSession(sessionId: string): void {
  attachmentUpload.clearSessionAttachments(sessionId);
}

function rebindComposerAttachmentsForSession(
  sourceSessionId: string,
  targetSessionId: string,
): void {
  attachmentUpload.rebindSessionAttachments(
    sourceSessionId,
    targetSessionId,
  );
}

defineExpose({
  transcriptElement: panesRef,
  dockHeight,
  backFromEditor,
  checkpointReading,
  loadComposerForEdit,
  loadComposerRecovery,
  clearComposerAttachmentsForSession,
  rebindComposerAttachmentsForSession,
  focusComposer,
  openPromptHistory,
  prepareTimelineMutation: followAfterUserAction,
  scrollToRenderedTurn,
  jumpToMessage: jumps.jump,
  cancelSearchJump: jumps.cancelSearch,
  clearSearchHit() {
    jumps.cancelSearch();
    if (landingAnchor.value && jumps.match.has(landingAnchor.value.id)) {
      clearTimeout(landingTimer);
      finishLanding();
    }
    jumps.match.clear();
  },
  messageJumpFailed: jumps.issue,
  returnToLiveTail: handleReturnToLiveTail,
  restoreSavedPosition(id: string, offset: number, chunk?: string) {
    const pane=panesRef.value;
    if (!pane || !props.turns.some(row=>row.id===id)) return;
    claimOrdinaryScrollAuthority();
    beginLanding(pane, { id, offset, chunk, scrollTop: pane.scrollTop });
  },
});
</script>

<template>
  <section class="con" :class="{ 'narrow-viewport': narrowViewport, 'reading-mode': readingMode,
    'mobile-editor-expanded': mobileEditorExpanded, 'targetless-editor': showTargetlessComposer,
    'side-editor-active': sideEditor }" :style="{ '--side-editor-width': `${sideWidth}px` }">
    <!-- Chat context header: workspace/session, git status, open-in-editor,
         session actions, and PR. Hidden without an active session context. -->
    <ChatHeader
      v-if="!narrowViewport && !showTargetlessComposer"
      v-show="!readingMode"
      :session-id="sessionId"
      :workspace-name="workspaceName"
      :workspace-root="workspaceRoot"
      :session-title="sessionTitle"
      :branch="gitInfo?.branch"
      :ahead="gitInfo?.ahead"
      :behind="gitInfo?.behind"
      :changes-count="changesCount"
      :git-diff-stats="gitDiffStats"
      :is-git-repo="!!gitInfo"
      :pr="pr"
      :session-actions="sessionActions"
      :session-action-capabilities="sessionActionCapabilities"
      :thread-data-export-available="threadDataExportAvailable"
      :reading-mode-enabled="readingModeEnabled"
      @open-changes="emit('openChanges')"
      @open-pr="pr && emit('openPr', pr.url)"
      @rename-session="(id, title) => emit('renameSession', id, title)"
      @fork-session="(id) => emit('forkSession', id)"
      @archive-session="(id) => emit('archiveSession', id)"
      @export-session="(request) => emit('exportSession', request)"
      @export-thread-data="(id) => emit('exportThreadData', id)"
      @review-session="(id) => emit('reviewSession', id)"
      @goal-session="(id) => emit('goalSession', id)"
      @enter-reading-mode="emit('enterReadingMode')"
    />

    <ConversationToc
      v-if="conversationToc"
      ref="conversationTocRef"
      :items="displayedConversationTocItems"
      :get-active-turn-id="getActivePromptId"
      :historical="viewingHistory || !following"
      :session-id="sessionId"
      :narrow-viewport="narrowViewport"
      :inline-visible="!readingMode"
      :trigger-host="mobileEditorExpanded ? null : conversationTocHost"
      :session-loading="sessionLoading"
      :truncated="conversationTocTruncated"
      :has-more="conversationTocHasMore"
      :loading-more="conversationTocLoadingMore"
      :search-visible="conversationSearchVisible"
      :select-target="scrollToTurn"
      @select="scrollToTurn"
      @load-more="loadMoreConversationToc?.()"
      @visibility="setConversationTocVisible?.($event)"
      @search="handleConversationSearch"
    />

    <slot v-if="!mobileEditorExpanded" name="searchBar" />
    <MessageJumpStatus v-if="!mobileEditorExpanded" />
    <div ref="chatLayout" class="chat-layout">
      <div
        :ref="bindChatPane"
        class="panes chat-scroll"
        :class="{
          'is-following': following,
          'history-loading': historyLoadInProgress,
          'continuous-transcript': continuousTranscript,
          'restoring-bookmark': !!landingAnchor,
          'prompt-navigation-active': promptNavigationActive,
          'prompt-navigation-resolving': promptNavigationResolving,
          'editor-transcript-hidden': mobileEditorExpanded && !showTargetlessComposer,
        }"
        :style="mobileEditorExpanded && !showTargetlessComposer ? { height: `${editorTranscriptHeight}px` } : undefined"
        :inert="mobileEditorExpanded && !showTargetlessComposer"
        @scroll.passive="onPanesScroll"
        @scrollend.passive="onPanesScrollEnd"
        @wheel.passive="onPanesWheel"
        @pointerdown.passive="onPanesPointerDown"
        @touchstart.passive="onPanesTouchStart"
        @touchmove.passive="onPanesTouchMove"
      >
        <div class="content-wrap" :class="[narrowViewport ? 'align-narrow' : 'align-center']">
          <template v-if="showTargetlessComposer">
            <!-- Empty session: Composer rendered in the centre of the pane -->
            <div class="empty-spacer" />
            <div class="empty-hint">
              <span class="empty-hint-title" :class="{ 'is-starting': starting }">
                <Spinner v-if="starting" size="sm" />
                <span>{{ starting ? t('conversation.starting') : t('composer.emptyConversationTitle') }}</span>
              </span>
              <span v-if="!starting" class="empty-hint-text">{{ t('composer.emptyConversation') }}</span>
              <!-- Workspace picker: choose where this new conversation starts.
                   Hidden while starting — a workspace is already committed. -->
              <div v-if="hasWorkspaces && !starting" class="ws-pick">
                <Tooltip :text="t('conversation.switchWorkspace')">
                  <button type="button" class="ws-pick-btn" @click.stop="wsPickOpen = !wsPickOpen">
                    <Icon name="folder" size="sm" />
                    <span class="ws-pick-name">{{ activeWorkspaceLabel }}</span>
                    <Icon class="ws-pick-chev" :class="{ open: wsPickOpen }" name="chevron-down" size="sm" />
                  </button>
                </Tooltip>
                <div v-if="wsPickOpen" class="ws-pick-backdrop" @click="wsPickOpen = false" />
                <div v-if="wsPickOpen" class="ws-pick-menu">
                  <button
                    v-for="w in visibleWorkspaces"
                    :key="w.id"
                    type="button"
                    class="ws-pick-item"
                    :class="{ on: w.id === activeWorkspaceId }"
                    @click.stop="pickWorkspace(w.id)"
                  >
                    <span class="ws-pick-item-name">{{ w.name }}</span>
                    <span class="ws-pick-item-path">{{ w.shortPath }}</span>
                  </button>
                  <button
                    v-if="hiddenWorkspaceCount > 0"
                    type="button"
                    class="ws-pick-item ws-pick-more"
                    @click.stop="wsPickExpanded = !wsPickExpanded"
                  >
                    <span>{{ t('conversation.moreWorkspaces', { count: hiddenWorkspaceCount }) }}</span>
                  </button>
                  <div v-if="allowWorkspaceCreate !== false" class="ws-pick-divider" />
                  <button
                    v-if="allowWorkspaceCreate !== false"
                    type="button"
                    class="ws-pick-action"
                    @click.stop="wsPickOpen = false; emit('addWorkspace')"
                  >
                    <Icon name="plus" size="sm" />
                    <span>{{ t('conversation.addWorkspace') }}</span>
                  </button>
                </div>
              </div>
              <button
                v-else-if="!starting && allowWorkspaceCreate !== false"
                type="button"
                class="empty-add-workspace"
                @click="emit('addWorkspace')"
              >
                <Icon name="folder-plus" size="sm" />
                <span>{{ t('conversation.addWorkspace') }}</span>
              </button>
              <p v-if="showDraftWorkspaceHint" class="empty-cwd-hint">
                {{ t('focus.newConversationCwdHint', { path: status.cwd }) }}
              </p>
            </div>
            <Composer
              ref="emptyComposerRef"
              class="empty-composer"
              :session-id="composerSessionId ?? sessionId"
              :session-title="sessionTitle"
              :composer-ready="composerReady"
              :running="running"
              :interrupt-enabled="interruptEnabled"
              :search-files="searchFiles"
              :upload-image="uploadImage"
              :download-file="downloadFile"
              :attachment-upload="attachmentUpload"
              :status="status"
              :thinking="thinking"
              :plan-mode="planMode"
              :swarm-mode="swarmMode"
              :goal-mode="goalMode"
              :goal="goal"
              :activation-badges="activationBadges"
              :models="models"
              :model-settings-hint="composerModelSettingsHint"
              :starred-ids="starredIds"
              :skills="skills"
              :starting="starting"
              hide-context
              :capabilities="composerCapabilities"
              :defer-submit-clear="deferSubmitClear"
              :narrow-viewport="narrowViewport"
              :send-shortcut="composerSendShortcut"
              :surface-mode="composerSurfaceMode"
              @submit="handleComposerSubmit"
              @command="emit('command', $event)"
              @interrupt="handleInterrupt"
              @unqueue="emit('unqueue', $event)"
              @edit-queued="emit('editQueued', $event)"
              @set-permission="emit('setPermission', $event)"
              @set-thinking="emit('setThinking', $event)"
              @toggle-plan="emit('togglePlan')"
              @toggle-swarm="emit('toggleSwarm')"
              @toggle-goal="emit('toggleGoal')"
              @open-btw="emit('command', '/btw')"
              @create-goal="emit('createGoal', $event)"
              @control-goal="handleControlGoal"
              @focus-goal="focusGoal"
              @compact="handleCompact"
              @pick-model="emit('pickModel')"
              @select-model="emit('selectModel', $event)"
              @surface-mode-change="setComposerSurfaceMode"
              @draft-state="handleComposerDraftState"
              @request-input="emit('exitReadingMode')"
            />
            <div class="empty-spacer" />
          </template>
          <template v-else>
            <ChatPane
              :key="fileReloadKey ?? 'no-session'"
              :reading-thread="threadBookmarks ? sessionId : undefined"
              :turns="turns"
              :approvals="approvals"
              :turn-active="turnActive"
              :working="working"
              :fast-moon="fastMoon"
              :session-loading="sessionLoading"
              :transcript-error="transcriptError"
              :load-tool-members="loadToolMembers"
              :has-newer-messages="hasNewerMessages"
              :compaction="compaction"
              :has-more-messages="hasMoreMessages"
              :loading-more="loadingMore"
              :loading-more-error="loadingMoreError"
              :history-auto-load-armed="historyAutoLoadArmed"
              :newer-auto-load-armed="newerAutoLoadArmed"
              :loading-newer="historyLoadingDirection === 'newer'"
              :tool-diff-panel="toolDiffPanel !== false"
              :tool-detail-available="toolDetailAvailable" :tool-detail-target="toolDetailTarget"
              :history-edit-available="historyEditAvailable"
              :download-file="downloadFile"
              :queued="queued"
              @open-file="emit('openFile', $event)"
              @open-media="emit('openMedia', $event)"
              @open-thinking="emit('openThinking', $event)"
              @open-compaction="emit('openCompaction', $event)"
              @open-agent="emit('openAgent', $event)"
              @open-tool-diff="emit('openToolDiff', $event)"
              @edit-prompt="emit('editPrompt', $event)"
              @load-older-messages="handleLoadOlderMessages"
              @load-newer-messages="handleLoadNewerMessages"
              @retry-transcript="emit('retryTranscript')"
              @open-full-content="emit('openFullContent', $event)"
              @unqueue="emit('unqueue', $event)"
              @edit-queued="handleEditQueued"
              @reorder-queue="handleReorderQueue"
            />
          </template>
        </div>
      </div>
      <ResizeHandle
        v-show="sideEditor"
        v-model:width="preferredEditorWidth"
        :storage-key="STORAGE_KEYS.composerWidth"
        :min="minEditorWidth"
        :max="sideEditor ? maxEditorWidth : Infinity"
        :default-width="defaultEditorWidth"
        :aria-label="t('composer.resizeEditor')"
        reverse
      />
      <ChatDock
        v-if="!showTargetlessComposer"
        v-show="!readingMode"
        :inert="localReadOnly"
        :ref="bindChatDock"
        :style="chatDockStyle"
        :session-id="composerSessionId ?? sessionId"
        :composer-ready="composerReady"
        :running="running"
        :interrupt-enabled="interruptEnabled"
        :starting="starting"
        :search-files="searchFiles"
        :upload-image="uploadImage"
        :download-file="downloadFile"
        :attachment-upload="attachmentUpload"
        :status="status"
        :thinking="thinking"
        :plan-mode="planMode"
        :swarm-mode="swarmMode"
        :goal-mode="goalMode"
        :activation-badges="activationBadges"
        :models="models"
        :composer-model-settings-hint="composerModelSettingsHint"
        :starred-ids="starredIds"
        :skills="skills"
        :goal="goal"
        :can-control-goal="sessionActionCapabilities?.goal ?? true"
        :goal-expand-signal="goalExpandSignal"
        :dock-panel="dockPanel"
        :bash-tasks="bashTasks"
        :subagent-tasks="subagentTasks"
        :bash-running="bashRunning"
        :subagent-running="subagentRunning"
        :todo-done-count="todoDoneCount"
        :has-dock-work="hasDockWork"
        :todos="todos"
        :pending-question="pendingQuestion"
        :question-busy-kind="questionBusyKind"
        :pending-approval="pendingApproval"
        :approval-busy="approvalBusy"
        :interaction-enabled="interactionEnabled"
        :narrow-viewport="narrowViewport"
        :send-shortcut="composerSendShortcut"
        :composer-capabilities="composerCapabilities"
        :defer-submit-clear="deferSubmitClear"
        :surface-mode="composerSurfaceMode"
        :reading-mode="readingMode"
        :side-editor="sideEditor"
        :can-dock-right="canDockRight"
        @toggle-editor-position="toggleEditorPosition"
        :session-title="sessionTitle"
        :allow-reading="allowReadingSwitch"
        @enter-reading-mode="emit('enterReadingMode')"
        @toggle-dock-panel="toggleDockPanel($event)"
        @close-dock-panel="closeDockPanel()"
        @open-agent="emit('openAgent', $event)"
        @answer="handleQuestionAnswer"
        @dismiss="handleQuestionDismiss"
        @approval="handleApproval"
        @cancel-task="emit('cancelTask', $event)"
        @control-goal="handleControlGoal"
        @submit="handleComposerSubmit"
        @command="emit('command', $event)"
        @interrupt="handleInterrupt"
        @set-permission="emit('setPermission', $event)"
        @set-thinking="emit('setThinking', $event)"
        @toggle-plan="emit('togglePlan')"
        @toggle-swarm="emit('toggleSwarm')"
        @toggle-goal="emit('toggleGoal')"
        @open-btw="emit('command', '/btw')"
        @create-goal="emit('createGoal', $event)"
        @focus-goal="focusGoal"
        @compact="handleCompact"
        @pick-model="emit('pickModel')"
        @select-model="emit('selectModel', $event)"
        @surface-mode-change="setComposerSurfaceMode"
        @draft-state="handleComposerDraftState"
        @request-input="emit('exitReadingMode')"
      />
    </div>

    <div class="conversation-actions" :class="{ 'reading-actions': readingMode && allowReadingSwitch }">
      <div v-if="readingMode && allowReadingSwitch" class="reading-editor-actions">
        <IconButton class="reading-edit" size="lg" :disabled="starting" aria-controls="composer-input"
          :label="t(composerHasDraft ? 'composer.continueInput' : 'composer.write')"
          @click="editFromReading">
          <Icon name="pencil" />
          <span v-if="composerHasDraft" class="composer-draft-dot" aria-hidden="true" />
        </IconButton>
        <Tooltip v-if="showReadingInterrupt" :text="t('composer.interruptTitle')">
          <IconButton
            class="reading-stop"
            size="lg"
            :label="t('composer.interrupt')"
            @click="handleInterrupt"
          >
            <Icon name="stop" size="sm" />
          </IconButton>
        </Tooltip>
      </div>
      <ReplyOutline v-if="!mobileEditorExpanded" :bottom="readingMode ? 0 : dockHeight" />
      <!-- "New messages" pill — only visible when scrolled up and new content arrives. -->
      <Transition name="pill">
        <button
          v-if="!mobileEditorExpanded && (showPill || viewingHistory || promptNavigationActive)"
          class="newmsg-pill"
          :style="{ bottom: `${readingMode ? 12 : dockHeight + 12}px` }"
          :aria-label="t('conversation.jumpToLatestAria')"
          @click="handleReturnToLiveTail"
        >
          <Icon class="pill-chevron" name="chevron-down" size="md" />
          {{ t('conversation.newMessages') }}
        </button>
      </Transition>
    </div>
  </section>
</template>

<style scoped>
.con {
  --read-max: 760px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  position: relative;
  container-type: inline-size;
}

.conversation-actions { display: contents; }
.con:has(.message-jump-status, .search-reading-bar) :deep(.toc-compact-trigger) { margin-top: 40px; }
.con:has(.message-jump-status):has(.search-reading-bar) :deep(.toc-compact-trigger) { margin-top: 76px; }
:global(::highlight(focus-search-hit)) { color: var(--color-text); background: var(--color-accent-soft); }
/* Keep controls outside the measured transcript so its end marker still
   represents the visible tail during live updates and host resume. */
.reading-actions {
  flex: none;
  display: grid;
  grid-template-columns: minmax(max-content, 1fr) auto minmax(max-content, 1fr);
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) max(var(--space-3), var(--safe-right))
    max(var(--space-2), var(--safe-bottom)) max(var(--space-3), var(--safe-left));
}
.reading-editor-actions {
  grid-area: 1 / 1;
  display: flex;
  gap: var(--space-2);
}
.reading-actions .newmsg-pill {
  grid-area: 1 / 2;
  position: static;
  transform: none;
}
.reading-actions :deep(.reply-outline-trigger) {
  grid-area: 1 / 3;
  position: static;
  justify-self: end;
}
.reading-edit,
.reading-stop {
  position: relative;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 50%;
  box-shadow: var(--shadow-sm);
}
.reading-stop { color: var(--color-danger); }
.composer-draft-dot {
  position: absolute;
  right: 6px;
  top: 6px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-accent);
}

.panes {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* Legacy history uses native anchoring. Continuous transcripts and explicit
     navigation use their own layout corrections, with only one scroll owner. */
  overflow-anchor: auto;
  scrollbar-gutter: stable;
}

.panes.is-following,
.panes.history-loading,
.panes.continuous-transcript,
.panes.restoring-bookmark,
.panes.prompt-navigation-active {
  overflow-anchor: none;
}

.side-editor-active .chat-layout { flex-direction: row; }
/* Size wide tables against the transcript alone when the editor shares the row. */
.side-editor-active .panes { container-type: inline-size; }
.side-editor-active :deep(.toc-compact-trigger) {
  right: calc(var(--side-editor-width) + var(--space-4));
}
.side-editor-active :deep(.reply-outline-trigger) {
  right: calc(var(--side-editor-width) + max(var(--space-3), var(--safe-right)));
}
.chat-layout {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  position: relative;
}
.chat-scroll {
  min-width: 0;
  flex: 1;
  min-height: 0;
  position: relative;
}

.panes.editor-transcript-hidden {
  position: absolute;
  width: 100%;
  flex: none;
  visibility: hidden;
  pointer-events: none;
}
.con.mobile-editor-expanded { padding-top: var(--safe-top); }
.con.mobile-editor-expanded :deep(.composer.mobile-expanded) { padding-top: 0; }
.mobile-editor-expanded :deep(.toc-compact-trigger) {
  position: static;
  align-self: flex-end;
  flex-shrink: 0;
  margin-right: max(var(--space-4), var(--safe-right));
}
.mobile-editor-expanded.targetless-editor .panes {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.mobile-editor-expanded.targetless-editor .content-wrap {
  flex: 1;
  min-height: 0;
}
.mobile-editor-expanded .empty-spacer,
.mobile-editor-expanded .empty-hint { display: none; }
.mobile-editor-expanded .empty-composer { flex: 1; min-height: 0; }

/* Chat reading column max-width + alignment. */
.content-wrap {
  width: 100%;
  max-width: var(--read-max);
  min-height: 100%;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}
.content-wrap.align-center { margin-left: auto; margin-right: auto; }
.content-wrap.align-left { margin-left: 0; margin-right: auto; }
/* Narrow layout: bubbles span the full pane width; no reading-column constraint. */
.content-wrap.align-narrow { max-width: none; }
@media (max-width: 640px) {
  .con.narrow-viewport {
    min-width: 0;
    overflow: hidden;
  }
  .con.narrow-viewport .panes {
    scrollbar-gutter: auto;
    -webkit-overflow-scrolling: touch;
  }
  .content-wrap.align-narrow {
    width: 100%;
    min-width: 0;
  }
}

/* Empty-workspace spacers: push the centred Composer to the vertical middle. */
.empty-spacer { flex: 1; }

/* Empty-session hint above the centred composer */
.empty-hint {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
  padding: 0 16px 16px;
  color: var(--color-text);
  font-family: var(--font-ui);
}
.empty-hint-title {
  font-size: calc(var(--ui-font-size) + 16px);
  font-optical-sizing: auto;
  font-weight: 600;
}
.empty-hint-title.is-starting {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--dim);
  font-weight: 400;
}
.empty-hint-text {
  display: inline-block;
  font-size: var(--text-base);
  color: var(--dim);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.empty-cwd-hint {
  max-width: 680px;
  margin: 0;
  color: var(--dim);
  font-size: var(--ui-font-size-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.empty-add-workspace {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 34px;
  padding: 7px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  color: var(--dim);
  font-family: var(--mono);
  font-size: var(--ui-font-size-sm);
  cursor: pointer;
}
.empty-add-workspace:hover {
  border-color: var(--color-accent-bd);
  color: var(--color-text);
}
.empty-add-workspace:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.empty-add-workspace svg {
  flex: none;
}

/* Empty-composer workspace picker */
.ws-pick {
  position: relative;
  font-family: var(--font-ui);
}
.ws-pick-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  width: max-content;
  max-width: min(100%, calc(100vw - var(--space-8)));
  padding: 5px 10px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--dim);
  font-family: inherit;
  font-size: var(--ui-font-size-sm);
  cursor: pointer;
}
.ws-pick-btn:hover { border-color: var(--color-accent-bd); color: var(--color-text); }
.ws-pick-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-pick-chev { flex: none; color: var(--muted); transition: transform 0.15s; }
.ws-pick-chev.open { transform: rotate(180deg); }
.ws-pick-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-sticky);
}
.ws-pick-menu {
  position: absolute;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  left: 50%;
  transform: translateX(-50%);
  top: calc(100% + 6px);
  z-index: var(--z-dropdown);
  width: max-content;
  min-width: min(180px, calc(100cqw - var(--space-8)));
  max-width: calc(100cqw - var(--space-8));
  max-height: 50vh;
  overflow: hidden auto;
  background: var(--color-surface-raised);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
  padding: 4px;
}
.ws-pick-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  width: 100%;
  text-align: left;
  background: none;
  border: none;
  border-radius: 6px;
  padding: 6px 10px;
  cursor: pointer;
  font-family: var(--font-ui);
}
.ws-pick-item:hover { background: var(--panel2); }
.ws-pick-item.on { background: var(--color-accent-soft); }
.ws-pick-item-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.ws-pick-item.on .ws-pick-item-name { color: var(--color-accent-hover); }
.ws-pick-item-path {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  font-weight: 475;
  color: var(--muted);
}
.ws-pick-item.ws-pick-more {
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--dim);
}
.ws-pick-item.ws-pick-more:hover { color: var(--color-text); }
.ws-pick-item.ws-pick-more span,
.ws-pick-action span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-pick-divider {
  height: 1px;
  margin: 4px 6px;
  background: var(--line);
}
.ws-pick-action {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  text-align: left;
  background: none;
  border: none;
  border-radius: 6px;
  padding: 7px 10px;
  cursor: pointer;
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--dim);
}
.ws-pick-action:hover { background: var(--panel2); color: var(--color-text); }
.ws-pick-action svg { flex: none; }

.chat-scroll {
  display: flex;
  flex-direction: column;
}

/* Narrow shell: the outer .panes is just a flex host; the actual chat scroll is
   .chat-scroll inside it. Avoid a double scrollbar gutter on the chat tab. */
.narrow-viewport .panes:has(> .chat-layout) {
  overflow: hidden;
  scrollbar-gutter: auto;
}

.newmsg-pill {
  position: absolute;
  left: calc((100% - var(--side-editor-width)) / 2);
  bottom: 12px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--color-text);
  font-size: var(--ui-font-size-sm);
  cursor: pointer;
  box-shadow: var(--shadow-sm);
  /* Positioned after the message flow, so base z-index is enough to float above
     content while staying below composer dropdowns. */
  z-index: var(--z-base);
}
.newmsg-pill:hover { background: var(--panel2); }
.pill-chevron {
  width: 12px;
  height: 12px;
}
.pill-enter-active,
.pill-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.pill-enter-from,
.pill-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(8px);
}

.con { background: var(--bg); }
.newmsg-pill { font-family: var(--sans); }
</style>
