import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

export function codeBlockInfo(
  state: EditorState,
  node: SyntaxNode,
): { from: number; to: number; language: string } | null {
  const info = node.getChild('CodeInfo');
  if (!info) return null;
  const { from, to } = info;
  const language = state.sliceDoc(from, to).match(/\S+/)?.[0].toLowerCase() ?? '';
  return { from, to, language };
}

export function codeBlockRange(state: EditorState, node: SyntaxNode) {
  const { from, to } = node;
  const first = state.doc.lineAt(from);
  const [opening, closing] = node.getChildren('CodeMark');
  const fence = opening ? state.sliceDoc(opening.from, opening.to) : '```';
  // List markers belong on the opening line only; subsequent lines use indentation.
  const prefix = state
    .sliceDoc(first.from, from)
    .replace(/(?:[-+*]|\d+[.)])([ \t]+)/g, (marker) => ' '.repeat(marker.length));
  const closed = closing !== undefined;
  const contentFrom = Math.min(first.to + 1, to);
  return {
    from,
    to,
    fence,
    closed,
    opening: opening ? { from: opening.from, to: opening.to } : undefined,
    closing: closing ? { from: closing.from, to: closing.to } : undefined,
    prefix,
    contentFrom,
    contentTo: Math.max(contentFrom, closing ? state.doc.lineAt(closing.from).from - 1 : to),
  };
}

export type CodeBlockRange = ReturnType<typeof codeBlockRange>;

export function codePrefixLength(text: string, prefix: string): number {
  let offset = 0;
  const quotes = prefix.match(/>/g)?.length ?? 0;
  for (let depth = 0; depth < quotes; depth += 1) {
    const marker = text.slice(offset).match(/^[ \t]{0,3}>[ \t]?/);
    if (!marker) return offset;
    offset += marker[0].length;
  }
  const indentation = quotes
    ? prefix.slice(prefix.lastIndexOf('>') + 1).replace(/^[ \t]/, '')
    : prefix;
  for (let index = 0; index < indentation.length && /[ \t]/.test(text[offset] ?? ''); index += 1)
    offset += 1;
  return offset;
}

export function codeBlockText(state: EditorState, block: CodeBlockRange): string {
  const text = state.sliceDoc(block.contentFrom, block.contentTo);
  if (!block.prefix) return text;
  return text
    .split('\n')
    .map((line) => line.slice(codePrefixLength(line, block.prefix)))
    .join('\n');
}
