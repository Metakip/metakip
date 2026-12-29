import { DocInput, syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { NodeType, Tree } from '@lezer/common';
import { markdownParser } from './markdownSyntax';

const cache = new WeakMap<EditorView, { base: Tree; from: number; tree: Tree }>();

/** A scrollbar jump or large paste can outrun the background parser by many
 * pages. Parse only a small window of Markdown (no nested code languages)
 * while it catches up. This tree is for display only, never editor commands. */
export function viewportSyntax(view: EditorView): Tree {
  const { state, viewport } = view;
  const base = syntaxTree(state);
  if (base.length >= viewport.to) return base;
  const { doc } = state;
  // The base tree already supplies the parsed portion of a straddling viewport.
  const frontier = base.length ? doc.lineAt(base.length).to + 1 : 0;
  const cached = cache.get(view);
  if (
    cached?.base === base &&
    cached.from <= Math.max(frontier, viewport.from) &&
    cached.tree.length >= viewport.to
  ) {
    return cached.tree;
  }
  const start = doc.lineAt(Math.max(0, viewport.from - 4096)).from;
  const from = Math.max(start, frontier);
  const to = doc.lineAt(Math.min(doc.length, viewport.to + 2048)).to;
  // Never synchronously parse a giant single line or an unbounded selection.
  if (from >= to || to - from > 65536) return base;
  const fragment = markdownParser.parse(new DocInput(doc), [], [{ from, to }]);
  const tree = new Tree(NodeType.none, [base, fragment], [0, from], to);
  cache.set(view, { base, from, tree });
  return tree;
}
