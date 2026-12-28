import type { ArchivedBatchActions } from './archived-batch';
import { computed, ref } from 'vue';
import type { ComputedRef, Ref } from 'vue';
import type { ApprovalResponse, PromptAttachment, QuestionResponse } from '../../types';
import type { UploadedAttachment } from '../../composables/useAttachmentUpload';
import type { FocusWebApiPort } from '../api';
import type { ClientIntentClock } from '../clientIntentClock';
import type { PendingQuestionAction } from '../client-state/pending-request-actions';
import type {
  UnknownLifecycleMutation,
  UnknownMutationSnapshotReceipt,
  UnknownProcessLocalMutation,
} from '../client-state/thread-mutations';
import type {
  ConfirmedWriterScopeReceipt,
  FocusNavigationProfile,
} from '../focusNavigationProfile';
import type { FocusProjectionSync } from '../focusProjectionSync';
import {
  FocusApiError,
  type FocusForkResult,
  type FocusHistoryEditPrompt,
  type FocusMeta,
  type FocusMutationDisposition,
  type FocusPromptResultReceipt,
  type FocusThreadSnapshot,
  type FocusThreadSummary,
} from '../types';
import { createWebPromptMutationId } from '../webPromptMutation';
import {
  createFirstPromptPossiblySentDraft,
  createUnknownSubmissionDraftStore,
  THREAD_CREATE_FIRST_PROMPT_OPERATION,
  type UnknownSubmissionDraft,
  type UnknownSubmissionHandoff,
} from '../webPromptMutationRecovery';
import type { WebPromptResultLocator } from '../webPromptResultLocators';
import {
  FocusPromptError,
  webPromptTransportDiagnostic,
  type WebPromptDiagnostic,
} from '../webPromptDiagnostic';
import { createPromptResults, type PromptResultNotice } from './prompt-results';
import { createPendingRequestResponses } from './pending-request-responses';
import {
  createThreadMutationActions,
} from './thread-mutation-actions';

export type {
  UnknownSubmissionCommit,
  UnknownSubmissionDraft,
  UnknownSubmissionHandoff,
  UnknownSubmissionRecoveryPhase,
} from '../webPromptMutationRecovery';

type PossiblySentRetryResult = UnknownSubmissionDraft & {
  handoffReason: 'possibly_sent';
  hadAttachments: boolean;
  recoveryRecordState: 'removed' | 'locked_removal_failed';
};

export type UnknownSubmissionRetryResult = PossiblySentRetryResult;

export type {
  UnknownLifecycleMutation,
  UnknownProcessLocalMutation,
} from '../client-state/thread-mutations';

export type FocusPromptMessageKey =
  | 'promptKnownNoEffect'
  | 'promptThreadStateUnconfirmed'
  | 'promptKnownNoEffectAfterReload'
  | 'promptOutcomeUnknown'
  | 'promptPending'
  | 'promptAttachmentRollbackFailed'
  | 'promptIdentityUnavailable'
  | 'promptResultUnavailable';

type FocusMutationApiPort = Pick<
  FocusWebApiPort,
  | 'clientId'
  | 'renameThread'
  | 'forkThread'
  | 'readHistoryEditPrompt'
  | 'revertThread'
  | 'compactThread'
  | 'startReview'
  | 'setGoal'
  | 'clearGoal'
  | 'closeThread'
  | 'archiveThread'
  | 'unarchiveThread'
  | 'deleteThread'
  | 'prepareArchivedBatch'
  | 'stepArchivedBatch'
  | 'uploadAttachment'
  | 'startThread'
  | 'submitPrompt'
  | 'readPromptResult'
  | 'resolveUnknownMutation'
  | 'verifyUnknownLifecycleMutation'
  | 'interrupt'
  | 'respondRequest'
>;

export interface FocusMutationActionsOptions {
  api: FocusMutationApiPort;
  intentClock: ClientIntentClock;
  navigation: Pick<
    FocusNavigationProfile,
    | 'activeThreadId'
    | 'scopeReady'
    | 'scopeReceipt'
    | 'scopeReceiptIsCurrent'
    | 'confirmUnconfirmedThread'
    | 'captureNavigationStateFloor'
    | 'navigationStateFloorIsCurrent'
    | 'requireNavigationRepair'
    | 'clearToRepairDraft'
    | 'isDisposed'
  >;
  projection: Pick<
    FocusProjectionSync,
    | 'snapshot'
    | 'snapshotInvalidated'
    | 'refreshThreads'
    | 'refreshArchivedThreads'
    | 'refreshActiveThread'
    | 'settleUnarchivedThread'
    | 'settleDeletedThread'
    | 'installGoalResult'
    | 'invalidateWireProjection'
  >;
  connection: Readonly<Ref<string>>;
  reconnectEventTransport(): void;
  activeThread: Readonly<Ref<FocusThreadSummary | null>>;
  canCompact: Readonly<Ref<boolean>>;
  attachmentsAreAvailable(): boolean;
  defaultDraftWorkspace(): string;
  promptMessage(key: FocusPromptMessageKey, values?: { reason: string; threadStatus?: string }): string;
  reportError(error: unknown): void;
  reportFatalError(error: unknown): boolean;
  clearError(): void;
  clearPromptError(locator: WebPromptResultLocator): void;
}

