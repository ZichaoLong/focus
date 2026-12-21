<script setup lang="ts">
import { useAppearance, type ColorScheme } from '../composables/client/useAppearance';
import LanguageSwitcher from '../components/settings/LanguageSwitcher.vue';
import Dialog from '../components/ui/Dialog.vue';
import SegmentedControl from '../components/ui/SegmentedControl.vue';
import Select from '../components/ui/Select.vue';
import Button from '../components/ui/Button.vue';
import Banner from '../components/ui/Banner.vue';
import Icon from '../components/ui/Icon.vue';
import FocusDataRetentionSettings from './FocusDataRetentionSettings.vue';
import type { DataRetentionOwner } from './client-state/data-retention';
import FocusUpdateProgress from './FocusUpdateProgress.vue';
import {
  isComposerSendShortcut,
  type ComposerSendShortcut,
} from '../components/chat/composerSendShortcut';
import { readingLimit, setReadingLimit, THREAD_READING_LIMITS } from '../components/chat/readingBookmark';
import { copyTextToClipboard } from '../lib/clipboard';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  FocusBackendResetPreview,
  FocusBackendResetResult,
  FocusRuntimeIdentity,
  FocusThreadSummary,
  FocusUpdateTarget,
  FocusUpdateStatus,
} from './types';

const localDelivery = import.meta.env.VITE_FOCUS_LOCAL_DELIVERY === '1';
const props = defineProps<{
  open: boolean;
  dataRetention?: DataRetentionOwner;
  colorScheme: ColorScheme;
  turnWindowLimit: number;
  activityFaviconEnabled: boolean;
  composerSendShortcut: ComposerSendShortcut;
  connection: string;
  approvalPolicy: string;
  approvalPolicies: string[];
  reasoningEffort: string;
  reasoningEffortOptions: string[];
  permissionsProfileId: string;
  permissionsProfiles: { id: string; label: string }[];
  runtimeIdentity: FocusRuntimeIdentity | null;
  archivedThreads: FocusThreadSummary[];
  archivedLoading: boolean;
  archivedTruncated: boolean;
  archivedLimit: number;
  lifecycleBusyByThread: Record<string, true>;
  backendResetPreview: FocusBackendResetPreview | null;
  backendResetResult: FocusBackendResetResult | null;
  backendResetLoading: boolean;
  backendResetBusy: boolean;
  backendResetOutcomeUnknown: boolean;
  updateStatus: FocusUpdateStatus | null;
  updateLoading: boolean;
  updateBusy: boolean;
  updateOperationActive: boolean;
  updateActionsDisabled: boolean;
  updateStatusStale: boolean;
  updateNotice: string;
  updateObservedAt: number;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
  setColorScheme: [value: ColorScheme];
  setTurnWindowLimit: [value: number];
  setActivityFaviconEnabled: [value: boolean];
  setComposerSendShortcut: [value: ComposerSendShortcut];
  setApprovalPolicy: [value: string];
  setReasoningEffort: [value: string];
  setPermissionsProfile: [value: string];
  refreshArchived: [];
  unarchive: [threadId: string];
  deleteThread: [threadId: string, confirmation: string];
  refreshBackendReset: [];
  confirmBackendReset: [preview: FocusBackendResetPreview];
  refreshUpdate: [];
  configureUpdateSource: [url: string];
  checkUpdate: [target: FocusUpdateTarget, commit: string, force?: boolean];
  cancelUpdate: [operationId: string];
  applyUpdate: [operationId: string];
}>();

const { t } = useI18n();
const { tableLayout, setTableLayout } = useAppearance();

const themeOptions = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];
const section = ref<'preferences' | 'archived' | 'updates' | 'danger'>('preferences');
const bookmarkLimit = ref(readingLimit());
function changeBookmarkLimit(value: string): void {
  setReadingLimit(Number(value));
  bookmarkLimit.value = readingLimit();
}
const deleteTarget = ref('');
const deleteConfirmation = ref('');
const updateSourceUrl = ref('');
const updateCommit = ref('');
const copyResult = ref<'idle' | 'copied' | 'failed'>('idle');
watch(() => props.updateStatus?.operation_id, () => { copyResult.value = 'idle'; });

watch(
  () => props.open,
  (open, wasOpen) => {
    if (open && !wasOpen) void props.dataRetention?.refresh();
    if (!open) {
      deleteTarget.value = '';
      deleteConfirmation.value = '';
    } else if (!wasOpen && section.value === 'danger') {
      emit('refreshBackendReset');
    } else if (!wasOpen && section.value === 'updates') {
      emit('refreshUpdate');
    }
    if (open && props.updateStatus?.source.url) {
      updateSourceUrl.value = props.updateStatus.source.url;
    }
  },
);

