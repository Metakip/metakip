import { syntaxTree } from '@codemirror/language';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../components/editor/editor.css';
import '../components/editor/codeBlocks.css';
import { deriveActiveStates } from '../components/editor/useEditorActiveStates';
import type { OutlineRequest, OutlineResponse } from '../editor/codemirror/headingOutline.worker';
import { parseEditorHeadingSyntax } from '../editor/codemirror/headingSyntax';
import { useCodeMirror } from './useCodeMirror';

class TestOutlineWorker {
  static instances: TestOutlineWorker[] = [];
  readonly requests: OutlineRequest[] = [];
  readonly terminate = vi.fn();
  onmessage: ((event: MessageEvent<OutlineResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  constructor() {
    TestOutlineWorker.instances.push(this);
  }

  postMessage(message: OutlineRequest): void {
    this.requests.push(message);
  }

  respond(index: number): void {
    const request = this.requests[index];
    if (!request) throw new Error('Missing outline request');
    this.onmessage?.(
      new MessageEvent<OutlineResponse>('message', {
        data: {
          generation: request.generation,
          headings: parseEditorHeadingSyntax(request.markdown),
        },
      }),
    );
  }
}

afterEach(() => {
  document.documentElement.classList.remove('dark');
  vi.unstubAllGlobals();
  TestOutlineWorker.instances = [];
});

it('uses the latest callbacks without replacing the editor or losing edits', async () => {
  const parent = document.body.appendChild(document.createElement('div'));
  const first = vi.fn();
  const second = vi.fn();
  const hook = renderHook(
    (onChange: (markdown: string) => void) => useCodeMirror({ commentAnchors: [], onChange }),
    { initialProps: first },
  );
  try {
    act(() => hook.result.current.setContainer(parent));
    await waitFor(() => expect(hook.result.current.editor).not.toBeNull());
    const view = hook.result.current.editor;
    if (!view) throw new Error('Editor did not initialize');
    act(() => view.dispatch({ changes: { from: 0, insert: 'A' } }));
    hook.rerender(second);
    expect(hook.result.current.editor).toBe(view);
    act(() => view.dispatch({ changes: { from: 1, insert: 'B' } }));
    expect(first).toHaveBeenCalledExactlyOnceWith('A');
    expect(second).toHaveBeenCalledExactlyOnceWith('AB');
  } finally {
    hook.unmount();
    parent.remove();
  }
});

describe('CodeMirror code-block formatting state', () => {
  it('treats highlighted Markdown inside a code fence as code, not document formatting', async () => {
    const source = '# Real heading\n\n```markdown\n# Example heading\n- Example list\n```';
    const parent = document.body.appendChild(document.createElement('div'));
    const hook = renderHook(() =>
      useCodeMirror({ initialValue: source, commentAnchors: [], readOnly: true }),
    );

    act(() => hook.result.current.setContainer(parent));
    await waitFor(() => {
      const view = hook.result.current.editor;
      expect(view).not.toBeNull();
      if (!view) return;
      expect(syntaxTree(view.state).resolveInner(source.indexOf('Example heading'), 1).name).toBe(
        'ATXHeading1',
      );
    });

    const view = hook.result.current.editor;
    if (!view) throw new Error('Editor did not initialize');
    act(() => view.dispatch({ selection: { anchor: source.indexOf('Real heading') } }));
    expect(deriveActiveStates(view.state).isH1Active).toBe(true);

    act(() => view.dispatch({ selection: { anchor: source.indexOf('Example heading') } }));
    expect(deriveActiveStates(view.state).isCodeActive).toBe(true);
    expect(deriveActiveStates(view.state).isH1Active).toBe(false);

    act(() => view.dispatch({ selection: { anchor: source.indexOf('Example list') } }));
    expect(deriveActiveStates(view.state).isCodeActive).toBe(true);
    expect(deriveActiveStates(view.state).isBulletListActive).toBe(false);

    hook.unmount();
    parent.remove();
  });
});

describe('CodeMirror outline parsing', () => {
  it('does not publish old heading positions on resize while a replacement is pending', async () => {
    vi.stubGlobal('Worker', TestOutlineWorker);
    const parent = document.body.appendChild(document.createElement('div'));
    const onOutlineChange = vi.fn();
    const hook = renderHook(() =>
      useCodeMirror({ initialValue: 'Intro\n# Old', commentAnchors: [], onOutlineChange }),
    );
    try {
      act(() => hook.result.current.setContainer(parent));
      const worker = TestOutlineWorker.instances[0];
      await waitFor(() => expect(worker?.requests).toHaveLength(1));
      act(() => worker?.respond(0));
      expect(onOutlineChange).toHaveBeenLastCalledWith(
        [expect.objectContaining({ text: 'Old', from: 6 })],
        6,
      );
      onOutlineChange.mockClear();
      const view = hook.result.current.editor;
      if (!view) throw new Error('Editor did not initialize');
      act(() =>
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# New' } }),
      );
      window.dispatchEvent(new Event('resize'));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(onOutlineChange).not.toHaveBeenCalled();
      await waitFor(() => expect(worker?.requests).toHaveLength(2));
      act(() => worker?.respond(1));
      expect(onOutlineChange).toHaveBeenLastCalledWith(
        [expect.objectContaining({ text: 'New', from: 0 })],
        0,
      );
    } finally {
      hook.unmount();
      parent.remove();
    }
  });

  it('recovers the pending outline and subsequent edits after a worker failure', async () => {
    vi.stubGlobal('Worker', TestOutlineWorker);
    const parent = document.body.appendChild(document.createElement('div'));
    const onOutlineChange = vi.fn();
    const hook = renderHook(() =>
      useCodeMirror({ initialValue: '# One', commentAnchors: [], onOutlineChange }),
    );
    try {
      act(() => hook.result.current.setContainer(parent));
      const worker = TestOutlineWorker.instances[0];
      await waitFor(() => expect(worker?.requests).toHaveLength(1));
      act(() => worker?.onerror?.(new ErrorEvent('error')));
      expect(worker?.terminate).toHaveBeenCalledOnce();
      expect(onOutlineChange).toHaveBeenLastCalledWith(
        [{ id: 'one', text: 'One', level: 1, from: 0 }],
        0,
      );
      act(() =>
        hook.result.current.editor?.dispatch({ changes: { from: 2, to: 5, insert: 'Two' } }),
      );
      await waitFor(() =>
        expect(onOutlineChange).toHaveBeenLastCalledWith(
          [{ id: 'two', text: 'Two', level: 1, from: 0 }],
          0,
        ),
      );
      expect(worker?.requests).toHaveLength(1);
    } finally {
      hook.unmount();
      parent.remove();
    }
  });

  it('syntax-highlights language-aware fenced code blocks', async () => {
    const parent = document.body.appendChild(document.createElement('div'));
    parent.className = 'codemirror-editor';
    const hook = renderHook(() =>
      useCodeMirror({
        initialValue: '```ts\nconst answer = 42;\n```',
        commentAnchors: [],
        readOnly: true,
      }),
    );

    act(() => hook.result.current.setContainer(parent));
    await waitFor(() => {
      const tokens = Array.from(parent.querySelectorAll<HTMLElement>('.cm-line span'));
      const keyword = tokens.find((token) => token.textContent === 'const');
      const variable = tokens.find((token) => token.textContent === 'answer');

      expect(keyword).toBeDefined();
      expect(variable).toBeDefined();
      if (!keyword || !variable) return;

      expect(keyword.className).not.toBe(variable.className);
      expect(getComputedStyle(keyword).color).toBe('rgb(119, 0, 136)');
      expect(getComputedStyle(variable).color).toBe('rgb(0, 0, 255)');
    });

    expect(getComputedStyle(parent).getPropertyValue('--cm-syntax-keyword').trim()).toBe('#708');
    expect(getComputedStyle(parent).getPropertyValue('--cm-syntax-definition').trim()).toBe('#00f');
    document.documentElement.classList.add('dark');
    expect(getComputedStyle(parent).getPropertyValue('--cm-syntax-keyword').trim()).toBe('#ff7b72');
    expect(getComputedStyle(parent).getPropertyValue('--cm-syntax-definition').trim()).toBe(
      '#d2a8ff',
    );

    hook.unmount();
    parent.remove();
  });

  it('ignores stale worker results and re-resolves wiki titles without reparsing', async () => {
    vi.stubGlobal('Worker', TestOutlineWorker);
    const parent = document.body.appendChild(document.createElement('div'));
    const onOutlineChange = vi.fn();
    const onDocumentChange = vi.fn();
    let title = 'Initial title';
    const resolveHeadingWikiLink = () => title;
    const hook = renderHook(() =>
      useCodeMirror({
        initialValue: '# [[Project]]',
        commentAnchors: [],
        onOutlineChange,
        onDocumentChange,
        resolveHeadingWikiLink,
      }),
    );

    act(() => hook.result.current.setContainer(parent));
    const worker = TestOutlineWorker.instances[0];
    expect(worker).toBeDefined();
    await waitFor(() => expect(worker?.requests).toHaveLength(1));
    act(() => hook.result.current.editor?.dispatch({ changes: { from: 0, insert: 'Before\n' } }));
    expect(onDocumentChange).toHaveBeenCalledWith(hook.result.current.editor);
    await waitFor(() => expect(worker?.requests).toHaveLength(2));

    act(() => worker?.respond(0));
    expect(onOutlineChange).not.toHaveBeenCalledWith(
      [{ id: 'initial-title', text: 'Initial title', level: 1, from: 0 }],
      expect.any(Number),
    );
    act(() => worker?.respond(1));
    expect(onOutlineChange).toHaveBeenLastCalledWith(
      [{ id: 'initial-title', text: 'Initial title', level: 1, from: 7 }],
      7,
    );

    title = 'Renamed';
    act(() => hook.result.current.refreshHeadingResolver());
    expect(onOutlineChange).toHaveBeenLastCalledWith(
      [{ id: 'renamed', text: 'Renamed', level: 1, from: 7 }],
      7,
    );
    expect(worker?.requests).toHaveLength(2);

    hook.unmount();
    expect(worker?.terminate).toHaveBeenCalledOnce();
    parent.remove();
  });
});
