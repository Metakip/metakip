import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, type DecorationSet, type EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { getHeadingId } from '../../utils/headingNavigation';
import { addCodeBlockPreview } from './codeBlockPreview';
import { headingLevel } from './headingSyntax';
import { getHeadingText } from './headings';
import { addLinkPreviewDecoration } from './livePreviewLinks';
import { addTablePreviewDecoration } from './livePreviewTables';
import { type LivePreviewOptions, type PreviewNodeRef, selectionTouches } from './livePreviewTypes';
import { DividerWidget, ListMarkerWidget, MathWidget, TaskWidget } from './livePreviewWidgets';
import { replaceRegion } from './previewRanges';
import { viewportSyntax } from './viewportSyntax';

function addBlockMathDecoration(
  view: EditorView,
  node: PreviewNodeRef,
  speculative: boolean,
  decoratedMathBlocks: Set<number>,
  ranges: Range<Decoration>[],
): void {
  const state = view.state;
  let marks = 0;
  let child = node.node.firstChild;
  while (child) {
    if (child.name === 'MathMark') marks += 1;
    child = child.nextSibling;
  }
  if (
    marks < 2 ||
    decoratedMathBlocks.has(node.from) ||
    selectionTouches(state, node.from, node.to)
  ) {
    return;
  }

  decoratedMathBlocks.add(node.from);
  const firstLine = state.doc.lineAt(node.from);
  const lastLine = state.doc.lineAt(node.to);
  const sourceStart = firstLine.to + 1;
  const sourceEnd = Math.max(sourceStart, lastLine.from - 1);
  ranges.push(
    Decoration.replace({
      widget: new MathWidget(
        state.sliceDoc(sourceStart, sourceEnd),
        true,
        speculative ? undefined : { from: node.from, to: node.to },
        state.readOnly,
      ),
    }).range(firstLine.from, firstLine.to),
  );
  for (let lineNumber = firstLine.number; lineNumber <= lastLine.number; lineNumber += 1) {
    const line = state.doc.line(lineNumber);
    ranges.push(Decoration.line({ class: 'cm-md-math-hidden-line' }).range(line.from));
    if (lineNumber !== firstLine.number && line.from < line.to) {
      ranges.push(Decoration.replace({}).range(line.from, line.to));
    }
  }
}

export interface PreviewRange {
  from: number;
  to: number;
}

/** Display-math widgets and their hidden lines must be rebuilt together.
 * Mermaid's block replacement is atomic on its own. */
export function expandPreviewRangeForLivePreview(
  view: EditorView,
  range: PreviewRange,
): PreviewRange {
  const { doc } = view.state;
  let from = doc.lineAt(Math.max(0, Math.min(range.from, doc.length))).from;
  let to = doc.lineAt(Math.max(0, Math.min(range.to, doc.length))).to;
  if (from > to) [from, to] = [to, from];

  viewportSyntax(view).iterate({
    from,
    to,
    enter(node) {
      if (node.name !== 'BlockMath') return undefined;
      from = Math.min(from, doc.lineAt(node.from).from);
      to = Math.max(to, doc.lineAt(node.to).to);
      return false;
    },
  });
  return { from, to };
}