watch(
  () => props.updateStatus?.source.url,
  (url) => {
    if (url && !updateSourceUrl.value) updateSourceUrl.value = url;
  },
);

function setSection(value: string): void {
  if (
    value !== 'preferences'
    && value !== 'archived'
    && value !== 'updates'
    && value !== 'danger'
  ) return;
  const enteringDanger = value === 'danger' && section.value !== 'danger';
  section.value = value;
  if (value === 'archived') emit('refreshArchived');
  if (value === 'updates') emit('refreshUpdate');
  if (enteringDanger) emit('refreshBackendReset');
}

async function copyOperationId(operationId: string): Promise<void> {
  const copied = await copyTextToClipboard(operationId);
  if (props.updateStatus?.operation_id === operationId) copyResult.value = copied ? 'copied' : 'failed';
}

function backendResetStatusLabel(status: FocusBackendResetPreview['status']): string {
  if (status === 'available') return t('focus.backendResetStatusAvailable');
  if (status === 'force-only') return t('focus.backendResetStatusForceOnly');
  return t('focus.backendResetStatusUnavailable');
}

function requestBackendReset(): void {
  const preview = props.backendResetPreview;
  if (
    props.backendResetOutcomeUnknown
    || props.backendResetLoading
    || props.backendResetBusy
    || (preview?.status !== 'available' && preview?.status !== 'force-only')
  ) return;
  emit('confirmBackendReset', preview);
}

function canUnarchive(thread: FocusThreadSummary): boolean {
  return props.connection === 'connected' && thread.action_capabilities?.unarchive === true;
}

function canDelete(thread: FocusThreadSummary): boolean {
  return props.connection === 'connected' && thread.action_capabilities?.delete === true;
}

function requestDelete(thread: FocusThreadSummary): void {
  if (!canDelete(thread)) return;
  deleteTarget.value = thread.id;
  deleteConfirmation.value = '';
}

function cancelDelete(): void {
  deleteTarget.value = '';
  deleteConfirmation.value = '';
}

function confirmDelete(): void {
  if (!deleteTarget.value || deleteConfirmation.value.trim() !== deleteTarget.value) return;
  const target = props.archivedThreads.find((thread) => thread.id === deleteTarget.value);
  if (!target || !canDelete(target)) return;
  emit('deleteThread', deleteTarget.value, deleteConfirmation.value.trim());
}

function setTheme(value: string): void {
  if (value === 'system' || value === 'light' || value === 'dark') {
    emit('setColorScheme', value);
  }
}

function setTurnWindowLimit(value: string): void {
  const parsed = Number(value);
  if (parsed === 5 || parsed === 10 || parsed === 20) {
    emit('setTurnWindowLimit', parsed);
  }
}

function setActivityFaviconEnabled(value: string): void {
  if (value === 'enabled') emit('setActivityFaviconEnabled', true);
  else if (value === 'disabled') emit('setActivityFaviconEnabled', false);
}

function setComposerSendShortcut(value: string): void {
  if (isComposerSendShortcut(value)) emit('setComposerSendShortcut', value);
}
</script>

