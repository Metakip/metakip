import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

// CodeMirror starts scrolling at cm-scroller, outside the nested code body.
// Adjust only the inner horizontal axis and leave vertical scrolling to it.
export const codeCaretScroll = EditorView.scrollHandler.of((view, range) => {
  const { node, offset } = view.domAtPos(range.head, range.assoc || -1);
  const element = node instanceof Element ? node : node.parentElement;
  const body = element?.closest<HTMLElement>('.cm-md-code-body:not(.cm-md-code-wrap)');
  if (!body || body.scrollWidth <= body.clientWidth) return false;
  const point = view.dom.ownerDocument.createRange();
  point.setStart(node, offset);
  point.collapse(true);
  const caret = point.getBoundingClientRect();
  if (!caret.height) return false;
  const bounds = body.getBoundingClientRect();
  if (caret.left < bounds.left + 8) body.scrollLeft += caret.left - bounds.left - 8;
  if (caret.right > bounds.right - 8) body.scrollLeft += caret.right - bounds.right + 8;
  return false;
});

type PendingPaste = {
  target: number;
  listeners: AbortController;
  frame: number | undefined;
};

// A paste can outrun the incremental parser. CodeMirror consumes the original
// scroll request before the newly parsed headings, lists, etc. acquire height.
// Recheck that one target after layout, never pin normal editing or scrolling.
export const pasteCaret: Extension = ViewPlugin.fromClass(
  class {
    private pending: PendingPaste | null = null;

    constructor(readonly view: EditorView) {}

    private cancel = () => {
      if (!this.pending) return;
      this.pending.listeners.abort();
      if (this.pending.frame !== undefined) cancelAnimationFrame(this.pending.frame);
      this.pending = null;
    };

    update(update: ViewUpdate): void {
      if (update.docChanged || update.selectionSet || update.focusChanged) this.cancel();
      if (update.transactions.some((tr) => tr.isUserEvent('input.paste'))) {
        const listeners = new AbortController();
        this.pending = { target: update.state.selection.main.head, listeners, frame: undefined };
        for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
          this.view.dom.ownerDocument.addEventListener(event, this.cancel, {
            capture: true,
            passive: true,
            signal: listeners.signal,
          });
        }
      }
      if (!this.pending || this.pending.frame !== undefined) return;
      if (
        update.docChanged ||
        update.heightChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.pending.frame = requestAnimationFrame(this.checkCaret);
      }
    }

    private checkCaret = () => {
      if (!this.pending || !this.view.hasFocus) return this.cancel();
      this.pending.frame = undefined;
      const { target } = this.pending;
      const caret = this.view.coordsAtPos(target);
      if (syntaxTreeAvailable(this.view.state, target)) this.cancel();
      let top = 0;
      let bottom = window.innerHeight;
      for (
        let parent: HTMLElement | null = this.view.scrollDOM;
        parent;
        parent = parent.parentElement
      ) {
        if (!/auto|scroll|overlay/.test(getComputedStyle(parent).overflowY)) continue;
        const bounds = parent.getBoundingClientRect();
        top = Math.max(top, bounds.top);
        bottom = Math.min(bottom, bounds.bottom);
      }
      if (!caret || caret.top < top || caret.bottom > bottom) {
        this.view.dispatch({ effects: EditorView.scrollIntoView(target) });
      }
    };

    destroy(): void {
      this.cancel();
    }
  },
);
