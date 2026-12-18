import { computed, ref, watch, type ComputedRef } from 'vue';
import { safeGetString, safeSetString, STORAGE_KEYS } from '../../lib/storage';
import type { ComposerSurfaceMode } from '../../types';

interface LayoutProps {
  sessionId?: string;
  composerSessionId?: string;
  narrowViewport?: boolean;
  localReadOnly?: boolean;
  sessionLoading?: boolean;
  composerReady: boolean;
  readingMode: boolean;
  readingModeEnabled: boolean;
  turns: readonly unknown[];
}

export function useComposerLayout(
  props: LayoutProps,
  interactionPending: ComputedRef<boolean>,
  emit: { (event: 'enterReadingMode'): void; (event: 'exitReadingMode'): void },
) {
  // The same Composer stays mounted in reading mode, full-page editing and split view.
  const composerSurfaceMode = ref<ComposerSurfaceMode>('compact');
  let editorFromReading = false;

  function setComposerSurfaceMode(mode: ComposerSurfaceMode, fromReading = false): void {
    editorFromReading = fromReading;
    composerSurfaceMode.value = mode;
  }

  watch(() => props.composerSessionId ?? props.sessionId ?? '', () => {
    setComposerSurfaceMode('compact');
  }, { flush: 'sync' });

  watch(() => props.narrowViewport, () => {
    setComposerSurfaceMode('compact');
  }, { flush: 'sync' });

  watch(() => props.readingMode, reading => {
    if (reading && props.narrowViewport) setComposerSurfaceMode('compact');
  });

  const mobileEditorExpanded = computed(() => props.narrowViewport === true
    && composerSurfaceMode.value === 'expanded' && !props.readingMode
    && !interactionPending.value);

  const allowReadingSwitch = computed(() => (
    props.narrowViewport && props.readingModeEnabled && props.composerReady
    && !!props.sessionId && !props.localReadOnly && !props.sessionLoading && props.turns.length > 0
    && !interactionPending.value
  ));
  function editFromReading(): void {
    if (!props.readingMode || !allowReadingSwitch.value) return;
    setComposerSurfaceMode('expanded', true);
    emit('exitReadingMode');
  }

  function backFromEditor(): void {
    if (editorFromReading && allowReadingSwitch.value) emit('enterReadingMode');
    else setComposerSurfaceMode('compact');
  }

  // The conversation already excludes both the sidebar and the detail panel.
  // Keep the preferred width independent of the temporary space available.
  const conversationWidth = ref(0);
  const minTranscriptWidth = 560;
  const minEditorWidth = 360;
  const defaultEditorWidth = 420;
  const preferredEditorWidth = ref(defaultEditorWidth);
  const preferSide = ref(safeGetString(STORAGE_KEYS.composerPosition) === 'right');
  const canDockRight = computed(() => !!props.sessionId && !props.narrowViewport && !props.localReadOnly
    && conversationWidth.value >= minTranscriptWidth + minEditorWidth);
  const sideEditor = computed(() => preferSide.value && canDockRight.value && !props.readingMode);
  const maxEditorWidth = computed(() => conversationWidth.value - minTranscriptWidth);
  const sideWidth = computed(() => sideEditor.value ? Math.min(preferredEditorWidth.value, maxEditorWidth.value) : 0);

  function toggleEditorPosition(): void {
    if (!canDockRight.value) return;
    preferSide.value = !preferSide.value;
    safeSetString(STORAGE_KEYS.composerPosition, preferSide.value ? 'right' : 'bottom');
    setComposerSurfaceMode('compact');
  }

  return {
    composerSurfaceMode, setComposerSurfaceMode, mobileEditorExpanded,
    allowReadingSwitch, editFromReading, backFromEditor,
    conversationWidth, minEditorWidth, defaultEditorWidth, preferredEditorWidth,
    canDockRight, sideEditor, maxEditorWidth, sideWidth, toggleEditorPosition,
  };
}
