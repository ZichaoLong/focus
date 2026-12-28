<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, provide, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Sidebar from '../components/Sidebar.vue';
import ResizeHandle from '../components/ResizeHandle.vue';
import type { ConversationSearchInput } from './client-state/thread-inspection';
import SearchReadingBar from './SearchReadingBar.vue';
import ConversationPane from '../components/chat/ConversationPane.vue';
import ReadingModeControls from '../components/chat/ReadingModeControls.vue';
import NarrowTopBar from '../components/narrow/NarrowTopBar.vue';
import FocusMobileAbout from './FocusMobileAbout.vue';
import NarrowSwitcherSheet from '../components/narrow/NarrowSwitcherSheet.vue';
import ModelPicker from '../components/settings/ModelPicker.vue';
import GlobalLoading from '../components/GlobalLoading.vue';
import Button from '../components/ui/Button.vue';
import Icon from '../components/ui/Icon.vue';
import IconButton from '../components/ui/IconButton.vue';
import SegmentedControl from '../components/ui/SegmentedControl.vue';
import ConfirmDialogHost from '../components/dialogs/ConfirmDialogHost.vue';
import type { AgentMember, ChatTurn, ComposerCapabilities, PromptAttachment, ToolCall, ToolMedia } from '../types';
import type { ComposerSubmission } from '../components/chat/composerSubmission';
import { useAppearance } from '../composables/client/useAppearance';
import { useNarrowViewport } from '../composables/useNarrowViewport';
import { useSidebarLayout } from '../composables/useSidebarLayout';
import { useConfirmDialog } from '../composables/useConfirmDialog';
import { clampPanelWidth, useViewportWidth } from '../composables/useViewportWidth';
import { STORAGE_KEYS } from '../lib/storage';
import FocusGoalDialog from './FocusGoalDialog.vue';
import FocusPrimaryNotices from './FocusPrimaryNotices.vue';
import FocusReviewDialog from './FocusReviewDialog.vue';
import FocusFullContentDialog from './FocusFullContentDialog.vue';
import FocusFileDownloadDialog from './FocusFileDownloadDialog.vue';
import { closeMobilePrintPreview, mobilePrintPreview } from './summaryPrintWindow';
import FocusSettingsSurface from './FocusSettingsSurface.vue';
import { executeCdCommand, parseCdCommand } from './cdCommand';
import { createFocusDocumentActivityFaviconPreference, syncFocusDocumentActivityFavicon } from './documentActivityFavicon';
import { DEFAULT_WEB_DISPLAY_NAME, syncFocusDocumentTitle } from './documentTitle';
import {
  FOCUS_DETAIL_PANEL_DEFAULT,
  FOCUS_DETAIL_PANEL_MIN,
  focusDetailPanelMaxWidth,
  nextFocusDetailSelection,
  resolveFocusThinkingText,
  shouldUseFocusDetailFullscreen,
  type FocusDetailSelection,
} from './focusDetailPanelState';
import { isLocalPossiblySentDraft, type UnknownSubmissionDraft } from './mutations/actions';
import { dispatchFocusComposerPayload } from './focusComposerSubmission';
import { createFocusComposerSendShortcutPreference } from './focusComposerSendShortcut';
import { useFocusReadingMode } from './focusReadingMode';
import { rememberConversationLayout } from './mobileConversation';
import { useMobileConnectionLabel } from './mobileConnectionLabel';
import { mobileRecords, hasMobileFeature, installMobileNavigation, mobileInstanceName, showMobileInstances, showMobileWebChrome } from '../lib/mobileHost';
import { backFromDialog } from '../composables/dialogStack';
import { createFocusViewport, focusViewportDiagnosticKey } from './focusViewport';
import FocusThreadActions from './FocusThreadActions.vue';
import FocusTransientNotice from './FocusTransientNotice.vue';
import { projectOperatorStatusPresentation } from './operatorWarningPresentation';
import { projectRuntimeDetailsPresentation } from './runtimeDetailsPresentation';
import { useFocusWebClient } from './useFocusWebClient';
import { promptTimingKey } from '../components/chat/promptTiming';
import { createPromptTimingReader } from './promptTimingPresentation';
import FocusPromptTimingHistory from './FocusPromptTimingHistory.vue';
import type {
  FocusBackendResetPreview, FocusConversationSearchOccurrence, FocusThreadScope,
  FocusThreadToolDetailPayload, FocusToolInspectionLocator,
} from './types';
const { t, locale } = useI18n();
const client = useFocusWebClient();
if (client.api.promptTimings) provide(promptTimingKey, createPromptTimingReader(client.api.promptTimings, key => String(t(key))));
const activityFaviconPreference = createFocusDocumentActivityFaviconPreference();
const composerSendShortcutPreference = createFocusComposerSendShortcutPreference();
const isNarrowViewport = useNarrowViewport();
const showNarrowSwitcher = ref(false);
const showSettings = ref(false);
const showArchived = ref(false);
watch(showSettings, open => { if (!open) showArchived.value = false; });
const showModelPicker = ref(false);
const showGoalDialog = ref(false);
const showReviewDialog = ref(false);
const detailSelection = ref<FocusDetailSelection | null>(null);
const detailTarget = computed(() => detailSelection.value?.kind ?? null);
const focusDetailPanel = shallowRef<
  (typeof import('./FocusDetailPanel.vue'))['default'] | null
