import { language, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { type EditorState, type Range, RangeSet, RangeValue, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { codeBlockInfo, codeBlockRange, codeBlockText, codePrefixLength } from './codeBlocks';
import { selectionTouches } from './livePreviewTypes';
import {
  MAX_DIAGRAM_SOURCE_LENGTH,
  mermaidErrorMessage,
  renderMermaidSvg,
} from './mermaidRenderer';
import { changedRanges, mergeRanges, replaceRegion, type SourceRange } from './previewRanges';

type MermaidPreviewState = {
  tree: ReturnType<typeof syntaxTree>;
  // Furthest known parsed prefix. Unchanged blocks beyond the parser's current
  // frontier remain valid after a local edit and need not be scanned again.
  parsedTo: number;
  blocks: RangeSet<MermaidBlock>;
  decorations: ReturnType<typeof Decoration.set>;
  selectionIsIntentional: boolean;
};

// A block keeps its render identity across position changes and source-reveal
// cycles. Bound the cache per editor; a WeakMap keyed by block would still
// retain every SVG in a long document because the block index holds the keys.
const MAX_CACHED_DIAGRAMS = 8;

export const mermaidRenderCachePlugin = ViewPlugin.fromClass(
  class {
    readonly renderedDiagrams = new Map<object, Promise<SVGSVGElement>>();

    render(block: MermaidBlock): Promise<SVGSVGElement> {
      let rendered = this.renderedDiagrams.get(block.renderKey);
      if (rendered) this.renderedDiagrams.delete(block.renderKey);
      else {
        rendered = renderMermaidSvg(block.source);
        const pending = rendered;
        void pending.catch(() => {
          // A failed lazy import or render may be transient. Do not pin its rejection.
          if (this.renderedDiagrams.get(block.renderKey) === pending)
            this.renderedDiagrams.delete(block.renderKey);
        });
      }
      this.renderedDiagrams.set(block.renderKey, rendered);
      if (this.renderedDiagrams.size > MAX_CACHED_DIAGRAMS) {
        const oldest = this.renderedDiagrams.keys().next().value;
        if (oldest) this.renderedDiagrams.delete(oldest);
      }
      return rendered;
    }

    destroy(): void {
      this.renderedDiagrams.clear();
    }
  },
);

class MermaidBlock extends RangeValue {
  constructor(
    readonly source: string,
    readonly bodyOffset: number,
    readonly bodyEndOffset: number,
    readonly contentOffset: number,
    readonly prefix: string,
    readonly renderKey: object,
  ) {
    super();
  }

  eq(other: RangeValue): boolean {
    return (
      other instanceof MermaidBlock &&
      other.source === this.source &&
      other.bodyOffset === this.bodyOffset &&
      other.bodyEndOffset === this.bodyEndOffset &&
      other.contentOffset === this.contentOffset &&
      other.prefix === this.prefix &&
      other.renderKey === this.renderKey
    );
  }
}

function parsedThrough(state: EditorState): number {
  let from = 0;
  let to = state.doc.length;
  while (from < to) {
    const middle = Math.ceil((from + to) / 2);
    if (syntaxTreeAvailable(state, middle)) from = middle;
    else to = middle - 1;
  }
  return from;
}

/** Block replacements must be provided by a state field, not a view plugin.
 * Keep the source and the widget in one range so viewport clipping cannot
 * leave a diagram with half of its Markdown still visible. */
export const mermaidPreviewField = StateField.define<MermaidPreviewState>({
  create(state) {
    const tree = syntaxTree(state);
    const parsedTo = parsedThrough(state);
    const blocks = RangeSet.of(collectMermaidBlocks(state, tree, 0, parsedTo), true);
    // A read-only editor starts with a passive caret at 0, not a source reveal.
    const selectionIsIntentional = !state.readOnly;
    const decorations = Decoration.set(
      decorationsInRange(state, blocks, { from: 0, to: state.doc.length }, selectionIsIntentional),
      true,
    );
    return { tree, parsedTo, blocks, decorations, selectionIsIntentional };
  },
  update(previous, transaction) {
    const { state, changes } = transaction;
    const tree = syntaxTree(state);
    const languageChanged = state.facet(language) !== transaction.startState.facet(language);
    const readOnlyChanged = state.readOnly !== transaction.startState.readOnly;
    const selectionIsIntentional =
      previous.selectionIsIntentional || !!transaction.selection || !state.readOnly;
    if (
      tree === previous.tree &&
      !transaction.docChanged &&
      !transaction.selection &&
      !languageChanged &&
      !readOnlyChanged
    )
      return previous;
    const parsedTo = parsedThrough(state);
    const parserReset =
      languageChanged ||
      (!transaction.docChanged && tree !== previous.tree && parsedTo < previous.parsedTo);
    let blocks = parserReset ? RangeSet.empty : previous.blocks.map(changes);
    let decorations = parserReset ? Decoration.none : previous.decorations.map(changes);
    const mappedParsedTo = changes.mapPos(previous.parsedTo);
    let changed: SourceRange[] = [];
    let validThrough = Math.max(parsedTo, mappedParsedTo);
    if (parserReset) {
      changed.push({ from: 0, to: parsedTo });
      validThrough = parsedTo;
    } else if (transaction.docChanged) {
      const { ranges, structuralFrom } = changedRanges(transaction);
      changed = ranges;
      // A structural edit can change everything after an unfinished parse.
      if (structuralFrom !== null && parsedTo < mappedParsedTo) {
        changed.push({ from: structuralFrom, to: mappedParsedTo });
        validThrough = parsedTo;
      }
    } else if (tree !== previous.tree && parsedTo > previous.parsedTo) {
      changed.push({ from: previous.parsedTo, to: parsedTo });
    }

    for (const region of mergeRanges(changed)) {
      blocks = blocks.update({
        ...replaceRegion(region),
        add: collectMermaidBlocks(state, tree, region.from, region.to, blocks),
      });
    }

    const refresh = [...changed];
    if (transaction.selection || transaction.docChanged) {
      const oldSelection = transaction.startState.selection.map(changes);
      for (const selection of [...oldSelection.ranges, ...state.selection.ranges]) {
        blocks.between(selection.from, Math.min(state.doc.length, selection.to + 1), (from, to) => {
          refresh.push({ from, to });
        });
      }
    }
    if (readOnlyChanged) refresh.push({ from: 0, to: state.doc.length });
    for (const region of mergeRanges(refresh)) {
      decorations = decorations.update({
        ...replaceRegion(region),
        add: decorationsInRange(state, blocks, region, selectionIsIntentional),
      });
    }
    return {
      tree,
      parsedTo: validThrough,
      blocks,
      decorations,
      selectionIsIntentional,
    };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

function collectMermaidBlocks(
  state: EditorState,
  tree: ReturnType<typeof syntaxTree>,
  from: number,
  to: number,
  previous: RangeSet<MermaidBlock> = RangeSet.empty,
): Range<MermaidBlock>[] {
  const blocks: Range<MermaidBlock>[] = [];
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name !== 'FencedCode') return undefined;
      if (
        codeBlockInfo(state, node.node)?.language !== 'mermaid' ||
        node.to - node.from > MAX_DIAGRAM_SOURCE_LENGTH
      )
        return false;
      const block = codeBlockRange(state, node.node);
      if (
        !block.closed ||
        state.doc.lineAt(node.to).number <= state.doc.lineAt(node.from).number + 1
      )
        return false;
      const source = codeBlockText(state, block);
      if (!source.trim()) return false;
      const first = state.doc.lineAt(block.from).number + 1;
      const last = state.doc.lineAt(block.to).number;
      const bodyFrom = state.doc.line(first).from;
      let contentOffset = 0;
      for (let lineNumber = first; lineNumber < last; lineNumber += 1) {
        const line = state.doc.line(lineNumber);
        const prefixLength = codePrefixLength(line.text, block.prefix);
        if (line.text.slice(prefixLength).trim()) {
          contentOffset = line.from + prefixLength - bodyFrom;
          break;
        }
      }
      const blockFrom = state.doc.lineAt(block.from).from;
      const cursor = previous.iter(blockFrom);
      while (cursor.value && cursor.from < blockFrom) cursor.next();
      const prior = cursor.from === blockFrom ? cursor.value : null;
      blocks.push(
        new MermaidBlock(
          source,
          bodyFrom - blockFrom,
          state.doc.line(last).from - blockFrom,
          contentOffset,
          block.prefix,
          prior?.source === source ? prior.renderKey : {},
        ).range(blockFrom, state.doc.line(last).to),
      );
      return false;
    },
  });
  return blocks;
}

function decorationsInRange(
  state: EditorState,
  blocks: RangeSet<MermaidBlock>,
  region: SourceRange,
  selectionIsIntentional: boolean,
): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = [];
  blocks.between(region.from, region.to, (from, to, block) => {
    if (selectionIsIntentional && selectionTouches(state, from, to + 1)) return;
    ranges.push(
      Decoration.replace({
        block: true,
        widget: new MermaidDiagramWidget(block, state.readOnly),
      }).range(from + block.bodyOffset, from + block.bodyEndOffset),
    );
  });
  return ranges;
}