export interface FocusMutationActions {
  readonly starting: Readonly<Ref<boolean>>;
  readonly actionBusy: Readonly<Ref<boolean>>;
  readonly mutationBusyByThread: ComputedRef<Record<string, true>>;
  readonly unknownLifecycleMutations: ComputedRef<UnknownLifecycleMutation[]>;
  readonly unknownProcessLocalMutations: ComputedRef<UnknownProcessLocalMutation[]>;
  readonly unknownSubmissionDraft: Readonly<Ref<UnknownSubmissionDraft | null>>;
  readonly unknownSubmissionDrafts: ComputedRef<UnknownSubmissionDraft[]>;
  readonly running: ComputedRef<boolean>;
  readonly owner: ComputedRef<FocusThreadSummary['owner']>;
  readonly canSubmit: ComputedRef<boolean>;
  readonly unknownThreadCreateDraftExists: ComputedRef<boolean>;
  readonly canRetryUnknownSubmission: ComputedRef<boolean>;
  readonly canInterrupt: ComputedRef<boolean>;
  readonly pendingApprovalActions: ComputedRef<Record<string, true>>;
  readonly pendingQuestionActions: ComputedRef<Record<string, PendingQuestionAction>>;
  installInitialState(initialMeta: FocusMeta): void;
  readonly promptResultNotices: ComputedRef<PromptResultNotice[]>;
  dismissPromptResultNotice(mutationId: string): void;
  reconcilePromptResultsForThread(threadId: string, supersedePending?: boolean): Promise<void>;
  captureUnknownMutationSnapshot(threadId: string): UnknownMutationSnapshotReceipt;
  reconcileUnknownMutation(
    receipt: UnknownMutationSnapshotReceipt,
    mutation: FocusThreadSnapshot['mutation_unknown'],
  ): boolean;
  settleUnknownMutationFromEvent(
    threadId: string,
    mutationId: string,
    operation: string,
    disposition: FocusMutationDisposition,
  ): void;
  renameThread(threadId: string, name: string): Promise<void>;
  forkThread(threadId: string): Promise<FocusForkResult | null>;
  editPrompt(threadId: string, target: { turn_id: string; item_id: string },
    retainOriginal: (prompt: FocusHistoryEditPrompt) => void): Promise<boolean>;
  compact(): Promise<void>;
  review(target: Record<string, unknown>): Promise<void>;
  createGoal(objective: string): Promise<void>;
  controlGoal(action: 'pause' | 'resume' | 'cancel'): Promise<void>;
  closeThread(threadId: string): Promise<boolean>;
  archiveThread(threadId: string): Promise<boolean>;
  unarchiveThread(threadId: string): Promise<boolean>;
  deleteThread(threadId: string, confirmation: string): Promise<boolean>;
  readonly archivedBatch: ArchivedBatchActions;
  uploadAttachment(file: Blob, name?: string): Promise<UploadedAttachment | null>;
  submit(
    text: string,
    attachments?: PromptAttachment[],
    retainTextWithoutAttachments?: () => boolean,
  ): Promise<boolean>;
  discardUnknownSubmission(attemptKey?: string): Promise<void>;
  takeUnknownSubmissionForRetry(
    handoff: UnknownSubmissionHandoff,
    attemptKey?: string,
  ): Promise<UnknownSubmissionRetryResult | null>;
  verifyUnknownLifecycleMutation(threadId: string): Promise<void>;
  unlockUnknownLifecycleMutation(threadId: string): Promise<void>;
  discardUnknownProcessLocalMutation(threadId: string): Promise<void>;
  interrupt(): Promise<void>;
  respondApproval(
    actionToken: string,
    response: ApprovalResponse & { actionId?: string },
  ): Promise<void>;
  respondQuestion(actionToken: string, response: QuestionResponse): Promise<void>;
  dismissQuestion(actionToken: string): Promise<void>;
  dispose(): void;
}

function exactNonEmptyString(value: unknown): string {
  return typeof value === 'string' && value !== '' && value === value.trim()
    ? value
    : '';
}

function decodeFirstPromptUnknownThreadId(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const details = value as Record<string, unknown>;
  const keys = Object.keys(details).sort();
  if (keys.length !== 2 || keys[0] !== 'operation' || keys[1] !== 'thread_id'
    || details.operation !== 'prompt') return '';
  return exactNonEmptyString(details.thread_id);
}

export function isLocalPossiblySentDraft(
  draft: UnknownSubmissionDraft | null | undefined,
): draft is UnknownSubmissionDraft {
  return !!draft
    && draft.attemptKind === 'thread_create_first_prompt'
    && draft.operation === THREAD_CREATE_FIRST_PROMPT_OPERATION
    && draft.recoveryPhase === 'possibly_sent';
}

