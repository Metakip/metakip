import { syntaxTree } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, type EditorView, WidgetType } from '@codemirror/view';
import { codeBlockInfo, codeBlockRange, codeBlockText } from './codeBlocks';
import { codeFenceChoices, resolveCodeFenceLanguage } from './codeLanguages';
import type { PreviewNodeRef } from './livePreviewTypes';
import { CopyCodeWidget } from './livePreviewWidgets';
import { previewLayout, toggleCodeWrap } from './previewLayout';

// Resolve at interaction time: neither a cached offset nor a snapshot of the
// entire block is safe to retain across collaborative edits.
function currentBlock(view: EditorView, element: HTMLElement) {
  const position = view.posAtDOM(element);
  let node = syntaxTree(view.state).resolve(position, -1);
  while (node.parent && node.name !== 'FencedCode') node = node.parent;
  if (node.name !== 'FencedCode') throw new Error('Code block no longer available');
  return node;
}

function copySource(view: EditorView, button: HTMLElement): string {
  return codeBlockText(view.state, codeBlockRange(view.state, currentBlock(view, button)));
}

class CodeControls extends WidgetType {
  constructor(
    readonly language: string,
    readonly wrapped: boolean,
    readonly readOnly: boolean,
  ) {
    super();
  }

  eq(other: CodeControls): boolean {
    return (
      this.language === other.language &&
      this.wrapped === other.wrapped &&
      this.readOnly === other.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const controls = document.createElement('span');
    controls.className = 'cm-md-code-controls';
    if (!this.readOnly) controls.append(this.languagePicker(view, controls));
    if (this.language === 'mermaid') return controls;
    const wrap = document.createElement('button');
    wrap.type = 'button';
    wrap.title = 'Wrap Lines';
    wrap.textContent = 'Wrap';
    wrap.setAttribute('aria-label', wrap.title);
    wrap.setAttribute('aria-pressed', String(this.wrapped));
    wrap.addEventListener('mousedown', (event) => event.preventDefault());
    wrap.addEventListener('click', () => {
      view.dispatch({ effects: toggleCodeWrap.of(currentBlock(view, controls).from) });
    });
    controls.append(wrap);
    return controls;
  }

  private languagePicker(view: EditorView, controls: HTMLElement): HTMLElement {
    const picker = document.createElement('span');
    picker.className = 'cm-md-code-picker';
    if (!this.language) picker.textContent = 'Plain Text';
    const select = document.createElement('select');
    select.title = 'Code Language';
    select.setAttribute('aria-label', select.title);
    const current = resolveCodeFenceLanguage(this.language)?.name ?? this.language;
    select.add(new Option(current || 'Plain Text', this.language));
    // Mount the full list only when opened, not for every visible fence.
    const populate = () => {
      if (select.length > 1) return;
      if (this.language) select.add(new Option('Plain Text', ''));
      for (const { name, label } of codeFenceChoices) {
        if (name !== current && label !== this.language) select.add(new Option(name, label));
      }
    };
    select.addEventListener('focus', populate);
    select.addEventListener('pointerdown', populate);
    select.addEventListener('change', () => {
      if (view.state.readOnly) return;
      const node = currentBlock(view, controls);
      const info = codeBlockInfo(view.state, node);
      const from = info?.from ?? node.firstChild?.to;
      if (from === undefined) return;
      const token = info ? view.state.sliceDoc(info.from, info.to).match(/^\S+/)?.[0] : '';
      const to = from + (token?.length ?? 0);
      // Without a language token, trailing metadata would become the language.
      const insert = select.value || (info && to < info.to ? 'text' : '');
      view.dispatch({ changes: { from, to, insert }, userEvent: 'input' });
      view.focus();
    });
    picker.append(select);
    return picker;
  }
}

export function addCodeBlockPreview(
  state: EditorState,
  node: PreviewNodeRef,
  ranges: Range<Decoration>[],
  from: number,
  to: number,
): void {
  const first = state.doc.lineAt(node.from);
  const block = codeBlockRange(state, node.node);
  if (first.from >= from && node.from < syntaxTree(state).length) {
    const info = codeBlockInfo(state, node.node);
    if (info) {
      ranges.push(Decoration.mark({ class: 'cm-md-code-language' }).range(info.from, info.to));
    }
    const wrapped = state.field(previewLayout).wrapped.has(node.from);
    ranges.push(
      Decoration.widget({
        widget: new CodeControls(info?.language ?? '', wrapped, state.readOnly),
        side: 1,
      }).range(first.to),
      Decoration.widget({ widget: new CopyCodeWidget(copySource), side: 2 }).range(first.to),
    );
  }
  const last = state.doc.lineAt(node.to).number - Number(block.closed);
  const end = Math.min(last, state.doc.lineAt(to).number);
  for (let n = Math.max(first.number + 1, state.doc.lineAt(from).number); n <= end; n++) {
    ranges.push(Decoration.line({ class: 'cm-md-code-block' }).range(state.doc.line(n).from));
  }
}
