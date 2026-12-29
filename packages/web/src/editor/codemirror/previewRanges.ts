import { syntaxTree } from '@codemirror/language';
import type { ChangeDesc, EditorState, Transaction } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';

export type SourceRange = { from: number; to: number };

// Preview regions include both endpoints, including line decorations at `to`.
export function replaceRegion({ from, to }: SourceRange) {
  return {
    filterFrom: from,
    filterTo: to + 1,
    filter: (start: number, end: number) => end < from || start > to,
    sort: true,
  };
}

export function mergeRanges(ranges: readonly SourceRange[]): SourceRange[] {
  const merged: SourceRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  return merged;
}

// A surviving paragraph or fence bounds an ordinary edit. For structural
// changes, keep the enclosing list item if possible, so editing one item
// doesn't invalidate thousands of siblings.
function enclosingBlocks(tree: Tree, from: number, to: number) {
  let leaf: SyntaxNode | null = null;
  let item: SyntaxNode | null = null;
  for (let node: SyntaxNode | null = tree.resolveInner(from, 1); node; node = node.parent) {
    if (node.from > from || node.to < to) continue;
    if (node.name === 'FencedCode' || node.name === 'Paragraph') leaf ??= node;
    if (node.name === 'ListItem') item ??= node;
    if (leaf && item) break;
  }
  return { leaf, item };
}

function changedTopLevelBlock(
  state: EditorState,
  tree: Tree,
  from: number,
  to: number,
): SourceRange {
  const range = { from: state.doc.lineAt(from).from, to: state.doc.lineAt(to).to };
  tree.iterate({
    ...range,
    enter(node) {
      if (node.node.parent?.parent !== null) return undefined;
      range.from = Math.min(range.from, node.from);
      range.to = Math.max(range.to, node.to);
      return false;
    },
  });
  return range;
}

// A fence split can turn the old closing fence into another opener. Walk
// past the changed blocks until both parses agree on the next sibling;
// without a common boundary the rest of the document may have changed.
function structuralEnd(
  oldTree: Tree,
  tree: Tree,
  oldEnd: number,
  newEnd: number,
  changes: ChangeDesc,
): number {
  let before = oldTree.topNode.childAfter(oldEnd);
  let after = tree.topNode.childAfter(newEnd);
  while (before && after) {
    const mapped = changes.mapPos(before.from, 1);
    if (
      mapped === after.from &&
      before.name === after.name &&
      changes.mapPos(before.to, -1) === after.to
    ) {
      return after.from - 1;
    }
    if (mapped <= after.from) before = before.nextSibling;
    if (mapped >= after.from) after = after.nextSibling;
  }
  return changes.newLength;
}

function sameExtent(changes: ChangeDesc, before: SyntaxNode, after: SyntaxNode): boolean {
  return (
    changes.mapPos(before.from, -1) === after.from && changes.mapPos(before.to, 1) === after.to
  );
}

export function changedRanges({ startState, state, changes }: Transaction): {
  ranges: SourceRange[];
  structuralFrom: number | null;
} {
  const oldTree = syntaxTree(startState);
  const tree = syntaxTree(state);
  const ranges: SourceRange[] = [];
  let structuralFrom: number | null = null;
  changes.iterChangedRanges((oldFrom, oldTo, newFrom, newTo) => {
    const { leaf: oldLeaf, item: oldItem } = enclosingBlocks(oldTree, oldFrom, oldTo);
    const { leaf: newLeaf, item: newItem } = enclosingBlocks(tree, newFrom, newTo);
    if (
      oldLeaf &&
      newLeaf &&
      oldLeaf.name === newLeaf.name &&
      sameExtent(changes, oldLeaf, newLeaf)
    ) {
      ranges.push({ from: newLeaf.from, to: newLeaf.to });
      return;
    }
    let from: number;
    let to: number;
    if (
      oldItem?.parent &&
      newItem?.parent &&
      sameExtent(changes, oldItem, newItem) &&
      sameExtent(changes, oldItem.parent, newItem.parent)
    ) {
      from = newItem.from;
      to = newItem.to;
    } else {
      const oldBlock = changedTopLevelBlock(startState, oldTree, oldFrom, oldTo);
      const newBlock = changedTopLevelBlock(state, tree, newFrom, newTo);
      from = Math.min(changes.mapPos(oldBlock.from, -1), newBlock.from);
      to = structuralEnd(oldTree, tree, oldBlock.to, newBlock.to, changes);
    }
    if (structuralFrom === null || from < structuralFrom) structuralFrom = from;
    ranges.push({ from, to });
  });
  return { ranges, structuralFrom };
}