export function createFocusMutationActions(
  options: FocusMutationActionsOptions,
): FocusMutationActions {
  const {
    api,
    navigation,
    projection,
  } = options;
  const starting = ref(false);
  const actionBusy = ref(false);
  const unknownSubmissionDraftStore = createUnknownSubmissionDraftStore();
  const promptResults = createPromptResults({
    api, navigation, connection: options.connection, snapshot: projection.snapshot,
    submitting: starting,
    reconnectEventTransport: options.reconnectEventTransport,
    invalidateWireProjection: projection.invalidateWireProjection,
    promptMessage: options.promptMessage,
    clearPromptError: options.clearPromptError,
    reportFatalError: options.reportFatalError,
  });
  let unknownSubmissionActionKey: string | null = null;
  let disposed = false;
  const {
    threadMutations,
    captureUnknownMutationSnapshot,
    reconcileUnknownMutation,
    rememberProcessLocalUnknownFromError,
    closeThread,
    archiveThread,
    unarchiveThread,
    deleteThread,
    archivedBatch,
    verifyUnknownLifecycleMutation,
    unlockUnknownLifecycleMutation,
    discardUnknownProcessLocalMutation,
  } = createThreadMutationActions(options, { isDisposed, reportMutationSettlementError });
  const {
    pendingRequestActions,
    respondApproval,
    respondQuestion,
    dismissQuestion,
  } = createPendingRequestResponses(options, { isDisposed, reportErrorIfCurrent });

  const running = computed(() => (
    options.activeThread.value?.status === 'active' || !!projection.snapshot.value?.active_turn_id
  ));
  const owner = computed<FocusThreadSummary['owner']>(() => options.activeThread.value?.owner ?? {
    kind: 'none', holder_id: '', relation: 'none', label: 'No active writer',
  });
  const unknownSubmissionDrafts = unknownSubmissionDraftStore.drafts;
  const unknownSubmissionDraft = computed<UnknownSubmissionDraft | null>(() => {
    return unknownSubmissionDraftStore.forThread(navigation.activeThreadId.value);
  });
  const unknownThreadCreateDraftExists = computed(() => (
    unknownSubmissionDrafts.value.some((draft) => (
      draft.operation === THREAD_CREATE_FIRST_PROMPT_OPERATION
    ))
  ));
  const canSubmit = computed(() => {
    // Snapshot freshness is presentation state, not mutation admission. A
    // direct prompt POST carries its own scope/identity receipt and the
    // server validates the current turn at prepare time, so a failed or
    // in-flight projection reload must not strand the Composer. Lifecycle
    // and navigation repair still fence writes through scopeReady below.
    return options.connection.value === 'connected'
      && navigation.scopeReady.value
      && !projection.snapshot.value?.resume_required
      && (
        navigation.activeThreadId.value !== ''
        || !unknownThreadCreateDraftExists.value
      )
      && !threadMutations.isBusy(navigation.activeThreadId.value);
  });
  const canRetryUnknownSubmission = computed(() => {
    const draft = unknownSubmissionDraft.value;
    const localPossiblySent = isLocalPossiblySentDraft(draft);
    return draft?.recoveryBlocked === false
      && (options.connection.value === 'connected' || localPossiblySent)
      && !!draft.threadId.trim()
      && localPossiblySent;
  });
  const canInterrupt = computed(() => (
    options.connection.value === 'connected'
    && navigation.scopeReady.value
    && !projection.snapshot.value?.resume_required
    && !!navigation.activeThreadId.value
  ));

  function isDisposed(): boolean {
    return disposed || navigation.isDisposed;
  }

  function reportErrorIfCurrent(error: unknown, current = true): boolean {
    if (isDisposed()) return false;
    if (options.reportFatalError(error)) return true;
    if (!current) return false;
    options.reportError(error);
    return true;
  }

  function reportMutationSettlementError(error: unknown, current: boolean): void {
    if (error instanceof FocusApiError && error.code === 'mutation_replaced') {
      projection.invalidateWireProjection();
    }
    reportErrorIfCurrent(error, current);
  }

  function beginUnknownSubmissionAction(attemptKey: string): string | null {
    if (unknownSubmissionActionKey !== null
      || !unknownSubmissionDraftStore.has(attemptKey)) return null;
    unknownSubmissionActionKey = attemptKey;
    return attemptKey;
  }

  function unknownSubmissionActionIsCurrent(attemptKey: string): boolean {
    return unknownSubmissionActionKey === attemptKey
      && unknownSubmissionDraftStore.has(attemptKey);
  }

  function finishUnknownSubmissionAction(attemptKey: string): void {
    if (unknownSubmissionActionKey === attemptKey) {
      unknownSubmissionActionKey = null;
    }
  }

  function clearUnknownSubmissionDraftIfCurrent(
    attemptKey: string,
  ): boolean {
    if (!unknownSubmissionDraftStore.has(attemptKey)) return true;
    if (!unknownSubmissionActionIsCurrent(attemptKey)) return false;
    return removeUnknownSubmissionDraft(attemptKey);
  }

  function reportRecoveryDraftRemovalFailure(): void {
    options.reportError(new Error(
      'Focus could not durably remove the browser recovery record.',
    ));
  }

  function reportFirstPromptPersistenceFailure(threadId: string): void {
    options.reportError(new Error(
      `Focus could not durably record the possibly-sent first prompt for created thread ${threadId}. `
      + 'The original draft remains in the Composer; inspect that thread before submitting again.',
    ));
  }

  function saveUnknownSubmissionDraft(
    draft: UnknownSubmissionDraft,
    requireDurable = false,
  ): boolean {
    return !isDisposed() && unknownSubmissionDraftStore.save(draft, requireDurable);
  }

  function removeUnknownSubmissionDraft(attemptKey: string): boolean {
    return !isDisposed() && unknownSubmissionDraftStore.remove(attemptKey);
  }

  function installInitialState(initialMeta: FocusMeta): void {
    if (isDisposed()) return;
    unknownSubmissionDraftStore.install(api.clientId);
    threadMutations.installUnknownFromMeta(initialMeta);
  }

  function settleUnknownMutationFromEvent(
    threadId: string,
    mutationId: string,
    operation: string,
    disposition: FocusMutationDisposition,
  ): void {
    if (isDisposed()) return;
    threadMutations.settleUnknownFromEvent(
      threadId,
      mutationId,
      operation,
      disposition,
    );
  }

  async function forkThread(threadId: string): Promise<FocusForkResult | null> {
    if (isDisposed() || options.connection.value !== 'connected'
      || projection.snapshotInvalidated.value || !threadId || actionBusy.value) return null;
    actionBusy.value = true;
    options.clearError();
    try {
      const result = await api.forkThread(threadId);
      if (isDisposed()) return null;
      if (!result.accepted || result.source_thread_id !== threadId || result.thread_id === threadId) {
        throw new Error('Focus could not verify the created branch. Refresh the session list before retrying.');
      }
      try {
        await projection.refreshThreads();
      } catch (error) {
        return isDisposed() ? null : {
          ...result,
          visibility_diagnostic: [result.visibility_diagnostic,
            `Branch ${result.thread_id} created; list refresh failed: ${String(error)}`].filter(Boolean).join('\n'),
        };
      }
      return isDisposed() ? null : result;
    } catch (error) {
      if (!isDisposed()) {
        if (error instanceof FocusApiError) {
          const createdId = error.details.thread_id;
          if (typeof createdId === 'string' && createdId) {
            options.reportError(new Error(`${error.message} Thread ID: ${createdId}`));
          } else if (error.status >= 500) {
            options.reportError(new Error(
              `Fork result could not be confirmed. Check opened sessions and the global list before creating again; no automatic retry. ${error.message}`,
            ));
          } else options.reportError(error);
        } else {
          options.reportError(new Error(
            `Fork result could not be confirmed. Check opened sessions and the global list before creating again; no automatic retry. ${String(error)}`,
          ));
        }
      }
      return null;
    } finally {
      if (!isDisposed()) actionBusy.value = false;
    }
  }

  async function editPrompt(
    threadId: string, target: { turn_id: string; item_id: string },
    retainOriginal: (prompt: FocusHistoryEditPrompt) => void,
  ): Promise<boolean> {
    if (isDisposed() || options.connection.value !== 'connected' || actionBusy.value
      || projection.snapshotInvalidated.value || !navigation.scopeReady.value
      || navigation.activeThreadId.value !== threadId) return false;
    const receipt = navigation.scopeReceipt.value;
    if (!receipt || !navigation.scopeReceiptIsCurrent(receipt)) return false;
    let dispatched = false;
    actionBusy.value = true;
    options.clearError();
    try {
      const prompt = await api.readHistoryEditPrompt(threadId, target);
      if (isDisposed() || !navigation.scopeReceiptIsCurrent(receipt)) return false;
      if (prompt.thread_id !== threadId || prompt.turn_id !== target.turn_id || prompt.item_id !== target.item_id) {
        throw new Error('The original prompt could not be verified; history was not changed.');
      }
      // Retain the full original before any destructive RPC, including a lost HTTP response.
      retainOriginal(prompt);
      dispatched = true;
      const result = await api.revertThread(threadId, target.turn_id);
      if (isDisposed()) return false;
      if (!result.accepted || result.thread_id !== threadId) {
        throw new Error('The history revert could not be confirmed. Reload this thread before continuing; no automatic retry.');
      }
      return true;
    } catch (error) {
      if (!isDisposed()) {
        rememberProcessLocalUnknownFromError(error, threadId, 'revert');
        const reported = dispatched && (!(error instanceof FocusApiError) || error.status >= 500)
          ? new Error(`Revert result could not be confirmed. Reload this thread before continuing; no automatic retry. ${String(error)}`)
          : error;
        reportErrorIfCurrent(reported, navigation.scopeReceiptIsCurrent(receipt));
      }
      return false;
    } finally {
      if (!isDisposed()) actionBusy.value = false;
    }
  }

  async function renameThread(threadId: string, name: string): Promise<void> {
    const normalizedName = name.trim();
    if (isDisposed() || options.connection.value !== 'connected' || !normalizedName || actionBusy.value) return;
    const navigationFloor = navigation.captureNavigationStateFloor();
    actionBusy.value = true;
    options.clearError();
    try {
      const result = await api.renameThread(threadId, normalizedName);
      if (isDisposed()) return;
      if (!result.accepted) throw new Error('Focus rejected the thread rename.');
      await projection.refreshThreads();
      if (isDisposed()) return;
      if (navigation.activeThreadId.value === threadId
        && navigation.navigationStateFloorIsCurrent(navigationFloor)) {
        await projection.refreshActiveThread();
      }
    } catch (error) {
      if (isDisposed()) return;
      rememberProcessLocalUnknownFromError(error, threadId, 'rename');
      reportErrorIfCurrent(error, navigation.navigationStateFloorIsCurrent(navigationFloor));
      throw error;
    } finally {
      if (!isDisposed()) actionBusy.value = false;
    }
  }

  async function compact(): Promise<void> {
    if (isDisposed() || !navigation.scopeReady.value || !navigation.activeThreadId.value
      || !options.canCompact.value || actionBusy.value) return;
    const receipt = navigation.scopeReceipt.value;
    if (!receipt || !navigation.scopeReceiptIsCurrent(receipt)) return;
    actionBusy.value = true;
    options.clearError();
    try {
      await api.compactThread(receipt.selectedThreadId);
      if (isDisposed() || !navigation.scopeReceiptIsCurrent(receipt)) return;
      await projection.refreshActiveThread();
    } catch (error) {
      if (isDisposed()) return;
      reportErrorIfCurrent(error, navigation.scopeReceiptIsCurrent(receipt));
      throw error;
    } finally {
      if (!isDisposed()) actionBusy.value = false;
    }
  }

  async function review(target: Record<string, unknown>): Promise<void> {
    if (isDisposed() || options.connection.value !== 'connected'
      || !navigation.scopeReady.value || actionBusy.value) return;
    const receipt = navigation.scopeReceipt.value;
    if (!receipt?.selectedThreadId || !navigation.scopeReceiptIsCurrent(receipt)) return;
    actionBusy.value = true;
    options.clearError();
    try {
      await api.startReview(receipt.selectedThreadId, target);
      if (isDisposed() || !navigation.scopeReceiptIsCurrent(receipt)) return;
      await projection.refreshActiveThread();
    } catch (error) {
      if (isDisposed()) return;
      reportErrorIfCurrent(error, navigation.scopeReceiptIsCurrent(receipt));
      throw error;
    } finally {
      if (!isDisposed()) actionBusy.value = false;
    }
  }

  async function createGoal(objective: string): Promise<void> {
    const normalizedObjective = objective.trim();
    if (isDisposed() || options.connection.value !== 'connected'
      || !navigation.scopeReady.value || !normalizedObjective || actionBusy.value) return;
    const receipt = navigation.scopeReceipt.value;
    if (!receipt?.selectedThreadId || !navigation.scopeReceiptIsCurrent(receipt)) return;
    const intent = options.intentClock.beginIntent();
    actionBusy.value = true;
    options.clearError();
    try {
      const result = await api.setGoal(receipt.selectedThreadId, {
        objective: normalizedObjective,
      }, intent);
      if (isDisposed() || !options.intentClock.intentIsCurrent(intent)) return;
      projection.installGoalResult(receipt.selectedThreadId, result);
    } catch (error) {
      if (isDisposed()) return;
      reportErrorIfCurrent(error, options.intentClock.intentIsCurrent(intent));
      throw error;
    } finally {
      if (!isDisposed()) actionBusy.value = false;
    }
  }

  async function controlGoal(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    if (isDisposed() || options.connection.value !== 'connected'
      || !navigation.scopeReady.value || actionBusy.value) return;
    const receipt = navigation.scopeReceipt.value;
    if (!receipt?.selectedThreadId || !navigation.scopeReceiptIsCurrent(receipt)) return;
    const intent = options.intentClock.beginIntent();
    actionBusy.value = true;
    options.clearError();
    try {
      const result = action === 'cancel'
        ? await api.clearGoal(receipt.selectedThreadId, intent)
        : await api.setGoal(receipt.selectedThreadId, {
            status: action === 'pause' ? 'paused' : 'active',
          }, intent);
      if (isDisposed() || !options.intentClock.intentIsCurrent(intent)) return;
      projection.installGoalResult(receipt.selectedThreadId, result);
    } catch (error) {
      reportErrorIfCurrent(error, options.intentClock.intentIsCurrent(intent));
    } finally {
      if (!isDisposed()) actionBusy.value = false;
    }
  }

  async function uploadAttachment(file: Blob, name?: string): Promise<UploadedAttachment | null> {
    if (isDisposed() || !options.attachmentsAreAvailable()) return null;
    const receipt = navigation.scopeReceipt.value;
    if (!receipt || !navigation.scopeReceiptIsCurrent(receipt)) return null;
    try {
      const result = await api.uploadAttachment(file, {
        name,
        threadId: receipt.selectedThreadId || undefined,
        cwd: receipt.selectedThreadId ? undefined : receipt.workingDir,
        scopeGeneration: receipt.scopeGeneration,
      });
      if (isDisposed() || !navigation.scopeReceiptIsCurrent(receipt)) return null;
      return {
        fileId: result.file_id,
        name: result.name,
        mediaType: result.media_type,
        previewUrl: result.url
          ? `/api/attachments/${encodeURIComponent(result.file_id)}`
          : '',
        localImagePreviewAllowed: false,
      };
    } catch (error) {
      reportErrorIfCurrent(error, navigation.scopeReceiptIsCurrent(receipt));
      return null;
    }
  }

  function reportPromptMessage(
    key: FocusPromptMessageKey,
    reasonCode = '',
    diagnostic?: WebPromptDiagnostic,
  ): void {
    if (isDisposed()) return;
    const message = options.promptMessage(key, {
      reason: reasonCode ? ` (${reasonCode})` : '',
      ...(key === 'promptThreadStateUnconfirmed'
        ? { threadStatus: JSON.stringify(diagnostic?.observed_thread_status ?? null) }
        : {}),
    });
    options.reportError(diagnostic
      ? new FocusPromptError(message, diagnostic)
      : new Error(message));
  }

  function convergePromptProjection(
    receipt: ConfirmedWriterScopeReceipt,
    intent: number,
  ): void {
    void (async () => {
      try {
        await projection.refreshThreads();
        if (isDisposed() || !options.intentClock.intentIsCurrent(intent)) return;
        if (navigation.scopeReceiptIsCurrent(receipt)) {
          await projection.refreshActiveThread();
        }
      } catch (error) {
        reportErrorIfCurrent(error, options.intentClock.intentIsCurrent(intent));
      }
    })();
  }

  function reportPromptReceipt(result: FocusPromptResultReceipt): void {
    if (result.status === 'known_no_effect') {
      reportPromptMessage(result.reason_code === 'thread_state_unconfirmed'
        ? 'promptThreadStateUnconfirmed'
        : 'promptKnownNoEffect', result.reason_code, result);
    } else if (result.status === 'outcome_unknown') {
      reportPromptMessage('promptOutcomeUnknown', result.reason_code, result);
    } else if (result.status === 'pending') {
      reportPromptMessage('promptPending', result.reason_code, result);
    }
  }

  function settlePromptComposer(
    result: FocusPromptResultReceipt,
    locator: WebPromptResultLocator,
    attachments: readonly PromptAttachment[],
    retainTextWithoutAttachments?: () => boolean,
  ): boolean {
    const exact = promptResults.settle(result, locator);
    if (!exact) {
      // A mismatched success response cannot prove no effect. Treat the exact
      // payload as possibly sent so it cannot be replayed with one click.
      reportPromptMessage('promptOutcomeUnknown', 'invalid_receipt_identity',
        webPromptTransportDiagnostic(locator, 'outcome_unknown',
          'invalid_receipt_identity', 'receipt_identity'));
      return true;
    }
    if (result.status !== 'known_no_effect') return true;
    if (result.reason_code === 'attachment_rollback_failed'
      && attachments.length > 0) {
      reportPromptMessage('promptAttachmentRollbackFailed', '', result);
      // The exact Composer owner can keep the text while retiring unsafe old
      // chips. If it has already been replaced, commit is the fail-closed
      // fallback; ComposerSubmission itself will never clear newer input.
      return retainTextWithoutAttachments?.() !== true;
    }
    reportPromptReceipt(result);
    return false;
  }

  async function submit(
    text: string,
    attachments: PromptAttachment[] = [],
    retainTextWithoutAttachments?: () => boolean,
  ): Promise<boolean> {
    const prompt = text.trim();
    const attachmentIds = attachments.map((attachment) => attachment.fileId).filter(Boolean);
    if (isDisposed() || (!prompt && attachmentIds.length === 0)
      || starting.value || !canSubmit.value) return false;
    const receipt = navigation.scopeReceipt.value;
    if (!receipt || !navigation.scopeReceiptIsCurrent(receipt)) return false;
    const submissionThreadId = receipt.selectedThreadId;
    const submissionCwd = receipt.workingDir;
    const mutationId = submissionThreadId ? createWebPromptMutationId() : null;
    const locator = mutationId
      ? { threadId: submissionThreadId, mutationId }
      : null;
    if (submissionThreadId && !locator) {
      reportPromptMessage('promptIdentityUnavailable');
      return false;
    }
    if (locator) promptResults.remember(locator);

    const intent = options.intentClock.beginIntent();
    starting.value = true;
    options.clearError();
    try {
      if (locator) {
        let result: FocusPromptResultReceipt;
        try {
          result = await api.submitPrompt(submissionThreadId, {
            text: prompt,
            attachmentIds,
            mutationId: locator.mutationId,
            sourceScopeGeneration: receipt.scopeGeneration,
            sourceAttachmentScope: receipt.attachmentScope,
            sourceComposerScopeId: receipt.composerScopeId,
          });
        } catch (error) {
          const knownNoEffect = error instanceof FocusApiError
            && error.effectEvidence === 'pre_effect';
          if (knownNoEffect) {
            promptResults.forget(locator);
          }
          if (knownNoEffect && error.code === 'web_writer_disconnected') {
            // Repair delivery first. The next hello owns resynchronization;
            // another full read here would compete with reconnection on a
            // slow link. Retain the original Composer without replaying POST.
            options.reconnectEventTransport();
          } else {
            convergePromptProjection(receipt, intent);
          }
          if (!options.reportFatalError(error)
            && options.intentClock.intentIsCurrent(intent)) {
            const reason = error instanceof FocusApiError ? error.code : 'transport_error';
            if (knownNoEffect) {
              reportPromptMessage(
                'promptKnownNoEffect',
                reason,
                webPromptTransportDiagnostic(locator, 'known_no_effect', reason),
              );
            } else {
              reportPromptMessage(
                'promptOutcomeUnknown',
                reason,
                webPromptTransportDiagnostic(locator, 'outcome_unknown', reason),
              );
            }
          }
          return !knownNoEffect;
        }
        const commitPayload = settlePromptComposer(
          result,
          locator,
          attachments,
          retainTextWithoutAttachments,
        );
        if (result.status !== 'known_no_effect'
          && promptResults.isExact(result, locator)) reportPromptReceipt(result);
        convergePromptProjection(receipt, intent);
        return commitPayload;
      }

      if (!submissionThreadId) {
        const result = await api.startThread({
          text: prompt,
          cwd: submissionCwd,
          attachmentIds,
          intentGeneration: intent,
        });
        if (isDisposed() || !options.intentClock.intentIsCurrent(intent)) return true;
        // The create response is the authority for the new target.  The
        // Composer settlement must not wait for the direct read/list
        // convergence: a slow or failed projection (including an upstream
        // capacity refusal that leaves a newly-created empty thread) must not
        // keep the exact press-time payload pending.  Confirm the target and
        // refresh the directory in the background; navigation and projection
        // owners fence those reads against newer targets.
        void (async () => {
          await navigation.confirmUnconfirmedThread(result.thread_id).catch((error) => {
            reportErrorIfCurrent(error, options.intentClock.intentIsCurrent(intent));
          });
          // confirmUnconfirmedThread owns a newer navigation intent when it
          // succeeds; the original prompt intent is therefore intentionally
          // no longer current at this point.  The list refresh is harmless
          // presentation work and remains request-generation fenced by the
          // projection owner.
          if (!isDisposed()) {
            void projection.refreshThreads().catch((error) => {
              reportErrorIfCurrent(error, true);
            });
          }
        })();
        return true;
      }
      return false;
    } catch (error) {
      if (isDisposed()) return true;
      reportErrorIfCurrent(error, options.intentClock.intentIsCurrent(intent));
      if (!submissionThreadId
        && error instanceof FocusApiError
        && error.status === 503
        && error.code === 'turn_submission_unknown') {
        const createdThreadId = decodeFirstPromptUnknownThreadId(error.details);
        if (createdThreadId) {
          const localDraft = createFirstPromptPossiblySentDraft({
            clientId: api.clientId,
            text: prompt,
            threadId: createdThreadId,
            cwd: submissionCwd,
            hadAttachments: attachments.length > 0,
          });
          if (!saveUnknownSubmissionDraft(localDraft, true)) {
            reportFirstPromptPersistenceFailure(createdThreadId);
            return false;
          }
          if (options.intentClock.intentIsCurrent(intent)) {
            // Recovery selection is presentation convergence only.  The
            // possibly-sent handoff is already durably recorded, so do not
            // hold the Composer settlement on a slow snapshot/list read.
            void (async () => {
              const confirmed = await navigation.confirmUnconfirmedThread(createdThreadId)
                .catch(() => false);
              if (
                confirmed
                && !isDisposed()
              ) {
                await projection.refreshThreads().catch(() => false);
              }
            })();
          }
          return true;
        }
      }
      if (error instanceof FocusApiError && error.code === 'thread_created_turn_not_started') {
        const createdThreadId = String(error.details.thread_id ?? '').trim();
        if (createdThreadId && options.intentClock.intentIsCurrent(intent)) {
          // This is authoritative known-no-effect for the first turn.  Keep
          // the original Composer payload available immediately; selecting
          // the committed empty thread and refreshing its list are best-effort
          // background projection work.
          void (async () => {
            const confirmed = await navigation.confirmUnconfirmedThread(createdThreadId)
              .catch((confirmError) => {
                reportErrorIfCurrent(confirmError, options.intentClock.intentIsCurrent(intent));
                return false;
              });
            if (
              confirmed
              && !isDisposed()
            ) {
              await projection.refreshThreads().catch((refreshError) => {
                reportErrorIfCurrent(refreshError, true);
              });
            }
          })();
        }
        return false;
      }
      if (!isDisposed()) throw error;
      return true;
    } finally {
      if (!isDisposed()) starting.value = false;
    }
  }

  async function discardUnknownSubmission(attemptKey = ''): Promise<void> {
    const draft = attemptKey
      ? unknownSubmissionDraftStore.get(attemptKey)
      : unknownSubmissionDraft.value;
    if (isDisposed() || !draft) return;
    const actionKey = beginUnknownSubmissionAction(draft.attemptKey);
    if (actionKey === null) return;
    try {
      if (!clearUnknownSubmissionDraftIfCurrent(actionKey)) {
        reportRecoveryDraftRemovalFailure();
      } else options.clearError();
    } finally {
      if (!isDisposed()) finishUnknownSubmissionAction(actionKey);
    }
  }

  async function takeUnknownSubmissionForRetry(
    handoff: UnknownSubmissionHandoff,
    attemptKey = '',
  ): Promise<UnknownSubmissionRetryResult | null> {
    const draft = attemptKey
      ? unknownSubmissionDraftStore.get(attemptKey)
      : unknownSubmissionDraft.value;
    if (isDisposed() || !isLocalPossiblySentDraft(draft)
      || !draft.threadId.trim()) return null;
    const actionKey = beginUnknownSubmissionAction(draft.attemptKey);
    if (actionKey === null) return null;
    try {
      if (navigation.activeThreadId.value !== draft.threadId
        && (options.connection.value !== 'connected'
          || !await navigation.confirmUnconfirmedThread(draft.threadId)
          || isDisposed())) return null;
      if (!unknownSubmissionActionIsCurrent(actionKey)) return null;
      const receipt = navigation.scopeReceipt.value;
      if (!receipt || receipt.selectedThreadId !== draft.threadId
        || !navigation.scopeReceiptIsCurrent(receipt)) return null;
      const commit = await handoff(draft, receipt.composerScopeId);
      if (isDisposed() || !commit
        || !unknownSubmissionActionIsCurrent(actionKey)
        || !navigation.scopeReceiptIsCurrent(receipt)
        || !commit()) return null;
      const removed = clearUnknownSubmissionDraftIfCurrent(actionKey);
      if (!removed) reportRecoveryDraftRemovalFailure();
      else options.clearError();
      if (options.connection.value === 'connected') {
        void projection.refreshActiveThread().catch((error) => {
          if (removed) reportMutationSettlementError(error, true);
        });
      }
      return {
        ...draft,
        handoffReason: 'possibly_sent',
        hadAttachments: draft.handoffHadAttachments,
        recoveryRecordState: removed ? 'removed' : 'locked_removal_failed',
      };
    } catch (error) {
      reportMutationSettlementError(error, unknownSubmissionActionIsCurrent(actionKey));
      return null;
    } finally {
      if (!isDisposed()) finishUnknownSubmissionAction(actionKey);
    }
  }

  async function interrupt(): Promise<void> {
    if (isDisposed() || !canInterrupt.value) return;
    const receipt = navigation.scopeReceipt.value;
    if (!receipt?.selectedThreadId || !navigation.scopeReceiptIsCurrent(receipt)) return;
    const activeTurnId = projection.snapshotInvalidated.value
      ? ''
      : projection.snapshot.value?.active_turn_id ?? '';
    options.clearError();
    try {
      await api.interrupt(receipt.selectedThreadId, activeTurnId);
      if (isDisposed() || !navigation.scopeReceiptIsCurrent(receipt)) return;
      await projection.refreshActiveThread();
    } catch (error) {
      reportErrorIfCurrent(error, navigation.scopeReceiptIsCurrent(receipt));
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    unknownSubmissionActionKey = null;
    starting.value = false;
    actionBusy.value = false;
    pendingRequestActions.clear();
    archivedBatch.stop();
    promptResults.dispose();
  }

  return {
    starting,
    actionBusy,
    mutationBusyByThread: threadMutations.busyByThread,
    unknownLifecycleMutations: threadMutations.unknownLifecycleMutations,
    unknownProcessLocalMutations: threadMutations.unknownProcessLocalMutations,
    unknownSubmissionDraft,
    unknownSubmissionDrafts,
    running,
    owner,
    canSubmit,
    unknownThreadCreateDraftExists,
    canRetryUnknownSubmission,
    canInterrupt,
    pendingApprovalActions: pendingRequestActions.approvalActions,
    pendingQuestionActions: pendingRequestActions.questionActions,
    installInitialState,
    promptResultNotices: promptResults.notices,
    dismissPromptResultNotice: promptResults.dismiss,
    reconcilePromptResultsForThread: promptResults.reconcile,
    captureUnknownMutationSnapshot,
    reconcileUnknownMutation,
    settleUnknownMutationFromEvent,
    renameThread,
    forkThread,
    editPrompt,
    compact,
    review,
    createGoal,
    controlGoal,
    closeThread,
    archiveThread,
    unarchiveThread,
    deleteThread,
    archivedBatch,
    uploadAttachment,
    submit,
    discardUnknownSubmission,
    takeUnknownSubmissionForRetry,
    verifyUnknownLifecycleMutation,
    unlockUnknownLifecycleMutation,
    discardUnknownProcessLocalMutation,
    interrupt,
    respondApproval,
    respondQuestion,
    dismissQuestion,
    dispose,
  };
}