>(null);
const detailPanelLoadState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
let detailPanelLoadPromise: Promise<void> | null = null;
const detailOpen = computed(() => detailSelection.value !== null);
const conversationPaneRef = ref<InstanceType<typeof ConversationPane> | null>(null);
const promptHistoryHost = shallowRef<HTMLElement | null>(null);
// Derived from ConversationPane's existing surface mode; the shell only lends
// the editor its navigation space and retains notices/interaction authority.
const mobileEditorExpanded = ref(false);
const transientNotice = ref<InstanceType<typeof FocusTransientNotice> | null>(null);
const { colorScheme, accent, uiFontSize, setColorScheme } = useAppearance();
const { confirm } = useConfirmDialog();
const { viewportWidth } = useViewportWidth();
const {
  SIDEBAR_WIDTH_KEY,
  SIDEBAR_DEFAULT,
  SIDEBAR_MIN,
  sidebarMax,
  sessionColWidth,
  sidebarCollapsed,
  sidebarDragging,
  sideWidth,
  loadSidebarCollapsed,
  toggleSidebarCollapse,
} = useSidebarLayout({ previewOpen: detailOpen });
const detailPanelWidth = ref(FOCUS_DETAIL_PANEL_DEFAULT);
const detailPanelMax = computed(() => focusDetailPanelMaxWidth(
  viewportWidth.value,
  sidebarCollapsed.value ? 0 : sideWidth.value,
));
const detailPanelFullscreen = computed(() => isNarrowViewport.value || shouldUseFocusDetailFullscreen(
  viewportWidth.value,
  sidebarCollapsed.value ? 0 : sideWidth.value,
));
const visibleDetailPanelWidth = computed(() => clampPanelWidth(
  detailPanelWidth.value,
  FOCUS_DETAIL_PANEL_MIN,
  detailPanelMax.value,
));
const detailPanelStyle = computed(() => (
  detailPanelFullscreen.value ? undefined : { width: `${visibleDetailPanelWidth.value}px` }
));
async function ensureDetailPanelLoaded(): Promise<void> {
  if (focusDetailPanel.value) {
    detailPanelLoadState.value = 'ready';
    return;
  }
  if (detailPanelLoadPromise) return detailPanelLoadPromise;
  detailPanelLoadState.value = 'loading';
  detailPanelLoadPromise = import('./FocusDetailPanel.vue')
    .then((module) => {
      focusDetailPanel.value = module.default;
      detailPanelLoadState.value = 'ready';
    })
    .catch(() => {
      // Keep failure local to this optional surface. The parent-side close
      // and reload controls remain in the eagerly loaded shell, so a
      // missing/stale hashed chunk can never trap a browser document. Browsers
      // retain a failed module-map entry for this document, so an in-document
      // import retry would not be a reliable recovery contract.
      detailPanelLoadState.value = 'error';
    })
    .finally(() => {
      detailPanelLoadPromise = null;
    });
  return detailPanelLoadPromise;
}
// Local files are available through explicit downloads, not inline previews.
// Refuse automatic image resolution so rendering a reply never fetches a file.
provide('resolveImage', async () => null);
const activeSessionTitle = computed(() => {
  if (!client.activeThreadId.value) return t('focus.newConversation');
  return client.activeThread.value?.title || client.transcript.savedTitle.value || '';
});
syncFocusDocumentTitle(
  () => client.meta.value?.web_display_name ?? DEFAULT_WEB_DISPLAY_NAME,
  () => (
    client.activeThreadId.value
      ? client.activeThread.value?.title ?? ''
      : ''
  ),
);
syncFocusDocumentActivityFavicon(
  () => client.connection.value === 'connected',
  () => Boolean(client.activeThreadId.value) && client.running.value,
  () => activityFaviconPreference.enabled.value,
);
const workspaceSessionCount = computed(() => {
  const id = client.activeWorkspaceId.value;
  return client.workspaceGroups.value.find((group) => group.workspace.id === id)?.sessions.length ?? 0;
});
const attentionByWorkspace = computed<Record<string, number>>(() => {
  const result: Record<string, number> = {};
  for (const group of client.workspaceGroups.value) {
    result[group.workspace.id] = group.sessions.reduce((count, session) => (
      count + (session.pendingInteraction && session.pendingInteraction !== 'none' ? 1 : 0)
    ), 0);
  }
  return result;
});
const composerCapabilities = computed<Partial<ComposerCapabilities>>(() => ({
  commands: false,
  permissions: false,
  modes: false,
  compact: client.canCompact.value,
  model: true,
  effort: client.reasoningEffortOptions.value.length > 0,
  interrupt: client.canInterrupt.value,
  submit: client.canSubmit.value,
  submitWhileRunning: client.canSubmit.value,
}));
const activeNextTurnSettingsHint = computed(() => (
  client.running.value ? t('focus.nextTurnSettings') : ''
));
const sessionActionCapabilities = computed(() => client.activeSessionActionCapabilities.value);
const threadDataExportAvailable = computed(() => (
  sessionActionCapabilities.value.export
  && client.activeThread.value?.history_mode === 'paginated'
));
const activeTurnContext = computed(() => {
  const snapshot = client.snapshot.value;
  const context = snapshot?.active_turn_context;
  return context && context.turn_id === snapshot.active_turn_id ? context : null;
});
const operatorStatusPresentation = computed(() => projectOperatorStatusPresentation(
  client.operatorStatus.value,
  client.operatorStatusFreshness.value,
));
const runtimeDetailsPresentation = computed(() => projectRuntimeDetailsPresentation({
  instance: client.meta.value?.instance ?? '',
  connection: client.connection.value,
  runtimeEpoch: client.runtimeEpoch.value,
  revision: client.revision.value,
  owner: client.owner.value,
  activeTurnContext: activeTurnContext.value,
  operatorStatus: operatorStatusPresentation.value,
  operatorStatusStale: client.operatorStatusStale.value,
  runtimeNotices: client.runtimeNoticePresentation.value,
}));
const runtimeDetailsAttentionCount = computed(() => (
  runtimeDetailsPresentation.value.primaryAttentionCount
  + runtimeDetailsPresentation.value.advisoryAttentionCount
));
const currentDocumentAccessAvailable = computed(() => (
  !client.authRequired.value && !client.documentReloadRequired.value
));
// Reading mode can show the selected thread's loading state before its content arrives.
const canEnterReadingMode = computed(() => (
  currentDocumentAccessAvailable.value
  && client.initialized.value
  && Boolean(client.activeThreadId.value)
  && (client.conversationLoading.value || client.turns.value.length > 0)
));
const {
  readingMode,
  pendingReadingModeIntent,
  requestReadingMode,
  enterReadingMode,
  exitReadingMode,
  chooseNormalMode,
} = useFocusReadingMode({
  canEnter: canEnterReadingMode,
  documentAccessAvailable: currentDocumentAccessAvailable,
  initialized: client.initialized,
  meta: client.meta,
  conversationLoading: client.conversationLoading,
  turns: client.turns,
  confirmedThread: computed(() => client.scopeReady.value ? client.activeThreadId.value : ''),
  dismissSwitcher: () => { showNarrowSwitcher.value = false; },
  dismissChrome: () => {
    showNarrowSwitcher.value = false;
    showSettings.value = false;
    showModelPicker.value = false;
    showGoalDialog.value = false;
    showReviewDialog.value = false;
    closeDetail();
  },
});
const conversationSearchVisible = computed(() => (
  Boolean(client.activeThreadId.value)
  && currentDocumentAccessAvailable.value
));
const resolvedThinkingText = computed(() => resolveFocusThinkingText(
  detailSelection.value,
  client.turns.value,
));
const thinkingText = computed(() => resolvedThinkingText.value ?? '');
function sameToolInspectionLocator(
  left: FocusToolInspectionLocator,
  right: FocusToolInspectionLocator,
): boolean {
  return left.turn_id === right.turn_id
    && left.item_id === right.item_id
    && left.kind === right.kind
    && left.change_index === right.change_index;
}

function visibleTool(
  toolId: string,
  locator?: FocusToolInspectionLocator,
): ToolCall | null {
  const tools = client.turns.value.flatMap((turn) => turn.tools ?? []);
  if (locator) {
    return tools.find((tool) => (
      tool.inspectionLocator
      && sameToolInspectionLocator(tool.inspectionLocator, locator)
    )) ?? null;
  }
  return tools.find((tool) => tool.id === toolId) ?? null;
}

const selectedToolDetail = computed<FocusThreadToolDetailPayload | null>(() => {
  const selection = detailSelection.value;
  const locator = client.toolDetailLocator.value;
  if (
    selection?.kind !== 'toolDiff'
    || !selection.inspectionLocator
    || !locator
    || !sameToolInspectionLocator(selection.inspectionLocator, locator)
  ) return null;
  return client.toolDetail.value;
});
const selectedToolDetailChangeIndex = computed(() => {
  const selection = detailSelection.value;
  return selection?.kind === 'toolDiff'
    ? selection.inspectionLocator?.change_index ?? null
    : null;
});
const toolDetailTool = computed<ToolCall | null>(() => {
  const selection = detailSelection.value;
  if (selection?.kind !== 'toolDiff') return null;
  const detail = selectedToolDetail.value;
  if (detail?.view === 'preview') {
    return detail.tool;
  }
  return visibleTool(selection.toolId, selection.inspectionLocator);
});
const mediaTarget = computed<ToolMedia | null>(() => (
  detailSelection.value?.kind === 'media' ? detailSelection.value.media : null
));
const agentMember = computed<AgentMember | null>(() => {
  const selection = detailSelection.value;
  if (selection?.kind !== 'agent') return null;
  const task = client.tasks.value.find((candidate) => candidate.id === selection.taskId);
  if (!task) return null;
  const failed = task.state === 'fail';
  const completed = task.state === 'done';
  const pending = task.state === 'pending';
  return {
    id: task.id,
    toolCallId: task.parentToolCallId,
    name: task.name,
    phase: failed ? 'failed' : completed ? 'completed' : pending ? 'suspended' : 'working',
    status: failed ? 'failed' : completed ? 'completed' : 'running',
    prompt: task.prompt,
    subagentType: task.metadata?.join(' · ') || task.meta,
    outputLines: task.progress,
    text: task.result?.join('\n'),
  };
});
const detailPayloadAvailable = computed(() => {
  const selection = detailSelection.value;
  if (!selection) return true;
  if (selection.kind === 'runtimeDetails') return true;
  if (selection.kind === 'thinking') return resolvedThinkingText.value !== null;
  if (selection.kind === 'toolDiff') {
    return selectedToolDetail.value?.view === 'full' || toolDetailTool.value !== null;
  }
  if (selection.kind === 'conversationSearch') return true;
  if (selection.kind === 'agent') return agentMember.value !== null;
  return selection.media.kind === 'image' && selection.media.url.length > 0;
});

async function openWorkspaceDraft(workspace: string) {
  chooseNormalMode();
  const outcome = await client.openWorkspaceDraft(workspace);
  if (
    outcome.committed
    && outcome.previousComposerScopeId
  ) {
    if (
      outcome.composerScopeEffect === 'clearPrevious'
      || (
        outcome.composerScopeEffect === 'apply'
        && outcome.attachmentDisposition === 'invalidated'
      )
    ) {
      conversationPaneRef.value?.clearComposerAttachmentsForSession(
        outcome.previousComposerScopeId,
      );
    } else if (
      outcome.composerScopeEffect === 'apply'
      &&
      outcome.attachmentDisposition === 'rebound'
      && outcome.currentComposerScopeId
    ) {
      conversationPaneRef.value?.rebindComposerAttachmentsForSession(
        outcome.previousComposerScopeId,
        outcome.currentComposerScopeId,
      );
    }
  }
  return outcome;
}

