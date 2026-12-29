import type { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { OutlineRequest, OutlineResponse } from './headingOutline.worker';
import { type HeadingSyntax, parseEditorHeadingSyntax } from './headingSyntax';
import {
  type EditorHeading,
  getActiveHeadingFromInView,
  type HeadingWikiLinkResolver,
  resolveEditorHeadings,
} from './headings';

type Source = { doc: Text; markdown: string };
export type OutlineListener = (
  headings: readonly EditorHeading[],
  activeFrom: number | null,
) => void;

export function createEditorOutline(
  view: EditorView,
  getListener: () => OutlineListener | undefined,
  resolveWikiLink?: HeadingWikiLinkResolver,
) {
  let headings: readonly EditorHeading[] = [];
  let parsed: (Source & { syntax: readonly HeadingSyntax[] }) | undefined;
  let pending: Source | undefined;
  let generation = 0;
  let timer: number | undefined;
  let frame: number | undefined;
  let worker: Worker | undefined;

  function publish() {
    if (parsed?.doc !== view.state.doc) return;
    getListener()?.(headings, getActiveHeadingFromInView(headings, view));
  }

  function refresh() {
    if (!parsed || view.state.doc !== parsed.doc) return;
    headings = resolveEditorHeadings(parsed.markdown, parsed.syntax, resolveWikiLink);
    publish();
  }

  function apply(request: number, syntax: readonly HeadingSyntax[]) {
    if (request !== generation || !view.dom.isConnected || pending?.doc !== view.state.doc) return;
    parsed = { ...pending, syntax };
    refresh();
  }

  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./headingOutline.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = ({ data }: MessageEvent<OutlineResponse>) =>
        apply(data.generation, data.headings);
      worker.onerror = () => {
        worker?.terminate();
        worker = undefined;
        if (pending?.doc === view.state.doc)
          apply(generation, parseEditorHeadingSyntax(pending.markdown));
      };
    } catch {
      // Worker construction can be blocked by the host's content security policy.
      worker = undefined;
    }
  }

  function schedule() {
    if (!getListener()) return;
    if (view.state.doc === parsed?.doc) return refresh();
    const request = ++generation;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (request !== generation || !view.dom.isConnected) return;
      const { doc } = view.state;
      const markdown = doc.toString();
      pending = { doc, markdown };
      if (worker) worker.postMessage({ generation: request, markdown } satisfies OutlineRequest);
      else apply(request, parseEditorHeadingSyntax(markdown));
    }, 150);
  }

  function refreshActiveHeading() {
    if (frame !== undefined) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      if (view.dom.isConnected) publish();
    });
  }

  // Capture non-bubbling scrolls from the app's main pane as well as the window.
  const listeners = new AbortController();
  const { signal } = listeners;
  window.addEventListener('scroll', refreshActiveHeading, { passive: true, capture: true, signal });
  window.addEventListener('resize', refreshActiveHeading, { signal });
  view.scrollDOM.addEventListener('scroll', refreshActiveHeading, { passive: true, signal });

  function dispose() {
    generation++;
    worker?.terminate();
    window.clearTimeout(timer);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    listeners.abort();
  }

  return { schedule, publish, refresh, dispose };
}
