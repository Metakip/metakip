import type { Extension } from '@codemirror/state';
import {
  BlockWrapper,
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import type { SyntaxNode, Tree } from '@lezer/common';
import { externalLinkInteractions } from './linkInteractions';
import { trimLivePreviewCache } from './livePreviewCache';
import {
  buildLivePreviewDecorations,
  expandPreviewRangeForLivePreview,
} from './livePreviewDecorations';
import { buildTableWrappers, tableWrapperPlugin } from './livePreviewTables';
import type { LivePreviewOptions } from './livePreviewTypes';
import { mermaidPreviewField, mermaidRenderCachePlugin } from './mermaidPreview';
import { codeCaretScroll, pasteCaret } from './pasteCaret';
import { pendingLayout, previewLayout } from './previewLayout';
import { scrollEdgeContinuity } from './scrollEdgeContinuity';
import { tableCaretScroll } from './tableCaretScroll';
import { tableCellInput } from './tableCellInput';
import { visualEditors } from './visualEditors';

function keepWholePreviewBlock(tree: Tree, position: number): { from: number; to: number } | null {
  let node: SyntaxNode | null = tree.resolveInner(position, 1);
  while (node) {
    if (node.name === 'BlockMath') return { from: node.from, to: node.to };
    node = node.parent;
  }
  return null;
}

export function livePreview(options: LivePreviewOptions = {}): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      pending: ReturnType<typeof pendingLayout>;

      constructor(view: EditorView) {
        this.pending = pendingLayout(view);
        const region = expandPreviewRangeForLivePreview(view, view.viewport);
        this.decorations = buildLivePreviewDecorations(view, options, region);
      }

      update(update: ViewUpdate): void {
        const { state, view } = update;
        const layout = state.field(previewLayout);
        // The layout field also changes when incremental parsing advances.
        if (
          !update.docChanged &&
          !update.selectionSet &&
          !update.viewportChanged &&
          !update.transactions.some((transaction) => transaction.reconfigured) &&
          update.startState.field(previewLayout) === layout
        )
          return;
        // Refresh before hit testing but keep offscreen decorations so
        // previously measured blocks don't collapse and shift the scroll anchor.
        this.pending = pendingLayout(view);
        const region = expandPreviewRangeForLivePreview(view, view.viewport);
        const decorations = buildLivePreviewDecorations(
          view,
          options,
          region,
          this.decorations.map(update.changes),
        );
        this.decorations = trimLivePreviewCache(decorations, state.doc.length, region, (position) =>
          keepWholePreviewBlock(layout.tree, position),
        );
      }
    },
    { decorations: (value) => value.decorations },
  );
  return [
    previewLayout,
    mermaidPreviewField,
    mermaidRenderCachePlugin,
    visualEditors,
    externalLinkInteractions,
    tableCellInput,
    plugin,
    EditorView.decorations.of((view) => view.plugin(plugin)?.pending?.lines ?? Decoration.none),
    EditorView.blockWrappers.of(
      (view) => view.plugin(plugin)?.pending?.wrappers ?? BlockWrapper.set([]),
    ),
    tableWrapperPlugin,
    EditorView.blockWrappers.of(buildTableWrappers),
    tableCaretScroll,
    codeCaretScroll,
    pasteCaret,
    scrollEdgeContinuity,
  ];
}