async function handleSubmit(payload: ComposerSubmission): Promise<void> {
  // Navigation/profile confirmation owns writer-scope readiness.  The leaf
  // Composer also gates every input path, but keep this shell boundary
  // fail-closed so a stale/synthetic component event cannot cross into /cd or
  // a prompt mutation while the visible target is still optimistic.
  if (!client.scopeReady.value || client.snapshot.value?.resume_required) {
    payload.retain();
    return;
  }
  // Avoid even one microtask yield before a real prompt reaches the mutation
  // boundary. `/cd` is the sole shell-owned Composer command on this path.
  if (parseCdCommand(payload.text)) {
    if (!payload.commit()) return;
    await executeCdCommand(payload.text, payload.attachments, {
      currentDirectory: () => (
        client.activeThread.value?.cwd
        || client.activeWorkspaceId.value
        || client.meta.value?.default_working_dir
        || '-'
      ),
      openWorkspaceDraft,
      restoreDraft: loadComposerDraft,
      showCurrentDirectory: (directory) => {
        showTransientNotice(t('focus.cdCurrent', { directory }));
      },
      showAttachmentsInvalidated: () => {
        showTransientNotice(t('focus.cdAttachmentsInvalidated'));
      },
    });
    return;
  }
  await dispatchFocusComposerPayload(
    payload,
    (text, attachments) => client.submit(
      text,
      attachments,
      () => payload.retainTextOnly(),
    ),
  );
}

async function loadComposerDraft(
  text: string,
  attachments: ReadonlyArray<PromptAttachment>,
): Promise<boolean> {
  await nextTick();
  return commitComposerDraft(text, attachments);
}

function commitComposerDraft(
  text: string,
  attachments: ReadonlyArray<PromptAttachment>,
): boolean {
  const accepted = conversationPaneRef.value?.loadComposerForEdit(
    text,
    attachments.map((attachment) => ({
      kind: attachment.kind,
      fileId: attachment.fileId,
      url: `/api/attachments/${encodeURIComponent(attachment.fileId)}`,
      name: attachment.name,
      mediaType: attachment.mediaType,
      size: attachment.size,
    })),
  ) === true;
  if (accepted) conversationPaneRef.value?.focusComposer();
  return accepted;
}

async function prepareComposerRecovery(
  targetComposerScopeId: string,
  text: string,
  attachments: ReadonlyArray<PromptAttachment>,
): Promise<() => boolean> {
  await nextTick();
  return () => conversationPaneRef.value?.loadComposerRecovery(
    targetComposerScopeId,
    text,
    attachments.map((attachment) => ({
      kind: attachment.kind,
      fileId: attachment.fileId,
      url: `/api/attachments/${encodeURIComponent(attachment.fileId)}`,
      name: attachment.name,
      mediaType: attachment.mediaType,
      size: attachment.size,
    })),
  ) === true;
}

async function retryUnknownSubmission(draft: UnknownSubmissionDraft): Promise<void> {
  const recovered = await client.takeUnknownSubmissionForRetry(
    (recovered, targetComposerScopeId) => prepareComposerRecovery(
      targetComposerScopeId,
      recovered.text,
      recovered.attachments,
    ),
    draft.attemptKey,
  );
  if (recovered?.handoffReason === 'possibly_sent') {
    showTransientNotice(t(recovered.hadAttachments
      ? 'focus.possiblySentDraftRestoredWithAttachments'
      : 'focus.possiblySentDraftRestoredTextOnly'));
  }
}

function canRecoverUnknownSubmission(draft: UnknownSubmissionDraft): boolean {
  const localPossiblySentHandoff = isLocalPossiblySentDraft(draft);
  return !draft.recoveryBlocked
    && (localPossiblySentHandoff
      ? client.activeThreadId.value === draft.threadId
        || client.connection.value === 'connected'
      : client.connection.value === 'connected')
    && !!draft.threadId
    && localPossiblySentHandoff;
}

function selectFromDirectory(threadId: string): Promise<void> {
  if (threadId === client.activeThreadId.value && client.snapshot.value?.resume_required) {
    return confirmGoalResume();
  }
  return client.selectThread(threadId);
}

async function confirmGoalResume(): Promise<void> {
  const thread = client.activeThreadId.value;
  const epoch = client.runtimeEpoch.value;
  const scope = client.composerScopeId.value;
  const current = () => thread && scope && client.scopeReady.value
    && thread === client.activeThreadId.value && scope === client.composerScopeId.value
    && epoch === client.runtimeEpoch.value && client.snapshot.value?.thread.id === thread
    && client.snapshot.value.resume_required && !client.snapshotInvalidated.value
    && client.connection.value === 'connected' && !client.actionBusy.value;
  if (!current()) return;
  const approved = await confirm({
    title: t('focus.resumeGoalQuestion'),
    message: t('focus.resumeGoalNotice'),
    confirmLabel: t('focus.confirmGoalResume'),
    cancelLabel: t('focus.cancel'),
    variant: 'danger',
    defaultAction: 'cancel',
  });
  if (approved && current()) await client.selectThread(thread);
}

async function confirmProcessLocalMutationDiscard(
  threadId: string,
  operation: string,
): Promise<void> {
  const approved = await confirm({
    title: t('focus.unknownControlUnlockTitle'),
    message: t('focus.unknownControlUnlockConfirm', { threadId, operation }),
    confirmLabel: t('focus.unlockUnknownControl'),
    cancelLabel: t('focus.cancel'),
    variant: 'danger',
  });
  if (approved) await client.discardUnknownProcessLocalMutation(threadId);
}

let historyEditConfirmation: AbortController | null = null;
async function confirmHistoryEditPrompt(target: { turn_id: string; item_id: string }): Promise<void> {
  const threadId = client.activeThreadId.value;
  const scope = client.composerScopeId.value;
  if (historyEditConfirmation || !threadId || !scope || client.connection.value !== 'connected'
    || client.actionBusy.value || client.historyEditPrompt.value) return;
  const originalTarget = { ...target };
  const controller = new AbortController();
  historyEditConfirmation = controller;
  const stopWatching = watch(
    [client.activeThreadId, client.composerScopeId, client.connection, client.runtimeEpoch],
    () => controller.abort(), { flush: 'sync' },
  );
  let approved = false;
  try {
    approved = await confirm({
      title: t('focus.revertAndEditConfirmTitle'),
      message: t('focus.revertAndEditConfirmMessage'),
      confirmLabel: t('focus.revertAndEditConfirmAction'),
      cancelLabel: t('focus.cancel'),
      defaultAction: 'cancel',
      variant: 'danger',
      signal: controller.signal,
    });
  } finally {
    stopWatching();
    historyEditConfirmation = null;
  }
  if (!approved || controller.signal.aborted || client.activeThreadId.value !== threadId
    || client.composerScopeId.value !== scope) return;
  await client.editPrompt(threadId, originalTarget);
}

async function restoreHistoryEditPrompt(): Promise<void> {
  const prompt = client.historyEditPrompt.value;
  const threadId = client.activeThreadId.value;
  const scope = client.composerScopeId.value;
  if (!prompt || !scope || client.actionBusy.value) return;
  await nextTick();
  if (client.activeThreadId.value !== threadId || client.composerScopeId.value !== scope
    || client.historyEditPrompt.value !== prompt) return;
  if (conversationPaneRef.value?.loadComposerRecovery(scope, prompt.text, []) === true) {
    client.consumeHistoryEditPrompt(threadId, prompt);
  }
}
watch([client.historyEditPrompt, client.historyEditReady, client.composerScopeId], () => {
  if (client.historyEditReady.value) void restoreHistoryEditPrompt();
}, { flush: 'post' });

function selectDetail(requested: FocusDetailSelection): boolean {
  const next = nextFocusDetailSelection(detailSelection.value, requested);
  if (!next) {
    closeDetail();
    return false;
  }
  // A detail selection owns the sole browser-local tool slot. Replacing any
  // selection must release a prior full source before the next preview starts.
  client.clearToolDetail();
  if (next.kind !== 'conversationSearch') client.clearConversationSearch();
  detailSelection.value = next;
  return true;
}

function openRuntimeDetails(): void {
  selectDetail({ kind: 'runtimeDetails' });
}

function openReadingRuntimeDetails(): void {
  showNarrowSwitcher.value = false;
  showSettings.value = false;
  openRuntimeDetails();
}

function openReadingSettings(): void {
  showNarrowSwitcher.value = false;
  closeDetail();
  showSettings.value = true;
}

function openThinking(target: { turnId: string; blockIndex: number }): void {
  const turn = client.turns.value.find((item) => item.id === target.turnId);
  const block = turn?.blocks?.[target.blockIndex];
  if (block?.kind !== 'thinking') return;
  selectDetail({
    kind: 'thinking',
    turnId: target.turnId,
    blockIndex: target.blockIndex,
    ...(block.itemId ? { itemId: block.itemId } : {}),
  });
}

