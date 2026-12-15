import { describe, expect, it } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from '@vue/server-renderer';
import { createI18n } from 'vue-i18n';
import { markdownChunks } from '../src/lib/markdownChunks';
import { markdownRenderPlan } from '../src/lib/markdownPerformance';
import { replyOutline } from '../src/components/chat/replyNavigation';
import Markdown from '../src/components/chat/Markdown.vue';

function flatten(nodes: unknown[]): Record<string, unknown>[] {
  return nodes.flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const node = value as Record<string, unknown>;
    return [node, ...Object.values(node).flatMap(child => Array.isArray(child) ? flatten(child)
      : child && typeof child === 'object' ? flatten([child]) : [])];
  });
}
const padding = Array.from({ length: 60 }, (_, i) => `段落 ${i} ${'内容 '.repeat(80)}`).join('\n\n');

describe('progressive reply Markdown', () => {
  it('admits dense replies without counting fenced headings or switching highlighters prematurely', () => {
    const code = '   ~~~text\r\n# example\r\n   ~~~~\r\n';
    for (const [part, limit] of [['x', 16_384], ['line\n', 400], ['## title\n', 20], ['title\n===\n', 20], [code, 16]] as const) {
      expect(markdownRenderPlan(part.repeat(limit - 1)).chunked).toBe(false);
      expect(markdownRenderPlan(part.repeat(limit))).toMatchObject({ chunked: true, codeRenderer: 'shiki' });
    }
    expect(markdownRenderPlan(code.repeat(32))).toMatchObject({ codeFenceCount: 32, codeRenderer: 'pre' });
    expect(markdownRenderPlan('~~~~\n' + '# heading\n~~~\n'.repeat(30) + '~~~~')).toMatchObject({
      codeFenceCount: 1, chunked: false,
    });
  });

  it('indexes real headings once and keeps repeated and skipped levels in source order', () => {
    const source = ['Intro', '## **Root**', '#### [Child](https://example.com)', '~~~\n## fake\n~~~',
      '### Child', '## Root', 'Section\n-------', 'Body'].join('\n\n');
    const chunks = markdownChunks(source);
    const outline = replyOutline(chunks.flatMap(chunk => chunk.headings));
    expect(outline.map(entry => [entry.title, entry.node, entry.depth, entry.parent?.node])).toEqual([
      ['Root', 1, 0, undefined], ['Child', 2, 1, 1], ['Child', 4, 1, 1],
      ['Root', 5, 0, undefined], ['Section', 6, 0, undefined],
    ]);
    expect(outline.filter(entry => entry.hasChildren).map(entry => entry.node)).toEqual([1]);
  });

  it('moves a heading with its paragraph, bounds groups and leaves large single structures intact', () => {
    const prefix = 'paragraph\n\n'.repeat(23);
    const chunks = markdownChunks(prefix + '## Details\n\nbody\n\n' + padding);
    expect(chunks[1]?.start).toBe(23);
    expect(chunks[1]?.nodes.slice(0, 2).map(node => node.type)).toEqual(['heading', 'paragraph']);
    expect(chunks.every(chunk => chunk.nodes.length <= 24)).toBe(true);
    const single = markdownChunks('| a | b |\n| --- | --- |\n' + '| aaa | bbb |\n'.repeat(1200)
      + '\n' + '- a long list entry\n'.repeat(800));
    expect(single.map(chunk => chunk.nodes.map(node => node.type))).toEqual([['table'], ['list']]);
  });

  it('keeps dense live output outside the settled reply window and shows every diff line', async () => {
    const diff = Array.from({ length: 75 }, (_, i) => `+line ${i}`).join('\n');
    const text = '## Heading\n\n'.repeat(20) + '~~~diff\n' + diff + '\n~~~';
    const app = createSSRApp({ render: () => h(Markdown, { text, progressive: true, streaming: true }) });
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: {} } }));
    app.provide('resolveImage', undefined);
    const html = await renderToString(app);
    expect(html).not.toContain('data-transcript-chunk');
    expect(html).toContain('line 38');
    expect(html).toContain('line 74');
  });

  it('keeps document references, nested lists, table math and complete fences across groups', () => {
    const table = String.raw`| A | B |
| --- | --- |
| \(\lvert x\rvert\) | **重点。**随后 |`;
    const source = `[early][ref]\n\n${padding}\n\n${table}\n\n- parent\n  - child\n\n\`\`\`js\n${'code\n'.repeat(3000)}\`\`\`\n\n[ref]: https://example.com/end`;
    const chunks = markdownChunks(source);
    expect(chunks.length).toBeGreaterThan(2);
    const all = flatten(chunks.flatMap(chunk => chunk.nodes));
    expect(all.find(node => node.type === 'link')?.href).toBe('https://example.com/end');
    expect(all.filter(node => node.type === 'table')).toHaveLength(1);
    expect(all.find(node => node.type === 'math_inline')?.content).toContain('lvert');
    const code = all.filter(node => node.type === 'code_block');
    expect(code).toHaveLength(1); expect(code[0]?.code).toBe('code\n'.repeat(3000));
    expect(all.filter(node => node.type === 'list')).toHaveLength(2);
    expect(chunks.flatMap(chunk => chunk.nodes).filter(node => node.type === 'paragraph')).toHaveLength(61);
  });

  it('preserves text labels in table formulas and operators across long-reply chunks', () => {
    const inline = String.raw`\text{sum：} + \mathrm{log} + |A|`;
    const block = String.raw`\sum_{i=1}^{n} i`;
    const source = `| Formula | Notes |\n| --- | --- |\n| \\(${inline}\\) | kept |\n\n${padding}\n\n$$${block}$$`;
    const chunks = markdownChunks(source);
    expect(chunks.length).toBeGreaterThan(2);
    const all = flatten(chunks.flatMap(chunk => chunk.nodes));
    expect(all.filter(node => node.type === 'math_inline')).toMatchObject([{ content: inline, raw: `\\(${inline}\\)` }]);
    expect(all.filter(node => node.type === 'math_block')).toMatchObject([{ content: block, raw: `$$${block}$$` }]);
  });

  it.each([false, true])('preserves every original diff line without applying/omitting it (long=%s)', async (long) => {
    const diff = Array.from({ length: 100 }, (_, i) => `${i % 2 ? '+' : '-'}LINE ${i}`).join('\n');
    const source = `\`\`\`diff\n${diff}\n\`\`\``;
    expect(markdownChunks(source)[0]?.nodes[0]).toMatchObject({ type: 'code_block', language: 'diff', code: `${diff}\n`, diff: false });
    const app = createSSRApp({ render: () => h(Markdown, { text: long ? `${padding}\n\n${padding}\n\n${source}` : source, progressive: true }) });
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: {} } }));
    app.provide('resolveImage', undefined);
    const html = await renderToString(app);
    const text = html.replace(/<[^>]+>/g, '');
    expect(text).toContain('-LINE 50'); expect(text).toContain('+LINE 99');
    expect(html).not.toContain('linesOmitted');
  });
});