<template>
  <Dialog
    :open="open"
    title="Focus Web"
    :description="t('focus.settingsDescription')"
    @update:open="emit('update:open', $event)"
  >
    <div class="settings-list">
      <SegmentedControl
        class="settings-sections"
        :model-value="section"
        :options="[
          { value: 'preferences', label: t('focus.runtime') },
          { value: 'archived', label: t('focus.archived') },
          { value: 'updates', label: t(localDelivery ? 'focus.about' : 'focus.updateTitle') },
          { value: 'danger', label: t('focus.dangerZone') },
        ]"
        size="sm"
        @update:model-value="setSection"
      />

      <template v-if="section === 'preferences'">
        <section class="settings-row">
          <div>
            <div class="settings-label">{{ t('focus.theme') }}</div>
            <div class="settings-description">{{ t('focus.themeDescription') }}</div>
          </div>
          <SegmentedControl
            :model-value="colorScheme"
            :options="themeOptions"
            size="sm"
            @update:model-value="setTheme"
          />
        </section>
        <section class="settings-row">
          <div>
            <div class="settings-label">{{ t('focus.language') }}</div>
            <div class="settings-description">{{ t('focus.languageDescription') }}</div>
          </div>
          <LanguageSwitcher />
        </section>
        <section class="settings-row">
          <label for="chat-table-layout" class="settings-label">{{ t('focus.tableLayout') }}</label>
          <Select
            id="chat-table-layout"
            class="settings-select"
            size="sm"
            :model-value="tableLayout"
            @update:model-value="setTableLayout"
          >
            <option value="natural">{{ t('focus.tableLayoutNatural') }}</option>
            <option value="fit">{{ t('focus.tableLayoutFit') }}</option>
          </Select>
        </section>
        <section class="settings-row">
          <div>
            <div class="settings-label">{{ t('focus.composerSendShortcut') }}</div>
          </div>
          <Select
            class="settings-select composer-shortcut-select"
            size="sm"
            :model-value="composerSendShortcut"
            @update:model-value="setComposerSendShortcut"
          >
            <option value="enter">{{ t('focus.composerSendShortcutEnter') }}</option>
            <option value="modifier-enter">{{ t('focus.composerSendShortcutModifierEnter') }}</option>
            <option value="button-only">{{ t('focus.composerSendShortcutButtonOnly') }}</option>
          </Select>
        </section>
        <section class="settings-row">
          <div>
            <div class="settings-label">{{ t('focus.turnWindow') }}</div>
            <div class="settings-description">{{ t('focus.turnWindowDescription') }}</div>
          </div>
          <Select
            class="settings-select"
            size="sm"
            :model-value="String(turnWindowLimit)"
            @update:model-value="setTurnWindowLimit"
          >
            <option value="5">5</option>
            <option value="10">10</option>
            <option value="20">20</option>
          </Select>
        </section>
        <section class="settings-row">
          <label for="bookmark-limit" class="settings-label">{{ t('focus.threadReadingLimit') }}</label>
          <Select id="bookmark-limit" class="settings-select" size="sm"
            :model-value="String(bookmarkLimit)" @update:model-value="changeBookmarkLimit">
            <option v-for="limit in THREAD_READING_LIMITS" :key="limit" :value="String(limit)">{{ limit }}</option>
          </Select>
        </section>
        <section class="settings-row">
          <div>
            <div class="settings-label">{{ t('focus.activityFavicon') }}</div>
            <div class="settings-description">{{ t('focus.activityFaviconDescription') }}</div>
          </div>
          <SegmentedControl
            :model-value="activityFaviconEnabled ? 'enabled' : 'disabled'"
            :options="[
              { value: 'enabled', label: t('focus.activityFaviconEnabledOption') },
              { value: 'disabled', label: t('focus.activityFaviconDisabledOption') },
            ]"
            size="sm"
            @update:model-value="setActivityFaviconEnabled"
          />
        </section>
        <section class="settings-row">
          <div>
            <div class="settings-label">{{ t('focus.approvalPolicy') }}</div>
            <div class="settings-description">{{ t('focus.approvalPolicyDescription') }}</div>
          </div>
          <Select
            class="settings-select"
            size="sm"
            :model-value="approvalPolicy"
            @update:model-value="emit('setApprovalPolicy', $event)"
          >
            <option v-for="policy in approvalPolicies" :key="policy" :value="policy">
              {{ policy }}
            </option>
          </Select>
        </section>
        <section class="settings-row">
          <div>
            <div class="settings-label">{{ t('focus.reasoningEffort') }}</div>
            <div class="settings-description">{{ t('focus.reasoningEffortDescription') }}</div>
          </div>
          <Select
            class="settings-select"
            size="sm"
            :model-value="reasoningEffort"
            @update:model-value="emit('setReasoningEffort', $event)"
          >
            <option value="">{{ t('focus.auto') }}</option>
            <option v-for="effort in reasoningEffortOptions" :key="effort" :value="effort">
              {{ effort }}
            </option>
          </Select>
        </section>
        <section class="settings-row">
          <div>
            <div class="settings-label">{{ t('focus.permissions') }}</div>
            <div class="settings-description">{{ t('focus.permissionsDescription') }}</div>
          </div>
          <Select
            class="settings-select"
            size="sm"
            :model-value="permissionsProfileId"
            @update:model-value="emit('setPermissionsProfile', $event)"
          >
            <option v-for="profile in permissionsProfiles" :key="profile.id" :value="profile.id">
              {{ profile.label }}
            </option>
          </Select>
        </section>
        <div class="next-turn-note">{{ t('focus.nextTurnSettings') }}</div>
        <FocusDataRetentionSettings v-if="dataRetention" :owner="dataRetention" />
      </template>

      <section v-else-if="section === 'archived'" class="archived-panel">
        <div class="archived-heading">
          <div>
            <div class="settings-label">{{ t('focus.archived') }}</div>
            <div class="settings-description">
              {{ archivedTruncated
                ? t('focus.archivedRecentDescription', { count: archivedLimit })
                : t('focus.archivedDescription') }}
            </div>
          </div>
          <Button size="sm" variant="secondary" :loading="archivedLoading" @click="emit('refreshArchived')">
            <Icon name="refresh" size="sm" />
            {{ t('focus.archivedRefresh') }}
          </Button>
        </div>
        <div v-if="!archivedLoading && archivedThreads.length === 0" class="archived-empty">
          {{ t('focus.archivedEmpty') }}
        </div>
        <div v-else class="archived-list">
          <article v-for="thread in archivedThreads" :key="thread.id" class="archived-row">
            <div class="archived-meta">
              <strong>{{ thread.title }}</strong>
              <span>{{ thread.cwd }}</span>
              <code class="archived-thread-id">{{ thread.id }}</code>
            </div>
            <div
              v-if="deleteTarget !== thread.id && (canUnarchive(thread) || canDelete(thread))"
              class="archived-actions"
            >
              <Button
                size="sm"
                variant="secondary"
                :loading="!!lifecycleBusyByThread[thread.id]"
                v-if="canUnarchive(thread)"
                @click="emit('unarchive', thread.id)"
              >
                {{ t('focus.unarchive') }}
              </Button>
              <Button v-if="canDelete(thread)" size="sm" variant="danger-soft" @click="requestDelete(thread)">
                {{ t('focus.deletePermanently') }}
              </Button>
            </div>
            <form v-else-if="canDelete(thread)" class="delete-confirm" @submit.prevent="confirmDelete">
              <label>
                <span>{{ t('focus.deleteConfirmLabel') }}</span>
                <input v-model="deleteConfirmation" type="text" autocomplete="off" />
              </label>
              <div>
                <Button type="button" size="sm" variant="secondary" @click="cancelDelete">
                  {{ t('focus.cancel') }}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  variant="danger"
                  :loading="!!lifecycleBusyByThread[thread.id]"
                  :disabled="deleteConfirmation.trim() !== thread.id"
                >
                  {{ t('focus.deleteConfirm') }}
                </Button>
              </div>
            </form>
          </article>
        </div>
      </section>

      <section v-else-if="section === 'updates'" class="about-panel">
        <p v-if="localDelivery" class="settings-description">{{ t('focus.localPackageUpdates') }}</p>
        <div v-else class="about-update-section">
          <div class="settings-label">{{ t('focus.serverUpdateTitle') }}</div>
          <div class="settings-description">{{ t('focus.updateDescription') }}</div>
          <div class="update-card">
            <label class="update-field">
              <span class="settings-label">{{ t('focus.updateSource') }}</span>
              <input v-model="updateSourceUrl" type="url" autocomplete="off" spellcheck="false" :disabled="updateActionsDisabled" />
            </label>
            <div class="update-actions">
              <Button
                size="sm"
                variant="secondary"
                :disabled="updateActionsDisabled || !updateSourceUrl.trim()"
                @click="emit('configureUpdateSource', updateSourceUrl.trim())"
              >
                {{ t('focus.updateSaveSource') }}
              </Button>
            </div>
            <div class="settings-description">{{ t('focus.updateSourceWarning') }}</div>
          </div>

          <div class="update-card">
            <FocusUpdateProgress
              :status="updateStatus"
              :active="updateOperationActive"
              :busy="updateBusy"
              :stale="updateStatusStale"
              :notice="updateNotice"
              :observed-at="updateObservedAt"
              :visible="open && section === 'updates'"
            />
            <label class="update-field">
              <span class="settings-label">{{ t('focus.updateMainCommit') }}</span>
              <input
                v-model="updateCommit"
                type="text"
                autocomplete="off"
                spellcheck="false"
                :placeholder="t('focus.updateCommitPlaceholder')"
                :disabled="updateActionsDisabled"
              />
            </label>
            <div class="update-actions">
              <Button
                size="sm"
                variant="secondary"
                :disabled="updateActionsDisabled"
                @click="emit('checkUpdate', 'main', updateCommit.trim())"
              >
                {{ t('focus.updateCheckMain') }}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                :disabled="updateActionsDisabled"
                @click="emit('checkUpdate', 'stable', '')"
              >
                {{ t('focus.updateCheckStable') }}
              </Button>
              <Button
                v-if="updateStatus?.state === 'checking' || updateStatus?.state === 'cancelling'"
                size="sm"
                variant="secondary"
                :disabled="updateBusy || updateLoading || updateStatusStale || updateStatus.installation_started || (updateStatus.state === 'cancelling' && !updateStatus.error)"
                @click="emit('cancelUpdate', updateStatus.operation_id)"
              >
                {{ t(updateStatus.state === 'cancelling' ? (updateStatus.error ? 'focus.updateCancelRetry' : 'focus.updateState_cancelling') : 'focus.updateCancel') }}
              </Button>
              <Button
                v-if="updateStatus?.state === 'ready' && updateStatus.operation_id"
                size="sm"
                variant="primary"
                :disabled="updateActionsDisabled"
                @click="emit('applyUpdate', updateStatus.operation_id)"
              >
                {{ t('focus.updateApply') }}
              </Button>
              <Button
                v-if="updateStatus?.state === 'ready' && updateStatus.operation_id"
                size="sm"
                variant="danger-soft"
                :disabled="updateActionsDisabled"
                @click="emit('cancelUpdate', updateStatus.operation_id)"
              >
                {{ t('focus.updateDiscard') }}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                :loading="updateLoading"
                :disabled="updateBusy || updateLoading"
                @click="emit('refreshUpdate')"
              >
                {{ t('focus.updateRefresh') }}
              </Button>
            </div>
            <details class="update-advanced">
              <summary>{{ t('focus.updateForce') }}</summary>
              <p class="settings-description">{{ t('focus.updateForceHint') }}</p>
              <div class="update-actions">
                <Button
                  v-for="target in (['main', 'stable'] as const)"
                  :key="target"
                  size="sm"
                  variant="secondary"
                  :disabled="updateActionsDisabled"
                  @click="emit('checkUpdate', target, target === 'main' ? updateCommit.trim() : '', true)"
                >
                  {{ t('focus.updateForceTarget', { target }) }}
                </Button>
              </div>
            </details>
            <dl v-if="updateStatus && (!updateStatus.check_result || updateStatus.operation_id)" class="update-status">
              <div>
                <dt>{{ t(updateStatus.check_result?.outcome === 'current' ? 'focus.updateLastOperation' : 'focus.updateStatus') }}</dt>
                <dd>{{ t(`focus.updateState_${updateStatus.state}`) }}</dd>
              </div>
              <div v-if="updateStatus.target"><dt>{{ t('focus.updateTarget') }}</dt><dd>{{ updateStatus.target }}</dd></div>
              <div v-if="updateStatus.operation_id" class="update-operation-id">
                <dt>{{ t('focus.updateOperationId') }}</dt>
                <dd>
                  <code>{{ updateStatus.operation_id }}</code>
                  <Button size="sm" variant="secondary" @click="copyOperationId(updateStatus.operation_id)">
                    {{ copyResult === 'copied' ? t('focus.updateCopied') : t('focus.updateCopyOperationId') }}
                  </Button>
                  <span v-if="copyResult === 'failed'" role="status">{{ t('focus.updateCopyFailed') }}</span>
                </dd>
              </div>
              <div v-if="updateStatus.operation_source"><dt>{{ t('focus.updateOperationSource') }}</dt><dd><code>{{ updateStatus.operation_source.url }}@{{ updateStatus.operation_source.branch }}</code></dd></div>
              <div v-if="updateStatus.requested_commit"><dt>{{ t('focus.updateRequestedCommit') }}</dt><dd><code>{{ updateStatus.requested_commit }}</code></dd></div>
              <div v-if="updateStatus.resolved_commit"><dt>{{ t('focus.updateResolvedCommit') }}</dt><dd><code>{{ updateStatus.resolved_commit }}</code></dd></div>
              <div v-if="updateStatus.installation_started"><dt>{{ t('focus.updateInstallationStarted') }}</dt><dd>{{ t('focus.updateInstallationStartedValue') }}</dd></div>
            </dl>
            <Banner
              v-if="updateStatus?.message && !updateStatus.check_result
                && !(updateOperationActive && updateStatus.phase === 'dependency_download' && updateStatus.progress)"
              variant="info"
            >{{ updateStatus.message }}</Banner>
            <Banner v-if="updateStatus?.error && !updateStatus.check_result" variant="danger">{{ updateStatus.error }}</Banner>
            <div v-if="updateStatus?.state === 'ready'" class="settings-description">
              {{ t('focus.updateReadyConfirmation', { operation: updateStatus.operation_id }) }}
            </div>
          </div>
        </div>
        <details class="server-identity">
          <summary>{{ t('focus.about') }} Focus Web</summary>
          <article class="runtime-identity-card">
            <div class="settings-label">Focus</div>
            <dl>
              <div>
                <dt>{{ t('focus.focusVersion') }}</dt>
                <dd>
                  <code class="runtime-identity-value">
                    {{ runtimeIdentity?.focus_version ?? t('focus.unknown') }}
                  </code>
                </dd>
              </div>
              <div>
                <dt>{{ t('focus.focusInstalledBuild') }}</dt>
                <dd v-if="runtimeIdentity?.installed_build">
                  <code class="runtime-identity-value">{{ runtimeIdentity.installed_build.channel }}/{{ runtimeIdentity.installed_build.build_id }}</code>
                </dd>
                <dd v-else class="runtime-identity-unavailable">
                  {{ t('focus.focusInstallIdentityUnavailable') }}
                </dd>
              </div>
              <div v-if="runtimeIdentity?.installed_build">
                <dt>{{ t('focus.focusSourceRevision') }}</dt>
                <dd>
                  <code class="runtime-identity-value">
                    {{ runtimeIdentity.installed_build.source_revision }}
                  </code>
                </dd>
              </div>
            </dl>
          </article>

          <article class="runtime-identity-card">
            <div class="settings-label">Codex app-server</div>
            <dl>
              <div>
                <dt>{{ t('focus.codexHandshakeIdentity') }}</dt>
                <dd v-if="runtimeIdentity?.codex_app_server">
                  <code class="runtime-identity-value">
                    {{ runtimeIdentity.codex_app_server.user_agent }}
                  </code>
                </dd>
                <dd v-else class="runtime-identity-unavailable">
                  {{ t('focus.codexIdentityUnavailable') }}
                </dd>
              </div>
            </dl>
          </article>
        </details>
      </section>

      <section v-else class="danger-panel">
        <div>
          <div class="settings-label danger-label">{{ t('focus.dangerZone') }}</div>
          <div class="settings-description">{{ t('focus.dangerZoneDescription') }}</div>
        </div>

        <Banner v-if="backendResetOutcomeUnknown" variant="danger">
          {{ t('focus.backendResetOutcomeUnknown') }}
        </Banner>
        <Banner v-else-if="backendResetResult" variant="info">
          {{ t('focus.backendResetSucceeded') }}
        </Banner>

        <div
          v-if="backendResetResult && !backendResetOutcomeUnknown"
          class="backend-reset-result"
        >
          <dl>
            <div>
              <dt>{{ t('focus.backendResetDetachedBindings') }}</dt>
              <dd>{{ backendResetResult.detached_binding_count }}</dd>
            </div>
            <div>
              <dt>{{ t('focus.backendResetInterruptedBindings') }}</dt>
              <dd>{{ backendResetResult.interrupted_binding_count }}</dd>
            </div>
            <div>
              <dt>{{ t('focus.backendResetRetiredRequests') }}</dt>
              <dd>{{ backendResetResult.retired_request_count }}</dd>
            </div>
            <div>
              <dt>{{ t('focus.backendResetPurgedThreads') }}</dt>
              <dd>{{ backendResetResult.purged_thread_count }}</dd>
            </div>
          </dl>
          <Banner v-if="backendResetResult.projection_warnings.length > 0" variant="warning">
            <div>
              <div>{{ t('focus.backendResetProjectionWarnings') }}</div>
              <ul>
                <li
                  v-for="(warning, index) in backendResetResult.projection_warnings"
                  :key="`${index}:${warning}`"
                >
                  {{ warning }}
                </li>
              </ul>
            </div>
          </Banner>
        </div>

        <div class="backend-reset-card">
          <div class="backend-reset-heading">
            <div>
              <div class="settings-label">{{ t('focus.backendResetTitle') }}</div>
              <div class="settings-description">{{ t('focus.backendResetDescription') }}</div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              :loading="backendResetLoading"
              :disabled="backendResetBusy"
              @click="emit('refreshBackendReset')"
            >
              <Icon name="refresh" size="sm" />
              {{ t('focus.backendResetRefresh') }}
            </Button>
          </div>

          <div v-if="backendResetPreview" class="backend-reset-preview">
            <dl>
              <div>
                <dt>{{ t('focus.backendResetStatus') }}</dt>
                <dd>{{ backendResetStatusLabel(backendResetPreview.status) }}</dd>
              </div>
              <div>
                <dt>{{ t('focus.backendResetInstance') }}</dt>
                <dd>{{ backendResetPreview.instance }}</dd>
              </div>
              <div>
                <dt>{{ t('focus.backendResetPendingRequests') }}</dt>
                <dd>{{ backendResetPreview.pending_request_count }}</dd>
              </div>
              <div>
                <dt>{{ t('focus.backendResetRunningBindings') }}</dt>
                <dd>{{ backendResetPreview.running_binding_count }}</dd>
              </div>
              <div>
                <dt>{{ t('focus.backendResetAttachedBindings') }}</dt>
                <dd>{{ backendResetPreview.attached_binding_count }}</dd>
              </div>
              <div>
                <dt>{{ t('focus.backendResetActiveLoadedThreads') }}</dt>
                <dd>{{ backendResetPreview.active_loaded_thread_count }}</dd>
              </div>
              <div>
                <dt>{{ t('focus.backendResetLoadedThreads') }}</dt>
                <dd>{{ backendResetPreview.loaded_thread_count }}</dd>
              </div>
            </dl>

            <Banner v-if="backendResetPreview.runtime_verification_failed" variant="warning">
              {{ t('focus.backendResetRuntimeVerificationFailed') }}
            </Banner>

            <div class="backend-reset-actions">
              <Button
                v-if="!backendResetOutcomeUnknown && backendResetPreview.status === 'available'"
                size="sm"
                variant="danger-soft"
                :loading="backendResetBusy"
                :disabled="backendResetLoading"
                @click="requestBackendReset"
              >
                {{ t('focus.backendResetConfirmSafe') }}
              </Button>
              <Button
                v-else-if="!backendResetOutcomeUnknown && backendResetPreview.status === 'force-only'"
                size="sm"
                variant="danger"
                :loading="backendResetBusy"
                :disabled="backendResetLoading"
                @click="requestBackendReset"
              >
                {{ t('focus.backendResetConfirmForce') }}
              </Button>
            </div>
          </div>
          <div v-else-if="!backendResetLoading" class="backend-reset-empty">
            {{ t('focus.backendResetNoPreview') }}
          </div>
        </div>
      </section>
    </div>
  </Dialog>
