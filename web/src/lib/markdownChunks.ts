import { getMarkdown, parseMarkdownToStructure, type BaseNode } from 'markstream-vue';
import type { HeadingNode, ParsedNode } from 'stream-markdown-parser';
import { configureFocusMarkdown } from './markdownParser';

export interface ReplyHeading { node: number; level: number; title: string }
export interface MarkdownChunk {
  start: number;
  nodes: BaseNode[];
  headings: ReplyHeading[];
  characters: number;
  lines: number;
}

function headingText(nodes: ParsedNode[]): string {
  return nodes.map(node => {
    if ('children' in node && Array.isArray(node.children)) return headingText(node.children);
    if (node.type === 'image') return 'alt' in node ? node.alt : '';
    return node.type === 'inline_code' ? node.code : node.raw;
  }).join('');
}

function newChunk(start: number): MarkdownChunk {
  return { start, nodes: [], headings: [], characters: 0, lines: 0 };
}

/** Parse once with document-wide references, then group whole top-level nodes. */
export function markdownChunks(source: string): MarkdownChunk[] {
  const md = configureFocusMarkdown(getMarkdown('focus-progressive-reply'));
  const nodes = parseMarkdownToStructure(source, md, { final: true, streamParse: false });
  // The upstream diff parser applies patches. Read the complete original fence
  // instead, including deletions, also when nested inside a list or quotation.
  function preserveDiff(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (node.type === 'code_block' && node.diff && typeof node.raw === 'string') {
      node.code = node.raw; node.language = 'diff'; node.diff = false;
      delete node.originalCode; delete node.updatedCode;
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(preserveDiff);
      else if (child && typeof child === 'object') preserveDiff(child);
    }
  }
  const chunks: MarkdownChunk[] = [];
  let chunk = newChunk(0);
  for (const [index, node] of nodes.entries()) {
    const heading = node.type === 'heading' ? node as HeadingNode : null;
    // Break near a natural boundary and leave room for the first body node.
    const nextSize = heading ? nodes[index + 1]?.raw.length ?? 0 : 0;
    if (chunk.nodes.length && (chunk.characters + node.raw.length + nextSize > 12_000
      || chunk.nodes.length >= 24 || (heading && (chunk.nodes.length >= 12 || chunk.characters >= 6000)))) {
      chunks.push(chunk);
      chunk = newChunk(index);
    }
    if (heading) {
      const title = headingText(heading.children).trim() || heading.text.trim();
      if (title) chunk.headings.push({ node: index, level: heading.level, title });
    }
    preserveDiff(node);
    chunk.nodes.push(node);
    chunk.characters += node.raw.length;
    // Allow for block gaps, heading margins, code headers and padded table cells.
    const lines = node.raw.split('\n').length;
    chunk.lines += lines + (heading || node.type === 'code_block' ? 1
      : node.type === 'table' ? lines * 0.6 : 0.35);
  }
  if (chunk.nodes.length) chunks.push(chunk);
  return chunks;
}
