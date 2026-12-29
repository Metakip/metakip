import { describe, expect, it } from 'vitest';
import { convertDelimitedToMarkdown, isLikelyMarkdown, markdownPasteCaret } from './markdownPaste';

describe('Markdown paste classification', () => {
  it('preserves an existing GFM table as Markdown', () => {
    const markdown = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    expect(isLikelyMarkdown(markdown)).toBe(true);
    expect(convertDelimitedToMarkdown(markdown)).toBeNull();
    expect(convertDelimitedToMarkdown('| A |\n| --- |\n| 1 |')).toBeNull();
  });

  it('recognizes delimited spreadsheet data', () => {
    const table = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    expect(convertDelimitedToMarkdown('A,B\n1,2')).toBe(table);
    expect(convertDelimitedToMarkdown('A\tB\n1\t2')).toBe(table);
    expect(convertDelimitedToMarkdown('\tB\n1\t\n')).toBe('|  | B |\n| --- | --- |\n| 1 |  |');
  });

  it('accepts parenthesized units and quoted commas inside CSV fields', () => {
    expect(convertDelimitedToMarkdown('Product,Price (USD)\nKeyboard,50\nMouse,20')).toBe(
      '| Product | Price (USD) |\n| --- | --- |\n| Keyboard | 50 |\n| Mouse | 20 |',
    );
    expect(convertDelimitedToMarkdown('Name,City\n"Doe, Jane","Austin, TX"')).toBe(
      '| Name | City |\n| --- | --- |\n| Doe, Jane | Austin, TX |',
    );
  });

  it('does not pair currency symbols across CSV rows as inline math', () => {
    expect(convertDelimitedToMarkdown('Product,Price\nPen,$1\nBook,$5')).toBe(
      '| Product | Price |\n| --- | --- |\n| Pen | $1 |\n| Book | $5 |',
    );
    expect(convertDelimitedToMarkdown('Name,Formula\nArea,$x^2$')).toBeNull();
    expect(isLikelyMarkdown('$$\nx + y\n$$')).toBe(true);
  });

  it.each([
    'Hello, world\nGoodbye, world',
    'add(a,b)\nadd(c,d)',
    'Name,City\n"Doe, Jane,Austin',
    'add(a,b);\nadd(c,d);',
    'A,B\n1,2\n3,4\n5,6\n7,8\nNot CSV',
  ])('preserves ambiguous text: %s', (text) => {
    expect(convertDelimitedToMarkdown(text)).toBeNull();
  });

  it('leaves the caret inside the last editable cell, not behind the hidden pipe', () => {
    const table = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    expect(markdownPasteCaret(table)).toBe(table.indexOf('2') + 1);
    expect(markdownPasteCaret(`${table}\n`)).toBe(table.length + 1);
    expect(markdownPasteCaret('literal |')).toBe(9);
  });

  it('escapes Markdown table delimiters in spreadsheet cells', () => {
    expect(convertDelimitedToMarkdown('Name,Expression\nExample,a | b')).toBe(
      '| Name | Expression |\n| --- | --- |\n| Example | a \\| b |',
    );
  });
});
