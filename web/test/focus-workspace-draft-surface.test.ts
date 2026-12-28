import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function source(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}

describe('Focus targetless workspace draft surface', () => {
  it('defines the responsive shell as viewport width rather than device type', () => {
    const viewport = source('../src/composables/useNarrowViewport.ts');
    const app = source('../src/focus/FocusApp.vue');
    const question = source('../src/components/chat/QuestionCard.vue');
    const approval = source('../src/components/chat/ApprovalCard.vue');

    expect(viewport).toContain('export const NARROW_VIEWPORT_MAX_WIDTH = 640;');
    expect(viewport).toContain('window.matchMedia(NARROW_VIEWPORT_QUERY)');
    expect(viewport).toContain('export function useNarrowViewport(): Ref<boolean>');
    expect(viewport).not.toMatch(/navigator|userAgent|touchPoints/u);
    expect(app).toContain('const isNarrowViewport = useNarrowViewport();');
    expect(app).not.toMatch(/\b(?:isMobile|useIsMobile|MobileTopBar|MobileSwitcherSheet)\b/u);
    expect(question).toContain('NARROW VIEWPORT (≤640px)');
    expect(approval).toContain('NARROW VIEWPORT (≤640px)');
    expect(question).not.toContain('MOBILE (≤640px)');
    expect(approval).not.toContain('MOBILE (≤640px)');
  });

  it('retains Kimi provenance across responsive-path renames', () => {
    const manifest = JSON.parse(source('../provenance/kimi-web-files.json')) as {
      format_version: number;
      files: Record<string, string | null>;
      upstream_path_overrides: Record<string, string>;
      focus_owned_files: string[];
    };
    const expected = {
      'src/components/narrow/NarrowSwitcherSheet.vue': 'src/components/mobile/MobileSwitcherSheet.vue',
      'src/components/narrow/NarrowTopBar.vue': 'src/components/mobile/MobileTopBar.vue',
      'src/composables/useNarrowViewport.ts': 'src/composables/useIsMobile.ts',
      'src/i18n/locales/en/narrow.ts': 'src/i18n/locales/en/mobile.ts',
      'src/i18n/locales/zh/narrow.ts': 'src/i18n/locales/zh/mobile.ts',
    };

    expect(manifest.format_version).toBe(2);
    expect(manifest.upstream_path_overrides).toMatchObject(expected);
    for (const localPath of Object.keys(expected)) {
      expect(manifest.files[localPath]).toMatch(/^[0-9a-f]{64}$/u);
      expect(manifest.focus_owned_files).not.toContain(localPath);
    }
  });

  it('uses one responsive ConversationPane for wide and narrow empty composers', () => {
    const app = source('../src/focus/FocusApp.vue');

    expect(app.match(/<ConversationPane\b/gu)).toHaveLength(1);
    expect(app).toContain(':narrow-viewport="isNarrowViewport"');
    expect(app).toContain(':session-id="client.activeThreadId.value"');
    expect(app).toContain(':composer-ready="client.scopeReady.value && !client.snapshot.value?.resume_required"');
    expect(app).toContain(':status="client.status.value"');
    expect(app).toContain(
      ':draft-create-outcome-unknown="client.unknownThreadCreateDraftExists.value"',
    );
  });

  it('shows the targetless Composer only when no thread is selected', () => {
    const pane = source('../src/components/chat/ConversationPane.vue');
    const app = source('../src/focus/FocusApp.vue');

    expect(pane).toContain('const showTargetlessComposer = computed(() => (');
    expect(pane).toContain('!props.sessionId');
    expect(pane).toContain('&& props.turns.length === 0');
    expect(pane).toContain('&& !props.sessionLoading');
    expect(pane.match(/v-if="[^"]*showTargetlessComposer[^"]*"/gu)).toHaveLength(3);
    expect(pane).not.toContain('turns.length === 0 && !sessionLoading');
    expect(app).toContain(':session-loading="client.conversationLoading.value"');
  });

  it('shows the exact confirmed targetless cwd without treating workspace inventory as authority', () => {
    const pane = source('../src/components/chat/ConversationPane.vue');

    expect(pane).toContain('return w?.name || props.workspaceName || props.status.cwd;');
    expect(pane).toContain('!props.sessionId');
    expect(pane).toContain('&& props.composerReady');
    expect(pane).toContain('&& !props.starting');
    expect(pane).toContain('&& !props.draftCreateOutcomeUnknown');
    expect(pane).toContain('&& !!props.status.cwd');
    expect(pane).toContain("t('focus.newConversationCwdHint', { path: status.cwd })");
  });

  it('keeps the next-conversation hint hidden after a create has an unknown outcome', () => {
    const pane = source('../src/components/chat/ConversationPane.vue');
    const app = source('../src/focus/FocusApp.vue');

    expect(pane).toContain('draftCreateOutcomeUnknown?: boolean;');
    expect(pane).toContain('&& !props.draftCreateOutcomeUnknown');
    expect(app).toContain(
      ':draft-create-outcome-unknown="client.unknownThreadCreateDraftExists.value"',
    );
  });

  it('keeps the cwd, workspace-picker, and /cd guidance synchronized in English and Chinese', () => {
    const en = source('../src/i18n/locales/en/focus.ts');
    const zh = source('../src/i18n/locales/zh/focus.ts');

    expect(en).toContain(
      "newConversationCwdHint: 'Working directory: {path}. Choose an existing workspace above, or enter /cd <directory> to use another directory on the Focus host. New conversations in this browser tab keep using the selected directory until you change it again.'",
    );
    expect(en).toContain(
      "cdUsage: 'Use /cd <an existing directory on this Focus host>. New conversations in this browser tab keep using that directory until you change it again.'",
    );
    expect(zh).toContain(
      "newConversationCwdHint: '工作目录：{path}。可从上方选择已有工作区，或输入 /cd <目录> 使用 Focus 主机上的其他目录。当前浏览器标签页的后续新会话会继续使用所选目录，直到再次切换。'",
    );
    expect(zh).toContain(
      "cdUsage: '请使用 /cd <Focus 主机上真实存在的目录>。当前浏览器标签页的后续新会话会继续使用该目录，直到再次切换。'",
    );
  });
});