function openToolDiff(tool: ToolCall): void {
  client.transcript.closeFull();
  const current = visibleTool(tool.id, tool.inspectionLocator);
  if (!current) {
    closeDetail();
    return;
  }
  const inspectionLocator = current.status === 'running' ? null : current.inspectionLocator;
  const opened = selectDetail({
    kind: 'toolDiff',
    toolId: current.id,
    ...(inspectionLocator ? { inspectionLocator } : {}),
  });
  if (!opened) return;
  if (inspectionLocator && client.toolDetailAvailable.value) {
    void client.readToolDetail(inspectionLocator);
  }
  else client.clearToolDetail();
}

function openTranscriptTool(turn: ChatTurn): void {
  closeDetail();
  void client.transcript.openFull(turn);
}

function retryToolDetail(): void {
  const selection = detailSelection.value;
  if (selection?.kind === 'toolDiff' && selection.inspectionLocator) {
    void client.readToolDetail(selection.inspectionLocator);
  }
}

function openConversationSearch(): void {
  if (!conversationSearchVisible.value) return;
  conversationPaneRef.value?.cancelSearchJump();
  selectDetail({ kind: 'conversationSearch' });
}

function resolveConversationTocTarget(turnId: string): Promise<boolean> {
  // Retire a search-owned cursor intent before Prompt navigation creates its
  // newer history intent; a later panel close must not cancel that Prompt.
  if (detailSelection.value?.kind === 'conversationSearch') closeDetail();
  return client.resolveHistoryPromptTarget(turnId);
}

const selectedHit = shallowRef<FocusConversationSearchOccurrence>();
const searchPage = client.conversationSearchPage;
const selectedIndex = computed(() => selectedHit.value ? searchPage.value?.occurrences.indexOf(selectedHit.value) ?? -1 : -1);
const searchView = computed(() => ({
  form: client.conversationSearchInput.value?.form,
  selected: selectedIndex.value,
  previous: !!client.searchHistory.value.length,
  scanned: client.searchScanned.value,
  paused: client.searchPaused.value,
}));
function resetHit() {
  selectedHit.value = undefined;
  conversationPaneRef.value?.clearSearchHit();
}
watch(client.conversationSearchInput, input => { if (!input) resetHit(); }, { flush: 'sync' });
function searchConversation(input: ConversationSearchInput): void {
  resetHit();
  void client.searchConversation(input);
}

async function selectConversationSearchOccurrence(occurrence: FocusConversationSearchOccurrence) {
  const pane = conversationPaneRef.value;
  if (!pane || !searchPage.value?.occurrences.includes(occurrence)) return;
  // Dismiss only the panel. Keep the bounded search session while reading.
  detailSelection.value = null;
  selectedHit.value = occurrence;
  await nextTick();
  if (pane !== conversationPaneRef.value || selectedHit.value !== occurrence || detailSelection.value) return;
  const id = occurrence.turn_id + ':item:' + occurrence.item_id + ':0';
  const installed = await pane.jumpToMessage({ id, rawTurnId: occurrence.turn_id, itemId: occurrence.item_id },
    undefined, { hit: occurrence, resolve: () => client.resolveConversationSearchOccurrence(occurrence),
      cancel: client.cancelSearchNavigation });
  if (!installed && pane.messageJumpFailed && selectedHit.value === occurrence && !detailSelection.value) openConversationSearch();
}

async function stepSearch(amount: -1 | 1) {
  if (client.conversationSearchLoading.value) return;
  const previous = selectedHit.value;
  let hit = searchPage.value?.occurrences[selectedIndex.value + amount];
  if (!hit) {
    const loaded = await client.changeSearchPage(amount > 0 ? 'next' : 'previous');
    if (!previous || previous !== selectedHit.value || detailSelection.value) return;
    if (!loaded) {
      if (client.searchPaused.value || client.conversationSearchError.value) openConversationSearch();
      return;
    }
    hit = searchPage.value?.occurrences.at(amount > 0 ? 0 : -1);
  }
  if (hit) await selectConversationSearchOccurrence(hit);
  else openConversationSearch();
}

function openMedia(media: ToolMedia): void {
  // Focus deliberately projects a browser media surface only for controlled
  // images. A future upstream media shape must not turn into a video/audio
  // player merely because the generic Kimi renderer knows how to display one.
  if (media.kind !== 'image' || !media.url) {
    showUnsupported();
    return;
  }
  selectDetail({ kind: 'media', media });
}

function openAgent(target: string): void {
  const task = client.tasks.value.find((candidate) => (
    candidate.id === target || candidate.parentToolCallId === target
  ));
  if (!task) {
    showUnsupported();
    return;
  }
  selectDetail({ kind: 'agent', taskId: task.id });
}

function closeDetail(): void {
  detailSelection.value = null;
  client.clearToolDetail();
  client.clearConversationSearch();
}

function showTransientNotice(message: string): void {
  transientNotice.value?.show(message);
}

function showUnsupported(): void {
  showTransientNotice(t('focus.fileUnavailable'));
}
const threadActions = ref<InstanceType<typeof FocusThreadActions> | null>(null);
const fileDownloadDialog = ref<InstanceType<typeof FocusFileDownloadDialog> | null>(null);
const SummaryPrintApp = defineAsyncComponent(() => import('./SummaryPrintApp.vue'));
async function confirmBackendReset(preview: FocusBackendResetPreview): Promise<void> {
  const force = preview.status === 'force-only';
  let refusedBeforePost = false;
  try {
    await confirm({
      title: t('focus.backendResetConfirmTitle', { instance: preview.instance }),
      message: t(
        force
          ? 'focus.backendResetConfirmForceMessage'
          : 'focus.backendResetConfirmSafeMessage',
        {
          instance: preview.instance,
          pending: preview.pending_request_count,
          running: preview.running_binding_count,
          attached: preview.attached_binding_count,
          activeThreads: preview.active_loaded_thread_count,
          loadedThreads: preview.loaded_thread_count,
        },
      ),
      confirmLabel: t(
        force ? 'focus.backendResetForceExecute' : 'focus.backendResetExecute',
      ),
      cancelLabel: t('focus.cancel'),
      confirmationText: preview.instance,
      confirmationLabel: t('focus.backendResetConfirmationLabel', {
        instance: preview.instance,
      }),
      confirmationPlaceholder: preview.instance,
      variant: 'danger',
      action: async () => {
        const outcome = await client.executeBackendReset(preview);
        if (outcome.disposition === 'not-started') {
          refusedBeforePost = true;
          throw new Error('backend reset preview changed before execution');
        }
      },
    });
  } catch {
    if (refusedBeforePost) showTransientNotice(t('focus.backendResetPreviewChanged'));
    // Known HTTP failures use the shared error banner; an unknown POST result
    // uses the document-lifetime reset banner and must not offer retry.
  }
}

async function confirmUpdateSource(url: string): Promise<void> {
  const normalized = url.trim();
  if (!normalized) return;
  try {
    await confirm({
      title: t('focus.updateSourceConfirmTitle'),
      message: t('focus.updateSourceConfirmMessage', { url: normalized }),
      confirmLabel: t('focus.updateSaveSource'),
      cancelLabel: t('focus.cancel'),
      confirmationText: 'CHANGE',
      confirmationLabel: t('focus.updateSourceConfirmationLabel'),
      confirmationPlaceholder: 'CHANGE',
      variant: 'danger',
      action: async () => { await client.configureUpdateSource(normalized); },
    });
  } catch { /* Shared error presentation carries a failed source mutation. */ }
}

async function confirmFocusUpdate(operationId: string): Promise<void> {
  const operation = client.updateStatus.value;
  if (!operationId || operation?.operation_id !== operationId || operation.state !== 'ready') return;
  const instance = mobileInstanceName() || client.meta.value?.web_display_name || client.meta.value?.instance || location.host;
  try {
    await confirm({
      title: t('focus.updateConfirmTitle'),
      message: t('focus.updateConfirmMessage', {
        instance, origin: location.host, target: operation.target, revision: operation.resolved_commit.slice(0, 12),
      }),
      confirmLabel: t('focus.updateApply'),
      cancelLabel: t('focus.cancel'),
      variant: 'danger',
      action: async () => { await client.applyUpdate(operationId); },
    });
  } catch { /* The update owner records failure or unknown outcome. */ }
}

async function submitGoal(objective: string): Promise<void> {
  try {
    conversationPaneRef.value?.prepareTimelineMutation();
    await client.createGoal(objective);
    showGoalDialog.value = false;
  } catch { /* The shared error banner already carries the operation failure. */ }
}

async function submitReview(target: Record<string, unknown>): Promise<void> {
  try {
    conversationPaneRef.value?.prepareTimelineMutation();
    await client.review(target);
    showReviewDialog.value = false;
  } catch { /* Keep the dialog open so the target can be corrected and retried. */ }
}

