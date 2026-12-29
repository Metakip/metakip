import { forceParsing, syntaxTree } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { externalLinkInteractions } from './linkInteractions';
import { buildLivePreviewDecorations } from './livePreviewDecorations';
import { createView } from './livePreviewTestView';
import { MathWidget, TaskWidget } from './livePreviewWidgets';
import { viewportSyntax } from './viewportSyntax';

describe('viewport Markdown fragments', () => {
  let view: EditorView;
  afterEach(() => {
    vi.restoreAllMocks();
    view.destroy();
  });

  it('shares the unparsed part of an overlapping viewport until the parser advances', () => {
    const doc = '# Heading\n\n'.repeat(1500);
    view = createView(doc);
    const base = syntaxTree(view.state);
    expect(base.length).toBeGreaterThan(0);
    expect(base.length + 100).toBeLessThan(doc.length);
    const viewport = vi.spyOn(view, 'viewport', 'get').mockReturnValue({
      from: Math.max(0, base.length - 100),
      to: base.length + 100,
    });
    const fragment = viewportSyntax(view);
    expect(fragment).not.toBe(base);
    expect(fragment.length).toBeGreaterThan(base.length);
    expect(viewportSyntax(view)).toBe(fragment);
    viewport.mockRestore();
    expect(forceParsing(view, doc.length, 3000)).toBe(true);
    expect(viewportSyntax(view)).toBe(syntaxTree(view.state));
  });

  it('keeps task and math lookalikes inert when a distant fence opener is outside the window', () => {
    const prefix = `\`\`\`\n${'literal text\n'.repeat(500)}\n`;
    const doc = `${prefix}- [ ] task\n\n$x$\n\n$$\ny\n$$\n\`\`\``;
    // Hold the authoritative parser at the start and jump past the lookbehind.
    view = new EditorView({ doc });
    const region = { from: prefix.length, to: doc.length };
    vi.spyOn(view, 'viewport', 'get').mockReturnValue(region);
    const decorations = buildLivePreviewDecorations(view, {}, region);
    const tasks: HTMLElement[] = [];
    const equations: HTMLElement[] = [];
    decorations.between(region.from, region.to, (_, __, decoration) => {
      const widget = decoration.spec.widget;
      if (widget instanceof TaskWidget) tasks.push(widget.toDOM(view));
      if (widget instanceof MathWidget) equations.push(widget.toDOM());
    });
    expect(tasks).toHaveLength(1);
    for (const task of tasks) {
      expect(task).toBeDisabled();
      task.click();
      task.dispatchEvent(new Event('change'));
    }
    expect(view.state.doc.toString()).toBe(doc);
    expect(equations).toHaveLength(2);
    for (const equation of equations) {
      expect(equation).not.toHaveAttribute('data-md-math-from');
      expect(equation).not.toHaveAttribute('role', 'button');
    }
  });

  it('keeps links inside a distant fence literal and non-navigable', () => {
    // Exceed the lookbehind while keeping all lines mounted in the test DOM.
    const codeLine = `${'literal text'.repeat(100)}\n`;
    const prefix = `\`\`\`\n${codeLine.repeat(6)}\n`;
    const links = [
      '[example](https://example.com)',
      '<https://example.org>',
      'https://example.net',
    ];
    const doc = `${prefix}${links.join('\n\n')}\n\`\`\``;
    const region = { from: prefix.length, to: doc.length };
    view = new EditorView({ doc, extensions: externalLinkInteractions });
    vi.spyOn(view, 'viewport', 'get').mockReturnValue(region);
    const decorations = buildLivePreviewDecorations(view, {}, region);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(decorations)) });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(view.contentDOM.querySelector('a, [data-md-link-from]')).toBeNull();
    for (const link of links) {
      const line = view.domAtPos(doc.indexOf(link) + 1).node;
      expect(line.parentElement?.closest('.cm-line')?.textContent).toBe(link);
      line.parentElement?.click();
    }
    expect(open).not.toHaveBeenCalled();
  });

  it('still edits a real task after authoritative parsing', () => {
    view = createView('Before\n\n- [ ] task');
    const input = view.dom.querySelector('input');
    expect(input).toBeEnabled();
    input?.click();
    expect(view.state.doc.toString()).toBe('Before\n\n- [x] task');
  });
});
