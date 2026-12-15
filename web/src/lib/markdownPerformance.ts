export type MarkdownCodeRenderer = 'pre' | 'shiki';

export interface MarkdownRenderPlan {
  codeRenderer: MarkdownCodeRenderer;
  codeFenceCount: number;
  codeChars: number;
  headingCount: number;
  chunked: boolean;
}

const HEAVY_TEXT_CHARS = 120_000;
const HEAVY_CODE_CHARS = 60_000;
const HEAVY_CODE_FENCES = 32;
const HEAVY_SINGLE_FENCE_CHARS = 30_000;
const LONG_REPLY = { chars: 16_384, lines: 400, headings: 20, fences: 16 };
const FENCE = new RegExp('^ {0,3}(`{3,}|~{3,})');
const ATX_HEADING = new RegExp('^ {0,3}#{1,6}(?:\\s|$)');
const SETEXT_UNDERLINE = new RegExp('^ {0,3}(?:=+|-+)\\s*$');

/** Cheap admission hints only. The Markdown parser owns the actual outline. */
export function markdownRenderPlan(text: string): MarkdownRenderPlan {
  let codeFenceCount = 0, codeChars = 0, longestFence = 0;
  let headings = 0, lines = 0;
  let fence: string | undefined, codeStart = 0;
  let possibleTitle = false;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(start, end);
    lines++;
    const marker = FENCE.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) {
        const length = Math.max(0, start - codeStart - 1);
        codeChars += length;
        longestFence = Math.max(longestFence, length);
        codeFenceCount++;
        fence = undefined;
      }
    } else if (marker) {
      fence = marker;
      codeStart = end + 1;
      possibleTitle = false;
    } else if (ATX_HEADING.test(line) || (possibleTitle && SETEXT_UNDERLINE.test(line))) {
      headings++;
      possibleTitle = false;
    } else possibleTitle = line.trim().length > 0;
    start = end + 1;
  }

  const heavy =
    text.length >= HEAVY_TEXT_CHARS ||
    codeChars >= HEAVY_CODE_CHARS ||
    codeFenceCount >= HEAVY_CODE_FENCES ||
    longestFence >= HEAVY_SINGLE_FENCE_CHARS;

  return {
    codeRenderer: heavy ? 'pre' : 'shiki',
    codeFenceCount,
    codeChars,
    headingCount: headings,
    chunked: text.length >= LONG_REPLY.chars || lines >= LONG_REPLY.lines
      || headings >= LONG_REPLY.headings || codeFenceCount >= LONG_REPLY.fences,
  };
}
