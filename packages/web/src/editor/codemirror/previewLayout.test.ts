import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { markdownExtensions } from './markdownSyntax';
import { previewLayout } from './previewLayout';
import { changedRanges } from './previewRanges';

function create(doc: string) {
  return EditorState.create({
    doc,
    extensions: [markdown({ extensions: markdownExtensions }), previewLayout],
  });
}

function snapshot(state: EditorState) {
  const { lines, wrappers } = state.field(previewLayout);
  const result: unknown[] = [];
  lines.between(0, state.doc.length, (from, to, line) => {
    result.push([from, to, line.spec.class, line.spec.attributes]);
  });
  wrappers.between(0, state.doc.length, (from, to, wrapper) => {
    result.push([from, to, wrapper]);
  });
  return result;
}

describe('incremental preview layout', () => {
  it.each([
    ['split a fence', '```\na\nb\n```\n# heading', 6, 6, '```\n'],
    ['merge fences', '```\na\n```\nb\n```\n# heading', 6, 10, ''],
    ['remove closing delimiter', '```\na\n```\n# heading\n\n- item', 6, 9, ''],
    ['split a nested list', '- parent\n  - child\n  - other\n- end\n# next', 11, 13, ''],
    ['change list marker', '- a\n- b\n# next', 4, 5, '+'],
    [
      'split nested code',
      '- parent\n  - ```\n    a\n    b\n    ```\n    # heading\n- end',
      23,
      23,
      '    ```\n',
    ],
  ] as const)('%s matches a fresh parse', (_, doc, from, to, insert) => {
    const next = create(doc).update({ changes: { from, to, insert } }).state;
    const fresh = create(next.doc.toString());
    expect(syntaxTree(next).toString()).toBe(syntaxTree(fresh).toString());
    expect(snapshot(next)).toEqual(snapshot(fresh));
  });

  it('keeps stable edits local', () => {
    const before = create('```\na\nb\n```\n# heading\n\n- next');
    const edit = before.update({ changes: { from: 5, insert: '!' } });
    expect(changedRanges(edit)).toEqual({
      ranges: [{ from: 0, to: 12 }],
      structuralFrom: null,
    });
  });

  it('invalidates the suffix only when there is no shared boundary', () => {
    const before = create('```\na\nb\n```\n# heading\n\n# untouched');
    const split = before.update({ changes: { from: 6, insert: '```\n' } });
    // The new opener also swallows the second heading: no shared boundary.
    expect(changedRanges(split).ranges).toEqual([{ from: 0, to: split.state.doc.length }]);
    const edit = before.update({ changes: { from: 6, insert: '```\n```js\n' } });
    const boundary = edit.state.doc.toString().indexOf('# heading');
    expect(changedRanges(edit).ranges).toEqual([{ from: 0, to: boundary - 1 }]);
    expect(snapshot(edit.state)).toEqual(snapshot(create(edit.state.doc.toString())));
  });
});