class MermaidDiagramWidget extends WidgetType {
  constructor(
    readonly block: MermaidBlock,
    readonly readOnly: boolean,
  ) {
    super();
  }

  eq(other: MermaidDiagramWidget): boolean {
    return (
      other.block.source === this.block.source &&
      other.block.contentOffset === this.block.contentOffset &&
      other.block.prefix === this.block.prefix &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const element = document.createElement('div');
    element.className = 'cm-md-mermaid-widget';
    if (this.block.prefix.includes('>')) element.classList.add('cm-md-blockquote');
    const trailing = this.block.prefix.slice(this.block.prefix.lastIndexOf('>') + 1);
    const indent = (this.block.prefix.includes('>') ? trailing.replace(/^[ \t]/, '') : trailing)
      .length;
    if (indent) element.style.marginLeft = `${indent}ch`;
    element.setAttribute('role', 'button');
    element.setAttribute('tabindex', '0');
    const action = this.readOnly ? 'reveal' : 'edit';
    element.setAttribute('aria-label', `Mermaid diagram. Activate to ${action} its source.`);
    element.title = `Click to ${action} Mermaid source`;

    const loading = document.createElement('span');
    loading.className = 'cm-md-mermaid-status';
    loading.textContent = 'Rendering diagram…';
    element.append(loading);

    const revealSource = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({
        selection: { anchor: view.posAtDOM(element, 0) + this.block.contentOffset },
        scrollIntoView: true,
      });
      view.focus();
    };
    element.addEventListener('mousedown', (event) => {
      if (event.button === 0) {
        event.preventDefault();
        event.stopPropagation();
      }
    });
    element.addEventListener('click', revealSource);
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') revealSource(event);
    });

    const cache = view.plugin(mermaidRenderCachePlugin);
    if (!cache) throw new Error('Mermaid render cache is not installed');
    void cache
      .render(this.block)
      .then((svg) => {
        if (!element.isConnected) return;
        svg.setAttribute('aria-hidden', 'true');
        element.replaceChildren(svg.cloneNode(true));
        view.requestMeasure();
      })
      .catch((error: unknown) => {
        if (!element.isConnected) return;
        const message = mermaidErrorMessage(error);
        const label = document.createElement('span');
        label.className = 'cm-md-mermaid-error-label';
        label.textContent = 'Unable to render Mermaid diagram';
        const details = document.createElement('span');
        details.className = 'cm-md-mermaid-error-details';
        details.textContent = message;
        element.classList.add('cm-md-mermaid-error');
        element.setAttribute(
          'aria-label',
          `Mermaid rendering error: ${message}. Activate to ${action} its source.`,
        );
        element.replaceChildren(label, details);
        view.requestMeasure();
      });

    return element;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
