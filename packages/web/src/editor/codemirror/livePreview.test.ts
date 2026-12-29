import { forceParsing, syntaxTreeAvailable } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';
import {
  buildLivePreviewDecorations,
  expandPreviewRangeForLivePreview,
} from './livePreviewDecorations';
import { buildTableWrappers } from './livePreviewTables';
import { createView } from './livePreviewTestView';
import { previewLayout } from './previewLayout';

describe('CodeMirror Live Preview', () => {
  it('keeps fence markers hidden and layout stable while editing', () => {
    const source = 'Before\n```\ncode\n```\nAfter';
    const view = createView(source);
    const layout = view.state.field(previewLayout);
    for (const anchor of [
      source.indexOf('code') + 2,
      source.indexOf('```') + 3,
      source.lastIndexOf('```') + 3,
      source.indexOf('After'),
    ]) {
      view.dispatch({ selection: { anchor } });
      expect(view.state.field(previewLayout)).toBe(layout);
      expect(view.dom.textContent).not.toContain('```');
    }
    expect(view.state.doc.toString()).toBe(source);
    view.destroy();
  });

  it('keeps language metadata visible and never compacts an unclosed block’s last code line', () => {
    const view = createView('Before\n```js\ncode');
    expect(view.dom.querySelector('.cm-md-code-block-first')?.textContent).toContain('js');
    expect(view.dom.querySelector('.cm-md-code-body')?.textContent).toBe('code');
    view.destroy();
  });

  it('maps per-block wrapping through edits and updates only language metadata', () => {
    const source = '```js title\nfirst\n```\n\n```\nsecond\n```';
    const view = createView(source);
    view.dom.querySelector<HTMLButtonElement>('[aria-label="Wrap Lines"]')?.click();
    expect(view.dom.querySelectorAll('.cm-md-code-wrap')).toHaveLength(1);
    expect(view.state.doc.toString()).toBe(source);
    view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } });
    expect(view.dom.querySelector('.cm-md-code-wrap')?.textContent).toBe('first');
    const select = view.dom.querySelector('select');
    if (!select) throw new Error('Missing code language selector');
    select.focus();
    select.value = 'python';
    select.dispatchEvent(new Event('change'));
    expect(view.state.doc.toString()).toBe(`Before\n\n${source.replace('js', 'python')}`);
    view.destroy();
  });

  it('hides heading marker whitespace without changing the source', () => {
    const source = 'Before\n\n##   Aligned heading\n\nAfter';
    const view = createView(source);
    expect(view.dom.querySelector('.cm-md-heading')?.textContent).toBe('Aligned heading');
    expect(view.state.doc.toString()).toBe(source);

    view.dispatch({ selection: { anchor: source.indexOf('Aligned') } });
    expect(view.dom.querySelector('.cm-md-heading')?.textContent).toBe('##   Aligned heading');
    view.destroy();
  });

  it('uses consistent list indents and hides structural whitespace', () => {
    const source = 'Before\n\n- Parent\n  - Nested\n- [x] Done\n\n1. Ordered';
    const view = createView(source);
    const items = view.dom.querySelectorAll<HTMLElement>('.cm-md-list-item');
    expect([...items].map((item) => item.style.getPropertyValue('--cm-md-list-indent'))).toEqual([
      '1.5rem',
      '3rem',
      '1.5rem',
      '1.5rem',
    ]);
    expect([...items].map((item) => item.textContent)).toEqual([
      '•Parent',
      '•Nested',
      'Done',
      '1.Ordered',
    ]);
    expect(view.dom.querySelector('.cm-md-task-checked')?.textContent).toBe('Done');
    expect(view.state.doc.toString()).toBe(source);
    view.destroy();
  });

  it('hides inactive strong markers and reveals the active construct', () => {
    const view = createView('Before **bold** after');
    expect(view.dom.textContent).toContain('Before bold after');
    expect(view.dom.textContent).not.toContain('**');

    view.dispatch({ selection: { anchor: 10 } });

    expect(view.dom.textContent).toContain('**bold**');
    view.destroy();
  });

  it('does not accumulate duplicate decorations when selections and text change', () => {
    const view = createView('Before **bold** after #topic');
    for (let index = 0; index < 5; index += 1) {
      view.dispatch({ selection: { anchor: 10 } });
      expect(view.dom.textContent).toContain('**bold**');
      view.dispatch({ selection: { anchor: 0 } });
      expect(view.dom.textContent).not.toContain('**');
      expect(view.dom.querySelectorAll('.cm-md-tag')).toHaveLength(1);
    }
    view.dispatch({ changes: { from: 0, insert: 'New ' } });
    expect(view.dom.querySelectorAll('.cm-md-tag')).toHaveLength(1);
    expect(view.state.doc.toString()).toBe('New Before **bold** after #topic');
    view.destroy();
  });

  it('builds a preview for the requested region instead of decorating the entire document', () => {
    const source = Array.from({ length: 250 }, (_, index) => `**line ${index}** #tag`).join('\n');
    const view = createView(source);
    const first = view.state.doc.line(1);
    const fullDocumentCopy = vi.spyOn(view.state.doc, 'toString');
    const decorations = buildLivePreviewDecorations(view, {}, { from: first.from, to: first.to });
    let count = 0;
    decorations.between(0, source.length, () => {
      count += 1;
    });
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(10);
    expect(fullDocumentCopy).not.toHaveBeenCalled();
    view.destroy();
  });

  it('renders a distant heading after incremental parsing reaches it', () => {
    const source = `${'An ordinary line.\n'.repeat(1000)}## Far **heading** #topic`;
    const view = createView(source);
    expect(forceParsing(view, source.length, 1000)).toBe(true);
    expect(syntaxTreeAvailable(view.state, source.length)).toBe(true);
    const lastLine = view.state.doc.lineAt(source.length);
    const decorations = buildLivePreviewDecorations(
      view,
      {},
      {
        from: lastLine.from,
        to: lastLine.to,
      },
    );
    const classes: string[] = [];
    decorations.between(lastLine.from, lastLine.to, (_from, _to, value) => {
      if (typeof value.spec.class === 'string') classes.push(value.spec.class);
    });
    expect(view.state.field(previewLayout).lines.iter(lastLine.from).value?.spec.class).toBe(
      'cm-md-heading cm-md-heading-2',
    );
    expect(classes).toContain('cm-md-strong');
    view.destroy();
  });

  it('renders inline math with KaTeX until it is selected', () => {
    const view = createView('Value: $x^2$');
    expect(view.dom.querySelector('.katex')).not.toBeNull();

    view.dispatch({ selection: { anchor: 9 } });

    expect(view.dom.textContent).toContain('$x^2$');
    view.destroy();
  });

  it('renders Mermaid fences as SVG and reveals the unchanged source when activated', async () => {
    const source = 'Diagram\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Finish]\n```\n\nAfter';
    const view = createView(source);
    await vi.waitFor(() => {
      expect(view.dom.querySelector('.cm-md-mermaid-widget > svg')).not.toBeNull();
    });
    const widget = view.dom.querySelector<HTMLElement>('.cm-md-mermaid-widget');
    const svg = view.dom.querySelector<SVGSVGElement>('.cm-md-mermaid-widget > svg');
    widget?.style.setProperty('--pele-fg', 'rgb(1, 2, 3)');
    expect(svg ? getComputedStyle(svg).getPropertyValue('--pele-fg').trim() : '').toBe(
      'rgb(1, 2, 3)',
    );
    expect(view.dom.querySelector('.cm-md-mermaid-error')).toBeNull();
    expect(view.dom.querySelector('.cm-md-mermaid-widget')?.textContent).not.toContain('A[Start]');
    const closingFence = view.dom.querySelector<HTMLElement>('.cm-md-mermaid-widget + .cm-line');
    expect(closingFence).not.toBeNull();
    expect(closingFence ? getComputedStyle(closingFence).paddingBottom : '').toBe('0px');
    expect(view.state.doc.toString()).toBe(source);

    view.dom.querySelector<HTMLElement>('.cm-md-mermaid-widget')?.click();

    expect(view.dom.querySelector('.cm-md-mermaid-widget')).toBeNull();
    expect(view.dom.textContent).toContain('A[Start] --> B[Finish]');
    expect(view.state.doc.toString()).toBe(source);
    view.destroy();
  });

  it('renders block math without interpreting math fences inside code blocks', () => {
    const view = createView('$$\nx^2\n$$\n\n```\n$$\nnot math\n$$\n```');
    view.dispatch({ selection: { anchor: 11 } });

    expect(view.dom.querySelectorAll('.cm-md-math-block')).toHaveLength(1);
    expect(view.dom.querySelector('.cm-md-code-block')).not.toBeNull();
    view.destroy();
  });

  it('refreshes display-math decorations atomically when the requested region starts inside a block', () => {
    const source = 'Before\n\n$$\nx^2\n+y\n$$\n\nAfter';
    const view = createView(source);
    const body = source.indexOf('x^2');
    const closingFence = source.lastIndexOf('$$');
    const region = expandPreviewRangeForLivePreview(view, { from: body, to: body + 1 });
    expect(region).toEqual({
      from: source.indexOf('$$'),
      to: closingFence + 2,
    });

    const decorations = buildLivePreviewDecorations(view, {}, region);
    const hiddenLines: number[] = [];
    decorations.between(region.from, region.to, (from, _to, value) => {
      if (value.spec.class === 'cm-md-math-hidden-line') hiddenLines.push(from);
    });
    expect(hiddenLines).toEqual([
      source.indexOf('$$'),
      source.indexOf('x^2'),
      source.indexOf('+y'),
      closingFence,
    ]);
    view.destroy();
  });

  it('keeps nested formatting while hiding inactive link destinations', () => {
    const view = createView('Before [**formatted**](https://example.com)');
    expect(view.dom.textContent).toContain('Before formatted');
    expect(view.dom.textContent).not.toContain('https://example.com');
    expect(view.dom.querySelector('.cm-md-strong')).not.toBeNull();
    expect(view.dom.querySelector('a[href="https://example.com"]')).not.toBeNull();
    view.destroy();
  });

  it('keeps unresolved bracketed citation markers as plain text', () => {
    const view = createView('Citation [1] and [2]');
    expect(view.dom.textContent).toContain('Citation [1] and [2]');
    expect(view.dom.querySelector('.cm-md-unsafe-link')).toBeNull();
    expect(view.dom.querySelector('a')).toBeNull();
    expect(view.dom.querySelectorAll('.cm-md-plain-link-mark')).toHaveLength(4);
    const line = view.dom.querySelector<HTMLElement>('.cm-line');
    expect(line).not.toBeNull();
    for (const bracket of view.dom.querySelectorAll<HTMLElement>('.cm-md-plain-link-mark')) {
      expect(getComputedStyle(bracket).color).toBe(getComputedStyle(line as HTMLElement).color);
    }
    const citationText = [...view.dom.querySelectorAll<HTMLElement>('.cm-line span')].find(
      (element) => element.textContent === '1',
    );
    expect(citationText).toBeDefined();
    expect(citationText ? getComputedStyle(citationText).textDecorationLine : '').not.toContain(
      'underline',
    );
    view.destroy();
  });

  it('never places executable collaborative links in the DOM', () => {
    const view = createView('Before [unsafe](javascript:alert(1))');
    expect(view.dom.querySelector('a')).toBeNull();
    expect(view.dom.querySelector('.cm-md-unsafe-link')).not.toBeNull();
    view.destroy();
  });

  it('uses a native block wrapper for editable GFM tables', () => {
    const view = createView('| A | B |\n| --- | :---: |\n| 1 | 2 |');
    expect(view.dom.querySelector('.cm-md-table')).not.toBeNull();
    expect(view.dom.querySelectorAll('.cm-md-table-cell')).toHaveLength(4);
    expect(view.dom.querySelectorAll('.cm-md-align-center')).toHaveLength(2);
    expect(view.dom.querySelectorAll('.cm-md-table-last-row')).toHaveLength(1);
    expect(buildTableWrappers(view)).toBe(buildTableWrappers(view));
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\nAfter' } });
    expect(view.dom.querySelector('.cm-md-table')).not.toBeNull();
    expect(view.dom.querySelector('.cm-md-table')?.textContent).not.toContain('After');
    view.destroy();
  });

  it.each([
    ['| A | B | C |', '| --- | --- | --- |', 3],
    ['A | B | C', '--- | --- | ---', 3],
    ['| A | | C |', '| --- | --- | --- |', 3],
    ['| A | B |', '| --- | --- |', 2],
  ])('keeps table column tracks tied to the header: %s', (header, separator, columns) => {
    const view = createView(`${header}\n${separator}\n| one | two |`);
    const table = view.dom.querySelector<HTMLElement>('.cm-md-table');
    expect(table?.style.getPropertyValue('--cm-table-columns').trim()).toBe(String(columns));
    expect(table?.querySelectorAll('.cm-md-table-row .cm-md-table-cell')).toHaveLength(2);
    view.destroy();
  });

  it('updates the column schema when the table header and separator change', () => {
    const source = '| A | B |\n| --- | --- |\n| one | two |';
    const view = createView(source);
    view.dispatch({
      changes: {
        from: 0,
        to: source.length,
        insert: '| A | B | C |\n| --- | --- | --- |\n| one | two | three |',
      },
    });
    expect(
      view.dom
        .querySelector<HTMLElement>('.cm-md-table')
        ?.style.getPropertyValue('--cm-table-columns')
        .trim(),
    ).toBe('3');
    view.destroy();
  });

  it('keeps separate table wrappers correct when one table changes', () => {
    const firstTable = '| A | B |\n| --- | --- |\n| one | two |';
    const secondTable = '| C | D |\n| --- | --- |\n| three | four |';
    const source = `${firstTable}\n\nBetween tables.\n\n${secondTable}`;
    const view = createView(source);
    expect(view.dom.querySelectorAll('.cm-md-table')).toHaveLength(2);

    const replacement = '| A | B | C |\n| --- | --- | --- |\n| one | two | three |';
    view.dispatch({
      changes: {
        from: 0,
        to: firstTable.length,
        insert: replacement,
      },
    });

    const columns = [...view.dom.querySelectorAll<HTMLElement>('.cm-md-table')].map((table) =>
      table.style.getPropertyValue('--cm-table-columns').trim(),
    );
    expect(columns).toEqual(['3', '2']);
    expect(buildTableWrappers(view)).toBe(buildTableWrappers(view));
    view.destroy();
  });

  it('places surplus cells on a full-width continuation row', () => {
    const view = createView('| A | B |\n| --- | --- |\n| one | two | extra |');
    const cells = view.dom.querySelectorAll('.cm-md-table-row .cm-md-table-cell');
    expect(cells).toHaveLength(3);
    expect(cells[2]).toHaveClass('cm-md-table-overflow-cell');
    view.destroy();
  });

  it('keeps empty cell whitespace and populated cell padding in editable marks', () => {
    const view = createView('| A | B |\n| --- | --- |\n|  | Right |');
    const cells = view.dom.querySelectorAll('.cm-md-table-row .cm-md-table-cell');
    expect(cells).toHaveLength(2);
    expect(cells[0]?.textContent).toBe('  ');
    expect(cells[1]?.textContent).toBe(' Right ');
    for (const cell of cells) expect(cell).not.toHaveAttribute('contenteditable', 'false');
    view.destroy();
  });

  it.each([
    '| A | B | C |\n| --- | :---: | ---: |\n| Left | | Right |',
    '|A|B|C|\n|---|:---:|---:|\n|Left||Right|',
  ])('keeps empty table columns and removes whitespace outside cells: %s', (source) => {
    const view = createView(source);
    const row = view.dom.querySelector('.cm-md-table-row');
    const cells = row?.querySelectorAll('.cm-md-table-cell');
    expect(cells).toHaveLength(3);
    expect(cells?.[1]).toHaveClass('cm-md-table-empty-cell', 'cm-md-align-center');
    expect(cells?.[2]).toHaveClass('cm-md-align-right');
    expect(row?.textContent?.replace(/\s/g, '')).toBe('LeftRight');
    expect(cells?.[1]?.textContent?.trim()).toBe('');
    expect(view.dom.querySelector('.cm-md-table-header')?.textContent?.replace(/\s/g, '')).toBe(
      'ABC',
    );
    expect(view.state.doc.toString()).toBe(source);
    view.destroy();
  });

  it('recognizes wiki links without interpreting fenced code', () => {
    const view = createView('Before [[Page]]\n\n```\n[[Not a link]]\n```');
    expect(view.dom.querySelectorAll('.cm-md-wiki-link')).toHaveLength(1);
    view.destroy();
  });

  it('does not render an empty wiki-link target', () => {
    const view = createView('Before [[   ]] after');
    expect(view.dom.querySelector('.cm-md-wiki-link')).toBeNull();
    expect(view.dom.textContent).toContain('[[   ]]');
    view.destroy();
  });

  it('treats embed syntax and escaped brackets as plain Markdown', () => {
    const view = createView('![[Embedded]] and \\[[Escaped]]');
    expect(view.dom.querySelector('.cm-md-wiki-link')).toBeNull();
    expect(view.dom.textContent).toContain('![[Embedded]]');
    expect(view.dom.textContent).toContain('[[Escaped]]');
    view.destroy();
  });
});

describe('Y.Text CodeMirror binding', () => {
  it('synchronizes local and remote granular edits', () => {
    const document = new Y.Doc();
    const text = document.getText('content');
    text.insert(0, 'One');
    const view = new EditorView({
      state: EditorState.create({ doc: text.toString(), extensions: yCollab(text, null) }),
    });

    view.dispatch({ changes: { from: 3, insert: ' two' } });
    expect(text.toString()).toBe('One two');

    text.insert(0, 'Remote: ');
    expect(view.state.doc.toString()).toBe('Remote: One two');
    view.destroy();
    document.destroy();
  });
});