const focusShell = ref<HTMLElement | null>(null);
const viewport = shallowRef<ReturnType<typeof createFocusViewport> | null>(null);
provide(focusViewportDiagnosticKey, computed(() => viewport.value?.diagnostics ?? null));
let releaseNavigation: (() => void) | undefined;

function mobileBack(): boolean {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  else if (mobilePrintPreview.value) closeMobilePrintPreview();
  else if (backFromDialog()) return true;
  else if (detailOpen.value) closeDetail();
  else if (mobileEditorExpanded.value) conversationPaneRef.value?.backFromEditor();
  else if (selectedHit.value) openConversationSearch();
  else return false;
  return true;
}

onMounted(() => {
  releaseNavigation = installMobileNavigation(mobileBack);
  loadSidebarCollapsed();
  if (focusShell.value) viewport.value = createFocusViewport(focusShell.value, readingMode);
  if (hasMobileFeature('android-update')) window.addEventListener('focus-host-about', openMobileAbout);
  if (mobileTabs) window.addEventListener('focus-host-ready', syncHostChrome);
  if (hasMobileFeature('records-v1')) window.addEventListener('focus-record-position',returnToOnlineRecord);
  if (hasMobileFeature('conversation-windows')) window.addEventListener('focus-conversation-position',landSavedPosition);
  void client.load();
});

const mobileTabs = hasMobileFeature('tabs');
const mobileConversationLayout = hasMobileFeature('conversation-layout');
const connectionLabel = mobileConversationLayout ? useMobileConnectionLabel(() => client.connection.value) : undefined;
if (mobileConversationLayout) {
  watch(() => {
    const thread = client.activeThreadId.value;
    const scope = client.api.mobileReadScope;
    if (!thread || !scope || !client.scopeReady.value || !client.activeThread.value) return;
    return { thread, scope, layout: {
      colorScheme: colorScheme.value, accent: accent.value, fontSize: uiFontSize.value,
      locale: locale.value === 'zh' ? 'zh' as const : 'en' as const, reading: readingMode.value,
      workspace: client.visibleWorkspace.value?.name ?? '', model: client.status.value.model,
      timing: !!client.api.promptTimings, exports: sessionActionCapabilities.value.export,
      width: viewportWidth.value, dock: conversationPaneRef.value?.dockHeight ?? 0,
      sidebar: sidebarCollapsed.value ? 0 : sideWidth.value,
    } };
  }, value => {
    if (value) rememberConversationLayout(value.thread, value.scope, value.layout);
  }, { immediate: true, flush: 'post' });
}
const instanceLabel = ref(mobileInstanceName());
const locationLabel = window.location.host;
const mobileAbout = ref(false);
function openMobileAbout(event: Event): void {
  if (hasWebInstancePicker.value && client.api.checkAndroidChannel) {
    event.preventDefault();
    mobileAbout.value = true;
  }
}
function openRecords(): void {
  showNarrowSwitcher.value = false;
  mobileRecords('show',{thread:client.activeThreadId.value});
}
let pendingSavedPosition: AbortController | undefined;
async function landSavedPosition(event: Event) {
  const { thread, position } = (event as CustomEvent<{thread: string; position: string}>).detail;
  if (thread !== client.activeThreadId.value) return;
  event.preventDefault();
  pendingSavedPosition?.abort();
  const intent = new AbortController();
  pendingSavedPosition = intent;
  const current = () => !intent.signal.aborted && thread === client.activeThreadId.value;
  try {
    const anchor = JSON.parse(position);
    if (anchor.reading === true) requestReadingMode();
    else if (anchor.reading === false && readingMode.value) chooseNormalMode();
    await nextTick();
    if (!current()) return;
    if (!anchor.item) {
      await conversationPaneRef.value?.returnToLiveTail();
      return;
    }
    const row = client.turns.value.find(r => r.rawTurnId === anchor.turn && r.itemId === anchor.item);
    const id = row?.id ?? await client.transcript.locate(anchor.turn, anchor.item, intent.signal);
    await nextTick();
    if (id && current()) conversationPaneRef.value?.restoreSavedPosition(id, Number(anchor.offset) || 0, anchor.chunk);
  } finally {
    if (pendingSavedPosition === intent) {
      pendingSavedPosition = undefined;
      mobileRecords('positioned', {position});
    }
  }
}
async function returnToOnlineRecord(event: Event): Promise<void> {
  const data = (event as CustomEvent).detail;
  if (!data?.target || data.thread !== client.activeThreadId.value) return;
  if (data.reading === true) requestReadingMode();
  await nextTick();
  if (data.thread === client.activeThreadId.value) await conversationPaneRef.value?.scrollToRenderedTurn(data.target);
}
function openInstancePicker(): void {
  showNarrowSwitcher.value = false;
  showMobileInstances();
}
const hasWebInstancePicker = computed(() => client.initialized.value && !!client.meta.value && currentDocumentAccessAvailable.value);
function syncHostChrome(): void { instanceLabel.value = mobileInstanceName(); showMobileWebChrome(hasWebInstancePicker.value); }
watch(hasWebInstancePicker, syncHostChrome, { flush: 'post' });

watch(client.activeThreadId, () => conversationPaneRef.value?.checkpointReading(), { flush: 'sync' });
watch(client.activeThreadId, (threadId) => {
  closeDetail();
  if (!threadId) exitReadingMode();
});
watch(currentDocumentAccessAvailable, (available) => {
  if (!available) {
    closeDetail();
    exitReadingMode();
  }
}, { flush: 'sync' });
watch(conversationSearchVisible, (visible) => {
  if (!visible && detailSelection.value?.kind === 'conversationSearch') closeDetail();
}, { flush: 'sync' });
watch(detailPayloadAvailable, (available) => {
  if (!available) closeDetail();
}, { flush: 'sync' });
watch(detailOpen, (open) => {
  if (open) void ensureDetailPanelLoaded();
}, { flush: 'sync' });

onUnmounted(() => {
  releaseNavigation?.();
  window.removeEventListener('focus-host-about', openMobileAbout);
  window.removeEventListener('focus-host-ready', syncHostChrome);
  window.removeEventListener('focus-record-position',returnToOnlineRecord);
  window.removeEventListener('focus-conversation-position',landSavedPosition);
  historyEditConfirmation?.abort();
  client.dispose();
  viewport.value?.dispose();
});
</script>

