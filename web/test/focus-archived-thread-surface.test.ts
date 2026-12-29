import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';


function source(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}


describe('Focus archived-thread settings surface', () => {
  it('shows the full selectable thread id and reflows against the dialog container', () => {
    const dialog = source('../src/focus/FocusArchivedThreads.vue');

    expect(dialog).toContain('<code class="archived-thread-id">{{ thread.id }}</code>');
    expect(dialog).toMatch(/\.archived-panel \{[^}]*container-type: inline-size;/u);
    expect(dialog).toContain('@container (max-width: 480px)');
    expect(dialog).toMatch(/\.archived-thread-id \{[\s\S]*?overflow-wrap: anywhere;[\s\S]*?white-space: normal;[\s\S]*?user-select: text;/u);
    expect(dialog).toMatch(/@container \(max-width: 480px\) \{[\s\S]*?\.archived-row \{[\s\S]*?flex-direction: column;/u);
  });

  it('routes all settings deletion through the reviewed archive selection', () => {
    const dialog = source('../src/focus/FocusArchivedThreads.vue');
    expect(dialog.match(/class="delete-confirm"/gu)).toHaveLength(1);
    expect(dialog).toContain('initial-focus=".batch-cancel"');
    for (const component of ['FocusArchivedThreads', 'FocusSettingsDialog', 'FocusSettingsSurface']) {
      expect(source(`../src/focus/${component}.vue`)).not.toMatch(/deleteThread|delete-thread/u);
    }
  });
});
