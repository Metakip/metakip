import { syntaxTree } from '@codemirror/language';
import { type EditorState, type Range, StateEffect, StateField } from '@codemirror/state';
import { BlockWrapper, Decoration, type DecorationSet, EditorView } from '@codemirror/view';
import type { Tree } from '@lezer/common';
import { codeBlockInfo, codeBlockRange } from './codeBlocks';
import { headingLevel } from './headingSyntax';
import { changedRanges, mergeRanges, replaceRegion } from './previewRanges';
import { viewportSyntax } from './viewportSyntax';

export const toggleCodeWrap = StateEffect.define<number>({
  map: (position, changes) => changes.mapPos(position, 1),
});

type Layout = {
  tree: Tree;
  lines: DecorationSet;
  wrappers: ReturnType<typeof BlockWrapper.set>;
  wrapped: ReadonlySet<number>;
};

function emptyLayout(tree: Tree, wrapped: ReadonlySet<number>): Layout {
  return { tree, wrapped, lines: Decoration.none, wrappers: BlockWrapper.set([]) };
}

// Keep structural styling independent of the viewport and the cursor. One
// wrapper per fence, not a decoration for every line of a large code sample.
function refresh(state: EditorState, layout: Layout, from: number, to: number): Layout {
  const lines: Range<Decoration>[] = [];
  const wrappers: Range<BlockWrapper>[] = [];
  const line = (position: number, className: string, style?: string) => {
    const start = state.doc.lineAt(position).from;
    if (start < from || start > to) return;
    lines.push(
      Decoration.line({
        class: className,
        ...(style ? { attributes: { style } } : {}),
      }).range(start),
    );
  };
  layout.tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name === 'FencedCode') {
        const block = codeBlockRange(state, node.node);
        const first = state.doc.lineAt(node.from);
        line(node.from, 'cm-md-code-block cm-md-code-block-first');
        if (block.closed) line(node.to, 'cm-md-code-block cm-md-code-block-last');
        const end = block.closing ? state.doc.lineAt(block.closing.from).from - 1 : node.to;
        if (
          first.to < end &&
          block.contentFrom <= to &&
          end >= from &&
          codeBlockInfo(state, node.node)?.language !== 'mermaid'
        ) {
          const wrap = layout.wrapped.has(node.from);
          wrappers.push(
            BlockWrapper.create({
              tagName: 'div',
              attributes: { class: wrap ? 'cm-md-code-body cm-md-code-wrap' : 'cm-md-code-body' },
            }).range(block.contentFrom, end),
          );
        }
        return false;
      }
      const level = headingLevel(node.name);
      if (level !== null) {
        line(node.from, `cm-md-heading cm-md-heading-${level}`);
        return false;
      }
      if (node.name === 'BulletList' || node.name === 'OrderedList') {
        line(node.to, 'cm-md-list-last');
      } else if (node.name === 'ListItem') {
        let depth = 1;
        for (let parent = node.node.parent; parent; parent = parent.parent) {
          if (parent.name === 'ListItem') depth++;
        }
        line(node.from, 'cm-md-list-item', `--cm-md-list-indent: ${depth * 1.5}rem`);
      } else if (node.name === 'Paragraph' || node.name === 'Table') {
        return false;
      }
      return undefined;
    },
  });
  const replace = replaceRegion({ from, to });
  return {
    ...layout,
    lines: layout.lines.update({ ...replace, add: lines }),
    wrappers: layout.wrappers.update({ ...replace, add: wrappers }),
  };
}

export function pendingLayout(view: EditorView) {
  const tree = viewportSyntax(view);
  const base = view.state.field(previewLayout);
  if (tree === base.tree) return null;
  return refresh(
    view.state,
    emptyLayout(tree, base.wrapped),
    Math.max(base.tree.length + 1, view.viewport.from),
    view.viewport.to,
  );
}

export const previewLayout = StateField.define<Layout>({
  create(state) {
    const tree = syntaxTree(state);
    return refresh(state, emptyLayout(tree, new Set()), 0, tree.length);
  },
  update(previous, tr) {
    const tree = syntaxTree(tr.state);
    const toggles = tr.effects.filter((effect) => effect.is(toggleCodeWrap));
    if (!tr.docChanged && tree === previous.tree && !toggles.length) return previous;
    const wrapped = new Set<number>();
    for (const position of previous.wrapped) {
      const mapped = tr.changes.mapPos(position, 1);
      if (mapped < tr.state.doc.length && /[`~]/.test(tr.state.sliceDoc(mapped, mapped + 1))) {
        wrapped.add(mapped);
      }
    }
    let layout: Layout = {
      tree,
      wrapped,
      lines: previous.lines.map(tr.changes),
      wrappers: previous.wrappers.map(tr.changes),
    };
    const { ranges, structuralFrom } = changedRanges(tr);
    const frontier = tr.changes.mapPos(previous.tree.length);
    if (tree.length > frontier) ranges.push({ from: frontier, to: tree.length });
    if (tree.length < frontier && (structuralFrom !== null || !tr.docChanged)) {
      ranges.push({ from: structuralFrom ?? 0, to: frontier });
    }
    for (const { value: position } of toggles) {
      if (!wrapped.delete(position)) wrapped.add(position);
      const node = tree.resolve(position, 1);
      const block = node.parent?.name === 'FencedCode' ? node.parent : node;
      ranges.push({ from: block.from, to: block.to });
    }
    for (const range of mergeRanges(ranges)) {
      layout = refresh(
        tr.state,
        layout,
        tr.state.doc.lineAt(range.from).from,
        tr.state.doc.lineAt(range.to).to,
      );
    }
    return layout;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (layout) => layout.lines),
    EditorView.blockWrappers.from(field, (layout) => layout.wrappers),
  ],
});