</template>

<style scoped>
.server-identity summary { cursor: pointer; padding: 10px 0; }
.server-identity article { margin-top: 8px; }
.settings-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.settings-sections {
  width: 100%;
}
.settings-sections :deep(.ui-seg__item) {
  min-width: 0;
  height: auto;
  min-height: 24px;
  flex: 1;
  line-height: var(--leading-tight);
  white-space: normal;
}
.settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  padding-bottom: var(--space-4);
  border-bottom: 1px solid var(--color-line);
}
.settings-label {
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: 500;
}
.settings-description {
  margin-top: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}
.settings-select {
  width: min(210px, 100%);
  flex: none;
}
.composer-shortcut-select { width: min(300px, 100%); }
.next-turn-note {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-accent-bd);
  border-radius: var(--radius-md);
  background: var(--color-accent-soft);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}
.archived-panel,
.archived-list,
.archived-meta,
.delete-confirm,
.delete-confirm label {
  display: flex;
  flex-direction: column;
}
.archived-panel,
.archived-list { gap: var(--space-3); }
.archived-panel { container-type: inline-size; }
.archived-heading,
.archived-row,
.archived-actions,
.delete-confirm > div {
  display: flex;
  align-items: center;
}
.archived-heading,
.archived-row { justify-content: space-between; gap: var(--space-4); }
.archived-list {
  max-height: min(52vh, 520px);
  overflow-y: auto;
}
.archived-row {
  padding: var(--space-3) 0;
  border-top: 1px solid var(--color-line);
}
.archived-meta { min-width: 0; flex: 1; gap: 2px; }
.archived-meta strong,
.archived-meta span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.archived-thread-id {
  display: block;
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: normal;
  cursor: text;
  user-select: text;
  -webkit-user-select: text;
}
.archived-meta span,
.archived-meta code,
.delete-confirm label {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.archived-actions,
.delete-confirm > div { gap: var(--space-2); }
.archived-actions { flex: none; flex-wrap: wrap; }
.delete-confirm { flex: 1; max-width: 420px; gap: var(--space-2); }
.delete-confirm label { gap: var(--space-1); }
.delete-confirm input {
  width: 100%;
  padding: var(--space-2);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-sm);
  outline: none;
  background: var(--color-surface-raised);
  color: var(--color-text);
  font-family: var(--font-mono);
}
.delete-confirm input:focus {
  border-color: var(--color-accent);
  box-shadow: var(--p-focus-ring);
}
.archived-empty {
  padding: var(--space-6) var(--space-3);
  border-top: 1px solid var(--color-line);
  color: var(--color-text-muted);
  text-align: center;
}
.about-panel,
.runtime-identity-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.about-panel {
  max-height: min(62vh, 620px);
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: var(--space-2);
  scrollbar-color: var(--color-text-muted) transparent;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
}
.about-panel::-webkit-scrollbar { width: 10px; }
.about-panel::-webkit-scrollbar-track { background: transparent; }
.about-panel::-webkit-scrollbar-thumb {
  border: 3px solid transparent;
  border-radius: 999px;
  background-clip: padding-box;
  background-color: var(--color-text-muted);
}
.about-panel::-webkit-scrollbar-thumb:hover { background-color: var(--color-text); }
.runtime-identity-card {
  padding: var(--space-4);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
}
.runtime-identity-card dl {
  display: grid;
  gap: var(--space-3);
  margin: 0;
}
.runtime-identity-card dl > div {
  display: grid;
  grid-template-columns: minmax(120px, 0.45fr) minmax(0, 1fr);
  gap: var(--space-2) var(--space-4);
  min-width: 0;
}
.runtime-identity-card dt,
.runtime-identity-unavailable {
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
.runtime-identity-card dd {
  min-width: 0;
  margin: 0;
}
.runtime-identity-value {
  display: block;
  max-width: 100%;
  color: var(--color-text);
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
  white-space: normal;
  cursor: text;
  user-select: text;
  -webkit-user-select: text;
}
.about-update-section,
.update-card,
.update-field,
.update-status {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.update-card {
  padding: var(--space-4);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
}
.update-field input {
  width: 100%;
  box-sizing: border-box;
  padding: var(--space-2);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font-family: var(--font-mono);
}
.update-advanced summary { cursor: pointer; font-size: var(--text-sm); color: var(--color-text-muted); }
.update-advanced p { margin: var(--space-2) 0; }
.update-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.update-status { margin: 0; }
.update-status > div {
  display: grid;
  grid-template-columns: minmax(120px, .4fr) minmax(0, 1fr);
  gap: var(--space-2);
}
.update-status dt { color: var(--color-text-muted); font-size: var(--text-sm); }
.update-status dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }
.update-operation-id code { user-select: text; -webkit-user-select: text; }
.update-operation-id dd {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.danger-panel,
.backend-reset-card,
.backend-reset-preview,
.backend-reset-result {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.danger-label {
  color: var(--color-danger);
}
.backend-reset-card {
  padding: var(--space-4);
  border: 1px solid var(--color-danger-bd);
  border-radius: var(--radius-md);
}
.backend-reset-heading,
.backend-reset-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}
.backend-reset-preview dl,
.backend-reset-result dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2) var(--space-4);
  margin: 0;
}
.backend-reset-preview dl div,
.backend-reset-result dl div {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  min-width: 0;
}
.backend-reset-preview dt,
.backend-reset-result dt,
.backend-reset-empty {
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
.backend-reset-preview dd,
.backend-reset-result dd {
  margin: 0;
  color: var(--color-text);
  font-family: var(--font-mono);
  font-size: var(--text-sm);
}
.backend-reset-result ul {
  margin: var(--space-1) 0 0;
  padding-left: var(--space-4);
}
.backend-reset-actions {
  justify-content: flex-end;
}
.backend-reset-empty {
  padding: var(--space-4) 0;
  text-align: center;
}
@container (max-width: 480px) {
  .archived-heading,
  .archived-row {
    align-items: stretch;
    flex-direction: column;
  }
  .archived-actions,
  .delete-confirm > div {
    justify-content: flex-end;
  }
  .delete-confirm {
    width: 100%;
    max-width: none;
  }
}
@media (max-width: 640px) {
  .settings-row {
    align-items: flex-start;
    flex-direction: column;
  }
  .settings-select {
    width: 100%;
  }
  .backend-reset-heading {
    align-items: stretch;
    flex-direction: column;
  }
  .backend-reset-preview dl,
  .backend-reset-result dl {
    grid-template-columns: minmax(0, 1fr);
  }
  .runtime-identity-card dl > div {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
