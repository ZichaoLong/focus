<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useConfirmDialog } from '../composables/useConfirmDialog';
import type { ColorScheme } from '../composables/client/useAppearance';
import type { ComposerSendShortcut } from '../components/chat/composerSendShortcut';
import FocusSettingsDialog from './FocusSettingsDialog.vue';
import type { useFocusWebClient } from './useFocusWebClient';
import type { FocusBackendResetPreview, FocusUpdateTarget } from './types';

type FocusClient = ReturnType<typeof useFocusWebClient>;

const props = defineProps<{
  open: boolean;
  showArchived?: boolean;
  client: FocusClient;
  colorScheme: ColorScheme;
  activityFaviconEnabled: boolean;
  composerSendShortcut: ComposerSendShortcut;
  setColorScheme: (value: ColorScheme) => void;
  setActivityFaviconEnabled: (value: boolean) => void;
  setComposerSendShortcut: (value: ComposerSendShortcut) => void;
  confirmBackendReset: (preview: FocusBackendResetPreview) => Promise<void>;
  confirmUpdateSource: (url: string) => Promise<void>;
  confirmFocusUpdate: (operationId: string) => Promise<void>;
}>();

const emit = defineEmits<{ 'update:open': [value: boolean] }>();
const { t } = useI18n();
const { confirm } = useConfirmDialog();

async function cancelPreparation(operationId: string): Promise<void> {
  const operation = props.client.updateStatus.value;
  if (!operation || operation.operation_id !== operationId) return;
  if (operation.state === 'ready' && !await confirm({
    title: t('focus.updateDiscardTitle'),
    message: t('focus.updateDiscardMessage', {
      target: operation.target, revision: operation.resolved_commit.slice(0, 12),
    }),
    confirmLabel: t('focus.updateDiscard'),
    cancelLabel: t('focus.cancel'),
    variant: 'danger',
    defaultAction: 'cancel',
  })) return;
  await props.client.cancelUpdate(operationId);
}

async function checkUpdate(target: FocusUpdateTarget, commit: string, force = false): Promise<void> {
  const operation = props.client.updateStatus.value;
  if (force && !await confirm({
    title: t('focus.updateForceTitle'),
    message: t('focus.updateForceMessage', { target: [target, commit].filter(Boolean).join(' ') }),
    confirmLabel: t('focus.updateForce'),
    cancelLabel: t('focus.cancel'),
    variant: 'danger',
    defaultAction: 'cancel',
  })) return;
  if (operation?.operation_id !== props.client.updateStatus.value?.operation_id) return;
  await props.client.checkUpdate(target, commit, force);
}
</script>

<template>
  <FocusSettingsDialog
    :open="props.open"
    :show-archived="props.showArchived"
    :open-list-settings="props.client.api.openListSettings?.bind(props.client.api)"
    :data-retention="props.client.dataRetention"
    :color-scheme="props.colorScheme"
    :turn-window-limit="props.client.turnWindowLimit.value"
    :activity-favicon-enabled="props.activityFaviconEnabled"
    :composer-send-shortcut="props.composerSendShortcut"
    :connection="props.client.connection.value"
    :approval-policy="props.client.approvalPolicy.value"
    :approval-policies="props.client.meta.value?.approval_policies ?? []"
    :reasoning-effort="props.client.thinking.value ?? ''"
    :reasoning-effort-options="props.client.reasoningEffortOptions.value"
    :permissions-profile-id="props.client.permissionsProfileId.value"
    :permissions-profiles="props.client.meta.value?.permissions_profiles ?? []"
    :runtime-identity="props.client.meta.value?.runtime_identity ?? null"
    :archived-batch="props.client.archivedBatch"
    :archived-threads="props.client.archivedThreads.value"
    :archived-loading="props.client.archivedLoading.value"
    :archived-truncated="props.client.archivedTruncated.value"
    :archived-limit="props.client.archivedLimit.value"
    :lifecycle-busy-by-thread="props.client.mutationBusyByThread.value"
    :backend-reset-preview="props.client.backendResetPreview.value"
    :backend-reset-result="props.client.backendResetResult.value"
    :backend-reset-loading="props.client.backendResetLoading.value"
    :backend-reset-busy="props.client.backendResetBusy.value"
    :backend-reset-outcome-unknown="props.client.backendResetOutcomeUnknown.value"
    :update-status="props.client.updateStatus.value"
    :update-loading="props.client.updateLoading.value"
    :update-busy="props.client.updateBusy.value"
    :update-operation-active="props.client.updateOperationActive.value"
    :update-actions-disabled="props.client.updateActionsDisabled.value"
    :update-status-stale="props.client.updateStatusStale.value"
    :update-notice="props.client.updateNotice.value"
    :update-observed-at="props.client.updateObservedAt.value"
    @update:open="emit('update:open', $event)"
    @set-color-scheme="props.setColorScheme($event)"
    @set-turn-window-limit="props.client.setTurnWindowLimit($event)"
    @set-activity-favicon-enabled="props.setActivityFaviconEnabled($event)"
    @set-composer-send-shortcut="props.setComposerSendShortcut($event)"
    @set-approval-policy="props.client.setApprovalPolicy($event)"
    @set-reasoning-effort="props.client.setReasoningEffort($event)"
    @set-permissions-profile="props.client.setPermissionsProfile($event)"
    @refresh-archived="props.client.refreshArchivedThreads"
    @unarchive="props.client.unarchiveThread($event)"
    @delete-thread="(threadId, confirmation) => props.client.deleteThread(threadId, confirmation)"
    @refresh-backend-reset="props.client.refreshBackendReset"
    @confirm-backend-reset="props.confirmBackendReset"
    @refresh-update="props.client.refreshUpdateStatus"
    @configure-update-source="props.confirmUpdateSource"
    @check-update="checkUpdate"
    @cancel-update="cancelPreparation"
    @apply-update="props.confirmFocusUpdate"
  />
</template>