function addTagDecorations(
  view: EditorView,
  ranges: Range<Decoration>[],
  from: number,
  to: number,
): void {
  const state = view.state;
  const tree = syntaxTree(state);
  for (
    let lineNumber = state.doc.lineAt(from).number;
    lineNumber <= state.doc.lineAt(to).number;
    lineNumber += 1
  ) {
    const line = state.doc.line(lineNumber);
    // A fragment without a parsed context cannot distinguish a tag from text
    // inside a code block or heading. Leave it as source until parsing catches up.
    if (!syntaxTreeAvailable(state, line.to)) continue;
    const tagPattern = /(^|[\s(])#([\p{L}\p{N}][\p{L}\p{N}_/-]*)/gu;
    let match = tagPattern.exec(line.text);
    while (match !== null) {
      const leadingLength = match[1]?.length ?? 0;
      const from = line.from + match.index + leadingLength;
      const to = from + 1 + (match[2]?.length ?? 0);
      let cursor: SyntaxNode | null = tree.resolveInner(from, 1);
      let excluded = false;
      while (cursor) {
        if (
          cursor.name === 'FencedCode' ||
          cursor.name === 'InlineCode' ||
          cursor.name === 'URL' ||
          /^ATXHeading/.test(cursor.name)
        ) {
          excluded = true;
          break;
        }
        cursor = cursor.parent;
      }
      if (!excluded) {
        ranges.push(Decoration.mark({ class: 'cm-md-tag' }).range(from, to));
      }
      match = tagPattern.exec(line.text);
    }
  }
}

const hiddenMarks = new Set([
  'EmphasisMark',
  'StrikethroughMark',
  'CodeMark',
  'HeaderMark',
  'QuoteMark',
]);
const styledParents: Readonly<Record<string, string>> = {
  StrongEmphasis: 'cm-md-strong',
  Emphasis: 'cm-md-emphasis',
  Strikethrough: 'cm-md-strike',
  InlineCode: 'cm-md-inline-code',
};

function markerEnd(state: EditorState, position: number, limit: number): number {
  return position + (state.sliceDoc(position, limit).match(/^[ \t]+/)?.[0].length ?? 0);
}

function hideMarker(state: EditorState, name: string, parent: SyntaxNode): boolean {
  if (name === 'CodeMark' && parent.name === 'FencedCode') return true;
  if (selectionTouches(state, parent.from, parent.to)) return false;
  // A caret just after the closing marker is still editing the inline span.
  return !state.selection.ranges.some((range) => range.empty && range.head === parent.to);
}

function addSyntaxDecorations(
  view: EditorView,
  options: LivePreviewOptions,
  ranges: Range<Decoration>[],
  from: number,
  to: number,
): void {
  const state = view.state;
  const decoratedMathBlocks = new Set<number>();

  const parsedThrough = syntaxTree(state).length;
  viewportSyntax(view).iterate({
    from,
    to,
    enter(node) {
      // A fragment may start inside a fence. It can paint previews, but
      // only the document parser can authorize edits or resource requests.
      const speculative = node.from >= parsedThrough;
      if (speculative && (node.name === 'Image' || node.name === 'WikiLink')) return false;
      if (node.name === 'BlockMath') {
        addBlockMathDecoration(view, node, speculative, decoratedMathBlocks, ranges);
        return false;
      }
      if (node.name === 'Escape' && !selectionTouches(state, node.from, node.to)) {
        ranges.push(Decoration.replace({}).range(node.from, node.from + 1));
      }
      const parent = hiddenMarks.has(node.name) ? node.node.parent : null;
      if (parent && hideMarker(state, node.name, parent)) {
        // The space after an opening # marker is syntax too, not heading indentation.
        const to =
          node.name === 'HeaderMark' && node.from === parent.from
            ? markerEnd(state, node.to, parent.to)
            : node.to;
        ranges.push(Decoration.replace({}).range(node.from, to));
        if (
          node.name === 'HeaderMark' &&
          state.doc.lineAt(node.from).number > state.doc.lineAt(parent.from).number
        ) {
          ranges.push(
            Decoration.line({ class: 'cm-md-setext-mark' }).range(state.doc.lineAt(node.from).from),
          );
        }
      }
      const parentClass = styledParents[node.name];
      if (parentClass) {
        ranges.push(Decoration.mark({ class: parentClass }).range(node.from, node.to));
      }

      const level = headingLevel(node.name);
      if (level !== null) {
        const headingText = getHeadingText(state.doc, node.node, options.resolveHeadingWikiLink);
        ranges.push(
          Decoration.line({
            attributes: {
              id: getHeadingId(headingText),
              'data-heading-level': String(level),
              'data-heading-text': headingText,
            },
          }).range(node.from),
        );
      } else if (node.name === 'Blockquote') {
        const firstLine = state.doc.lineAt(node.from).number;
        const lastLine = state.doc.lineAt(node.to).number;
        for (
          let lineNumber = Math.max(firstLine, state.doc.lineAt(from).number);
          lineNumber <= Math.min(lastLine, state.doc.lineAt(to).number);
          lineNumber += 1
        ) {
          const line = state.doc.line(lineNumber);
          ranges.push(Decoration.line({ class: 'cm-md-blockquote' }).range(line.from));
        }
      } else if (node.name === 'FencedCode') {
        addCodeBlockPreview(state, node, ranges, from, to);
      } else if (node.name === 'HorizontalRule' && !selectionTouches(state, node.from, node.to)) {
        ranges.push(Decoration.replace({ widget: new DividerWidget() }).range(node.from, node.to));
      } else if (node.name === 'TaskMarker') {
        const checked = /x/i.test(state.sliceDoc(node.from, node.to));
        if (checked) {
          ranges.push(
            Decoration.line({ class: 'cm-md-task-checked' }).range(
              state.doc.lineAt(node.from).from,
            ),
          );
        }
        const to = markerEnd(state, node.to, state.doc.lineAt(node.to).to);
        ranges.push(
          Decoration.replace({
            widget: new TaskWidget(checked, node.from, node.to, speculative || state.readOnly),
          }).range(node.from, to),
        );
      } else if (node.name === 'ListMark') {
        const line = state.doc.lineAt(node.from);
        const task = /^\s*(?:[-+*]|\d+[.)])\s+\[[ xX]\]/.test(line.text);
        const source = state.sliceDoc(node.from, node.to).trim();
        const from = /^\s*$/.test(state.sliceDoc(line.from, node.from)) ? line.from : node.from;
        const to = markerEnd(state, node.to, line.to);
        ranges.push(
          Decoration.replace(
            task
              ? {}
              : {
                  widget: new ListMarkerWidget(/^\d/.test(source) ? source : '•'),
                },
          ).range(from, to),
        );
      } else if (node.name === 'InlineMath' && !selectionTouches(state, node.from, node.to)) {
        ranges.push(
          Decoration.replace({
            widget: new MathWidget(
              state.sliceDoc(node.from + 1, node.to - 1),
              false,
              speculative ? undefined : { from: node.from, to: node.to },
              state.readOnly,
            ),
          }).range(node.from, node.to),
        );
      } else if (speculative || !addLinkPreviewDecoration(state, node, options, ranges)) {
        addTablePreviewDecoration(state, node, ranges);
      }
      return undefined;
    },
  });
}

/** Replace only decorations intersecting the expanded preview region. */
export function buildLivePreviewDecorations(
  view: EditorView,
  options: LivePreviewOptions,
  region: PreviewRange,
  previous: DecorationSet = Decoration.none,
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const { from: start, to: end } = region;
  addTagDecorations(view, ranges, start, end);
  addSyntaxDecorations(view, options, ranges, start, end);
  return previous.update({
    ...replaceRegion(region),
    // An ancestor node may also emit decorations outside this window.
    add: ranges.filter((range) => range.to >= start && range.from <= end),
  });
}