<template>
  <div ref="focusShell" class="focus-shell" :data-online-conversation="currentDocumentAccessAvailable
    && (!client.initialized.value || !client.meta.value || (client.onlineConversationLoading.value && !client.errorMessage.value)) ? 'pending' : 'ready'" :data-first-screen="client.initialized.value
    && (!currentDocumentAccessAvailable || !client.activeThreadId.value || !client.conversationLoading.value || client.turns.value.length || client.errorMessage.value) ? 'ready' : 'loading'">
    <section v-if="client.authRequired.value" class="auth-page">
      <div class="auth-page-inner">
        <div class="focus-lockup"><span>F</span><strong>Focus Web</strong></div>
        <div class="auth-copy">
          <h1>{{ t(client.outerAuthRequired.value ? 'focus.outerAuthTitle' : 'focus.authTitle') }}</h1>
          <p>{{ t(client.outerAuthRequired.value ? 'focus.outerAuthMessage' : 'focus.authMessage') }}</p>
        </div>
        <Button variant="primary" @click="client.reloadDocument">
          <Icon name="refresh" size="md" />
          {{ t('focus.reloadPage') }}
        </Button>
      </div>
    </section>

    <section v-else-if="client.initialized.value && !client.meta.value" class="auth-page">
      <div class="auth-page-inner">
        <div class="focus-lockup"><span>F</span><strong>Focus Web</strong></div>
        <div class="auth-copy">
          <h1>{{ t('focus.loadFailed') }}</h1>
          <p>{{ client.errorMessage.value }}</p>
        </div>
        <Button variant="primary" :loading="client.loading.value" @click="client.load">
          <Icon name="refresh" size="md" />
          {{ t('focus.retry') }}
        </Button>
        <button v-if="hasMobileFeature('records-v1')" class="instance-picker records-shortcut" type="button" @click="openRecords">{{ t('focus.offlineRecords') }}</button>
      </div>
    </section>

    <div
      v-else
      class="focus-app"
      :class="{
        'narrow-viewport': isNarrowViewport,
        'sidebar-collapsed': sidebarCollapsed && !isNarrowViewport,
        'reading-mode': readingMode,
      }"
    >
      <template v-if="!isNarrowViewport">
        <Sidebar
          v-show="!readingMode"
          :collapsed="sidebarCollapsed"
          :dragging="sidebarDragging"
          :col-width="sideWidth"
          :active-workspace="client.visibleWorkspace.value"
          :active-workspace-id="client.activeWorkspaceId.value"
          :sessions="client.sessions.value"
          :search-sessions="client.searchSessions.value"
          :groups="client.workspaceGroups.value"
          :active-id="client.activeThreadId.value"
          :pending-by-session="client.pendingBySession.value"
          workspace-sort-mode="recent"
          backend="v2"
          allow-create
          :allow-workspace-create="false"
          :allow-session-actions="true"
          :session-action-capabilities="sessionActionCapabilities"
          :allow-workspace-actions="false"
          :allow-workspace-reorder="false"
          @select="selectFromDirectory($event)"
          @rename="(id, title) => client.renameThread(id, title)"
          @archive="threadActions?.confirmArchiveThread($event)"
          @close-thread="client.closeThread"
          @fork="client.forkThread($event)"
          @export="threadActions?.exportThreadSummary($event)"
          @create="openWorkspaceDraft(client.activeWorkspaceId.value)"
          @create-in-workspace="openWorkspaceDraft($event)"
          @open-settings="showSettings = true"
          @collapse="toggleSidebarCollapse"
          @load-all-sessions="client.loadAllSessionsForSearch()"
        >
          <template #directory-controls>
            <button v-if="mobileTabs" class="instance-picker" type="button" @click="openInstancePicker">
              {{ t('focus.switchInstance') }}<template v-if="instanceLabel"> · {{ instanceLabel }}</template>
            </button>
            <button v-if="hasMobileFeature('records-v1')" type="button" class="instance-picker records-shortcut"
              @click="openRecords">{{ t('focus.offlineRecords') }}</button>
            <SegmentedControl
              class="directory-scope"
              :title="t('focus.openThreadsHint')"
              :model-value="client.threadScope.value"
              :options="[
                { value: 'current', label: t('focus.currentInstance') },
                { value: 'global', label: t('focus.globalThreads') },
              ]"
              size="sm"
              @update:model-value="client.setThreadScope($event as FocusThreadScope)"
            />
            <button
              type="button"
              class="runtime-details-entry"
              @click="openRuntimeDetails"
            >
              <span
                class="runtime-details-dot"
                :class="runtimeDetailsPresentation.tone"
                aria-hidden="true"
              />
              <span>{{ t('focus.runtimeDetailsTitle') }}</span>
              <span
                v-if="runtimeDetailsAttentionCount > 0"
                class="runtime-details-count"
              >{{ runtimeDetailsAttentionCount }}</span>
            </button>
          </template>
        </Sidebar>
        <ResizeHandle
          v-show="!sidebarCollapsed && !readingMode"
          class="side-handle"
          :storage-key="SIDEBAR_WIDTH_KEY"
          :default-width="SIDEBAR_DEFAULT"
          :min="SIDEBAR_MIN"
          :max="sidebarMax"
          @update:width="sessionColWidth = $event"
          @update:dragging="sidebarDragging = $event"
        />
      </template>

      <NarrowTopBar
        v-else
        v-show="!readingMode && !mobileEditorExpanded"
        :workspace="client.visibleWorkspace.value"
        :connection-label="connectionLabel"
        :session-id="client.activeThreadId.value"
        :session-title="activeSessionTitle"
        :running="client.running.value"
        :session-count="workspaceSessionCount"
        :summary-export-available="sessionActionCapabilities.export"
        :thread-data-export-available="threadDataExportAvailable"
        :reading-mode-enabled="canEnterReadingMode"
        @open-switcher="showNarrowSwitcher = true"
        @open-settings="showSettings = true"
        @export-session="threadActions?.exportThreadSummary($event)"
        @export-thread-data="threadActions?.exportThreadData($event)"
        @enter-reading-mode="enterReadingMode"
      >
        <template #instances>
          <IconButton v-if="mobileTabs" class="instance-drawer-trigger" :label="t('focus.switchInstance')" @click="openInstancePicker">
            <Icon name="panel-expand" size="lg" />
          </IconButton>
        </template>
        <template #utility-actions>
          <IconButton
            class="runtime-details-narrow-trigger"
            size="lg"
            :label="t('focus.runtimeDetailsOpen')"
            @click="openRuntimeDetails"
          >
            <Icon name="info" size="lg" />
            <span
              class="runtime-details-dot"
              :class="runtimeDetailsPresentation.tone"
              aria-hidden="true"
            />
          </IconButton>
        </template>
      </NarrowTopBar>

      <main class="focus-main">
        <div v-if="!readingMode" v-show="!mobileEditorExpanded" class="conversation-toolbar">
          <div v-if="!isNarrowViewport && sidebarCollapsed" class="collapsed-sidebar-actions">
            <IconButton
              class="sidebar-toggle-btn"
              size="sm"
              :label="t('sidebar.expandSidebar')"
              @click="toggleSidebarCollapse"
            >
              <Icon name="panel-expand" />
            </IconButton>
            <IconButton
              class="runtime-details-collapsed-trigger"
              size="sm"
              :label="t('focus.runtimeDetailsOpen')"
              @click="openRuntimeDetails"
            >
              <Icon name="info" size="sm" />
              <span
                class="runtime-details-dot"
                :class="runtimeDetailsPresentation.tone"
                aria-hidden="true"
              />
            </IconButton>
          </div>
          <FocusPromptTimingHistory v-if="client.api.promptTimings"
            :store="client.api.promptTimings" :thread-id="client.activeThreadId.value" />
          <div v-if="isNarrowViewport" ref="promptHistoryHost" class="prompt-history-host" />
        </div>
        <ReadingModeControls
          v-if="readingMode"
          :connection-label="connectionLabel"
          :narrow-viewport="isNarrowViewport"
          :session-title="activeSessionTitle"
          :session-id="client.activeThreadId.value"
          :switcher-open="showNarrowSwitcher"
          :prompt-history-disabled="!client.activeThreadId.value || client.conversationLoading.value"
          :summary-export-available="sessionActionCapabilities.export"
          :thread-data-export-available="threadDataExportAvailable"
          :export-disabled="client.conversationLoading.value || client.summaryExporting.value || client.threadDataExporting.value"
          :runtime-details-tone="runtimeDetailsPresentation.tone"
          :runtime-details-open="detailTarget === 'runtimeDetails'"
          @exit="chooseNormalMode"
          @switch-session="showNarrowSwitcher = true"
          @prompt-history="conversationPaneRef?.openPromptHistory()"
          @export-session="threadActions?.exportThreadSummary($event)"
          @export-thread-data="threadActions?.exportThreadData($event)"
          @open-runtime-details="openReadingRuntimeDetails"
          @open-settings="openReadingSettings"
        >
          <template #instances>
            <IconButton v-if="mobileTabs" class="instance-drawer-trigger" :label="t('focus.switchInstance')" @click="openInstancePicker">
              <Icon name="panel-expand" size="lg" />
            </IconButton>
          </template>
        </ReadingModeControls>
        <FocusPrimaryNotices
          v-if="!readingMode || client.errorPresentation.value.threadId || client.snapshot.value?.resume_required"
          :resume-required="client.snapshot.value?.resume_required"
          @resume-goal="confirmGoalResume"
          @reopen="client.selectThread"
          @retry-read="client.retryThreadRead"
          @view-archived="showArchived = true; showSettings = true"
          :document-reload-required="client.documentReloadRequired.value"
          :document-unregistered="client.documentFailure.value === 'document_unregistered'"
          :projection-stale="client.snapshotInvalidated.value"
          :projection-reloading="client.reloadInFlight.value"
          :backend-reset-outcome-unknown="client.backendResetOutcomeUnknown.value"
          :error="client.errorPresentation.value"
          :prompt-result-notices="client.promptResultNotices.value"
          :fork-note="client.forkNote.value"
          :history-edit-prompt="client.historyEditPrompt.value"
          :primary-runtime-errors="runtimeDetailsPresentation.primaryRuntimeErrors"
          :unknown-submission-drafts="client.unknownSubmissionDrafts.value"
          :unknown-process-local-mutations="client.unknownProcessLocalMutations.value"
          :unknown-lifecycle-mutations="client.unknownLifecycleMutations.value"
          :mutation-busy-by-thread="client.mutationBusyByThread.value"
          :connection="client.connection.value"
          :can-recover-unknown-submission="canRecoverUnknownSubmission"
          @reload="client.reloadDocument"
          @reload-projection="client.reloadAll"
          @dismiss-prompt-result-notice="client.dismissPromptResultNotice($event)"
          @dismiss-fork-note="client.dismissForkNote($event)"
          @restore-history-edit-prompt="restoreHistoryEditPrompt"
          @open-runtime-details="openRuntimeDetails"
          @retry-unknown-submission="retryUnknownSubmission"
          @discard-unknown-submission="client.discardUnknownSubmission($event)"
          @unlock-process-local-mutation="confirmProcessLocalMutationDiscard($event.threadId, $event.operation)"
          @verify-lifecycle-mutation="client.verifyUnknownLifecycleMutation($event)"
          @unlock-lifecycle-mutation="client.unlockUnknownLifecycleMutation($event)"
        />

        <FocusTransientNotice ref="transientNotice" :reading-mode="readingMode" />
        <ConversationPane
          ref="conversationPaneRef"
          :narrow-viewport="isNarrowViewport"
          :composer-send-shortcut="composerSendShortcutPreference.shortcut.value"
          :reading-mode="readingMode"
          :reading-mode-enabled="canEnterReadingMode"
          :turns="client.turns.value"
          :message-access="client.messageAccess.value"
          :session-id="client.activeThreadId.value"
          :composer-session-id="client.composerScopeId.value"
          :history-edit-available="!client.snapshot.value?.resume_required && client.connection.value === 'connected' && !client.actionBusy.value && !client.historyEditPrompt.value"
          :composer-ready="client.scopeReady.value && !client.snapshot.value?.resume_required"
          :approvals="client.pendingApprovals.value"
          :tasks="client.tasks.value"
          :status="client.status.value"
          :thinking="client.composerThinking.value"
          :models="client.models.value"
          :composer-model-settings-hint="activeNextTurnSettingsHint"
          :questions="client.questions.value"
          :pending-question-actions="client.pendingQuestionActions.value"
          :pending-approval-actions="client.pendingApprovalActions.value"
          :interaction-enabled="client.connection.value === 'connected' && !client.snapshot.value?.resume_required"
          :running="client.running.value"
          :interrupt-enabled="client.canInterrupt.value"
          :turn-active="client.running.value"
          :working="client.running.value"
          :starting="client.starting.value"
          :draft-create-outcome-unknown="client.unknownThreadCreateDraftExists.value"
          :file-reload-key="client.activeThreadId.value || 'draft'"
          :session-loading="client.conversationLoading.value"
          :transcript-error="client.transcript.error.value"
          :has-newer-messages="client.transcript.hasNewer.value"
          :saved-transcript="client.transcript.showingSaved.value"
          :continuous-transcript="client.transcript.enabled.value || client.transcript.showingSaved.value"
          :update-transcript-viewport="client.transcript.updateViewport"
          thread-bookmarks
          :load-newer-messages="client.transcript.newer"
          @open-full-content="openTranscriptTool"
          @retry-transcript="client.transcript.retry()"
          :has-more-messages="client.historyHasMore.value"
          :loading-more="client.loadingMore.value"
          :loading-more-error="client.loadingMoreError.value"
          :viewing-history="client.viewingHistory.value"
          :load-older-messages="client.loadOlderMessages"
          :return-to-live-tail="client.returnToLiveTail"
          :tail-context="client.connection.value === 'connected' ? client.transcript.tailContext.value : null"
          :cancel-tail-context="client.transcript.cancelTailContext"
          :tail-filled="client.transcript.tailFilled"
          :measure-tail="client.transcript.measureTail"
          :finish-latest="client.transcript.finishLatest"
          :load-tool-members="client.transcript.loadToolMembers"
          :workspace-name="client.visibleWorkspace.value?.name"
          :workspace-root="client.visibleWorkspace.value?.root ?? client.status.value.cwd"
          :workspaces="client.workspacesView.value"
          :active-workspace-id="client.activeWorkspaceId.value"
          :session-title="activeSessionTitle"
          :conversation-toc="true"
          :conversation-toc-host="promptHistoryHost"
          :conversation-toc-items="client.historyOutline.value"
          :conversation-toc-truncated="client.historyOutlineTruncated.value"
          :conversation-toc-has-more="client.historyOutlineHasMore.value"
          :conversation-toc-loading-more="client.historyOutlineLoading.value"
          :load-more-conversation-toc="client.loadMoreHistoryOutline"
          :set-conversation-toc-visible="client.setHistoryOutlineVisible"
          :resolve-conversation-toc-target="resolveConversationTocTarget"
          :cancel-conversation-toc-target="client.cancelHistoryPromptTarget"
          :conversation-search-visible="conversationSearchVisible"
          :composer-capabilities="composerCapabilities"
          :defer-submit-clear="true"
          :upload-image="client.meta.value?.capabilities.attachments ? client.uploadAttachment : undefined"
          :download-file="client.downloadAttachment"
          :session-actions="true"
          :session-action-capabilities="sessionActionCapabilities"
          :thread-data-export-available="threadDataExportAvailable"
          :allow-workspace-create="false"
          :tool-diff-panel="true"
          :tool-detail-available="client.toolDetailAvailable.value"
          :tool-detail-target="toolDetailTool"
          @select-workspace="openWorkspaceDraft($event)"
          @submit="handleSubmit"
          @approval="(requestId, response) => client.respondApproval(requestId, response)"
          @answer="(requestId, response) => client.respondQuestion(requestId, response)"
          @dismiss="client.dismissQuestion($event)"
          @interrupt="client.interrupt"
          @compact="client.compact"
          @set-thinking="client.setThinking($event)"
          @pick-model="showModelPicker = true"
          @select-model="client.selectModel($event)"
          @open-thinking="openThinking"
          @open-file="fileDownloadDialog?.open($event.path, client.activeThread.value?.cwd ?? '', $event.line, $event.anchor)"
          @open-media="openMedia"
          @open-tool-diff="openToolDiff"
          @open-agent="openAgent"
          @search-conversation="openConversationSearch"
          @edit-prompt="confirmHistoryEditPrompt"
          @rename-session="(id, title) => client.renameThread(id, title)"
          @archive-session="threadActions?.confirmArchiveThread($event)"
          @fork-session="client.forkThread($event)"
          @export-session="threadActions?.exportThreadSummary($event)"
          @export-thread-data="threadActions?.exportThreadData($event)"
          @review-session="showReviewDialog = true"
          @goal-session="showGoalDialog = true"
          @enter-reading-mode="enterReadingMode"
          @exit-reading-mode="chooseNormalMode"
          @mobile-editor-expanded-change="mobileEditorExpanded = $event"
        >
          <template #searchBar>
            <SearchReadingBar v-if="selectedHit && !detailTarget" :occurrence="selectedHit"
              :previous="selectedIndex > 0 || searchView.previous"
              :next="selectedIndex + 1 < (searchPage?.occurrences.length ?? 0) || !!searchPage?.next_cursor"
              :loading="client.conversationSearchLoading.value" @pause="client.pauseSearch"
              @step="stepSearch" @results="openConversationSearch" @exit="closeDetail" />
          </template>
        </ConversationPane>
      </main>

      <ResizeHandle
        v-if="detailOpen && !detailPanelFullscreen"
        class="detail-handle"
        :storage-key="STORAGE_KEYS.detailPanelWidth"
        :default-width="FOCUS_DETAIL_PANEL_DEFAULT"
        :min="FOCUS_DETAIL_PANEL_MIN"
        :max="detailPanelMax"
        reverse
        :aria-label="t('focus.resizeDetailPanelAria')"
        @update:width="detailPanelWidth = $event"
      />

      <aside
        v-if="detailOpen"
        class="focus-detail"
        :class="{ fullscreen: detailPanelFullscreen }"
        :style="detailPanelStyle"
        role="complementary"
        :aria-label="t('layout.detailPanelAria')"
      >
        <div
          v-if="detailPanelLoadState !== 'ready' || !focusDetailPanel"
          class="focus-detail-load-state"
          :role="detailPanelLoadState === 'error' ? 'alert' : 'status'"
        >
          <div class="focus-detail-load-header">
            <strong>{{ t('layout.detailPanelAria') }}</strong>
            <IconButton
              size="sm"
              :label="t('tasks.closePanel')"
              @click="closeDetail"
            >
              <Icon name="close" size="sm" />
            </IconButton>
          </div>
          <p>
            {{ t(detailPanelLoadState === 'error' ? 'focus.detailLoadFailed' : 'focus.detailLoading') }}
          </p>
          <Button
            v-if="detailPanelLoadState === 'error'"
            size="sm"
            variant="secondary"
            @click="client.reloadDocument"
          >
            {{ t('focus.reloadPage') }}
          </Button>
        </div>
        <component
          :is="focusDetailPanel"
          v-else-if="detailTarget"
          :target="detailTarget"
          :runtime-details-presentation="runtimeDetailsPresentation"
          :goal="client.goal.value"
          :can-control-goal="sessionActionCapabilities.goal"
          :action-busy="client.actionBusy.value"
          :error-message="client.errorPresentation.value.message"
          :thinking-text="thinkingText"
          :tool="toolDetailTool"
          :tool-detail="selectedToolDetail"
          :tool-detail-change-index="selectedToolDetailChangeIndex"
          :tool-detail-loading="client.toolDetailLoading.value"
          :tool-detail-error="client.toolDetailError.value"
          :tool-detail-scan-status="client.toolDetailScanStatus.value"
          :tool-detail-scanned-items="client.toolDetailScannedItems.value"
          :tool-detail-unavailable-reason="client.toolDetailUnavailableReason.value"
          :conversation-search-unavailable-reason="client.conversationSearchUnavailableReason.value"
          :conversation-search-loading="client.conversationSearchLoading.value"
          :conversation-search-error="client.conversationSearchError.value"
          :conversation-search-page="client.conversationSearchPage.value"
          :search-view="searchView"
          :media-target="mediaTarget"
          :agent-member="agentMember"
          @close="closeDetail"
          @control-goal="$event === 'resume' && conversationPaneRef?.prepareTimelineMutation();
            client.controlGoal($event)"
          @cancel-tool-detail="client.cancelToolDetail"
          @retry-tool-detail="retryToolDetail"
          @search-conversation="searchConversation"
          @change-search-page="client.changeSearchPage"
          @pause-search="client.pauseSearch"
          @select-conversation-search-occurrence="selectConversationSearchOccurrence"
        />
      </aside>

      <ModelPicker
        v-if="showModelPicker"
        :models="client.models.value"
        :current="client.selectedModelId.value"
        :starred-ids="[]"
        :loading="false"
        :unavailable="false"
        :settings-hint="activeNextTurnSettingsHint"
        @select="client.selectModel($event); showModelPicker = false"
        @toggle-star="() => undefined"
        @close="showModelPicker = false"
      />

      <FocusSettingsSurface
        v-model:open="showSettings"
        :show-archived="showArchived"
        :client="client"
        :color-scheme="colorScheme"
        :activity-favicon-enabled="activityFaviconPreference.enabled.value"
        :composer-send-shortcut="composerSendShortcutPreference.shortcut.value"
        :set-color-scheme="setColorScheme"
        :set-activity-favicon-enabled="activityFaviconPreference.setEnabled"
        :set-composer-send-shortcut="composerSendShortcutPreference.setShortcut"
        :confirm-backend-reset="confirmBackendReset"
        :confirm-update-source="confirmUpdateSource"
        :confirm-focus-update="confirmFocusUpdate"
      />

      <FocusFullContentDialog :text="client.transcript.fullText.value"
        :tool="client.transcript.fullTool.value"
        :loading="client.transcript.fullLoading.value" :error="client.transcript.fullError.value"
        @close="client.transcript.closeFull()" @refresh="client.transcript.refreshFull()" />
      <FocusGoalDialog
        v-model:open="showGoalDialog"
        :objective="client.goal.value?.objective"
        :loading="client.actionBusy.value"
        :enabled="client.connection.value === 'connected'"
        @submit="submitGoal"
      />

      <FocusReviewDialog
        v-model:open="showReviewDialog"
        :loading="client.actionBusy.value"
        :enabled="client.connection.value === 'connected'"
        @submit="submitReview"
      />

      <FocusMobileAbout
        v-if="mobileAbout && client.api.checkAndroidChannel"
        :check="channel => client.api.checkAndroidChannel!(channel)"
        :instance="instanceLabel || locationLabel"
        @close="mobileAbout = false"
      />
      <NarrowSwitcherSheet
        v-if="isNarrowViewport || readingMode"
        v-model="showNarrowSwitcher"
        :groups="client.workspaceGroups.value"
        :active-workspace-id="client.activeWorkspaceId.value"
        :active-id="client.activeThreadId.value"
        :attention-by-workspace="attentionByWorkspace"
        :allow-create="!readingMode"
        :allow-workspace-create="false"
        :allow-session-actions="!readingMode"
        :allow-workspace-actions="false"
        @select="selectFromDirectory($event)"
        @create="openWorkspaceDraft(client.activeWorkspaceId.value)"
        @create-in-workspace="openWorkspaceDraft($event)"
        @rename="(id, title) => client.renameThread(id, title)"
        @export="threadActions?.exportThreadSummary($event)"
        @archive="threadActions?.confirmArchiveThread($event)"
        @close-thread="client.closeThread"
        @fork="client.forkThread($event)"
      >
        <template #controls>
          <button v-if="hasMobileFeature('records-v1')" class="instance-picker records-shortcut" type="button"
            @click="openRecords">{{ t('focus.offlineRecords') }}</button>
          <SegmentedControl
            class="directory-scope narrow-scope"
            :title="t('focus.openThreadsHint')"
            :model-value="client.threadScope.value"
            :options="[
              { value: 'current', label: t('focus.currentInstance') },
              { value: 'global', label: t('focus.globalThreads') },
            ]"
            size="sm"
            @update:model-value="client.setThreadScope($event as FocusThreadScope)"
          />
        </template>
      </NarrowSwitcherSheet>
    </div>

    <FocusThreadActions
      ref="threadActions"
      :client="client"
      :confirm="confirm"
      :notify="showTransientNotice"
    />
    <FocusFileDownloadDialog ref="fileDownloadDialog" :api="client.api" :saves="client.fileSaves" />
    <Teleport v-if="mobilePrintPreview" to="body">
      <div id="focus-mobile-print">
        <SummaryPrintApp :preview="mobilePrintPreview" @close="closeMobilePrintPreview" />
      </div>
    </Teleport>
    <ConfirmDialogHost />

    <Transition name="gload-fade">
      <GlobalLoading
        v-if="!client.initialized.value"
        :issue="client.errorMessage.value"
        :reading-mode-requested="pendingReadingModeIntent"
        @request-reading-mode="requestReadingMode"
      />
    </Transition>
  </div>
</template>

<style src="./conversationLayout.css"></style>
<style scoped>
.instance-picker {
  width: 100%;
  padding: 8px 12px;
  color: var(--color-text);
  text-align: start;
  font: inherit;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.focus-app > .side { grid-column: 1; }
.side-handle { grid-column: 2; }
.detail-handle { grid-column: 4; }
.focus-detail {
  grid-column: 5;
  width: min(440px, 42vw);
  min-width: 320px;
  height: 100%;
  border-left: 1px solid var(--color-line);
  background: var(--color-surface);
}
.focus-detail.fullscreen {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  width: auto;
  min-width: 0;
  border-left: 0;
}
.focus-detail-load-state {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3);
}
.focus-detail-load-header {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}
.focus-detail-load-state p {
  margin: 0;
  color: var(--color-text-secondary);
}
.runtime-details-entry {
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text-muted);
  cursor: pointer;
  font: inherit;
  text-align: left;
}
.runtime-details-entry:hover { color: var(--color-text); background: var(--color-surface-sunken); }
.runtime-details-entry:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.runtime-details-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: var(--radius-full);
  background: var(--color-text-faint);
}
.runtime-details-dot.advisory { background: var(--color-warning); }
.runtime-details-dot.danger { background: var(--color-danger); }
.runtime-details-count {
  min-width: 18px;
  margin-left: auto;
  padding: 1px 5px;
  border-radius: var(--radius-full);
  background: var(--color-surface-sunken);
  color: var(--color-text);
  font-size: var(--text-xs);
  text-align: center;
}
.runtime-details-collapsed-trigger {
  background: var(--color-surface-raised);
  border-color: var(--color-line);
  box-shadow: var(--shadow-xs);
}
.runtime-details-collapsed-trigger,
.runtime-details-narrow-trigger {
  position: relative;
}
.runtime-details-narrow-trigger .runtime-details-dot,
.runtime-details-collapsed-trigger .runtime-details-dot {
  position: absolute;
  top: 3px;
  right: 3px;
}
.directory-scope {
  width: 100%;
  margin: 0 0 var(--space-2);
}
.narrow-scope { padding-inline: var(--space-2); }
.auth-page {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
}
.auth-page-inner {
  width: min(440px, 100%);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-5);
}
.focus-lockup {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  color: var(--color-text);
  font-size: var(--text-xl);
}
.focus-lockup span {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 32px;
  border-radius: var(--radius-md);
  background: var(--color-accent);
  color: var(--color-text-on-accent);
  font-size: var(--text-base);
  font-weight: 500;
}
.focus-lockup strong { font-weight: 500; }
.auth-copy { display: flex; flex-direction: column; gap: var(--space-2); }
.auth-copy h1 {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-2xl);
  font-weight: 500;
  letter-spacing: 0;
}
.auth-copy p {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: var(--leading-relaxed);
}
.gload-fade-leave-active { transition: opacity var(--duration-slow) var(--ease-out); }
.gload-fade-leave-to { opacity: 0; }
@media (min-width: 641px) {
  .focus-app.reading-mode :deep(.sheet-panel) {
    align-self: center;
    width: min(560px, calc(100vw - 32px));
    margin-bottom: 16px;
    border: 1px solid var(--color-line);
    border-radius: var(--radius-xl);
  }
}
</style>
