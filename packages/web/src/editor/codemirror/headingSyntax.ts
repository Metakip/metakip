import type { SyntaxNode } from '@lezer/common';
import { markdownParser } from './markdownSyntax';

export function headingLevel(name: string): number | null {
  return /^(?:ATXHeading[1-6]|SetextHeading[12])$/.test(name) ? Number(name.slice(-1)) : null;
}

export type HeadingSyntaxNode = {
  name: string;
  from: number;
  to: number;
  firstChild: HeadingSyntaxNode | null;
  nextSibling: HeadingSyntaxNode | null;
};

export type HeadingSyntax = {
  level: number;
  from: number;
  node: HeadingSyntaxNode;
};

function copyNode(node: SyntaxNode): HeadingSyntaxNode {
  const copy: HeadingSyntaxNode = {
    name: node.name,
    from: node.from,
    to: node.to,
    firstChild: null,
    nextSibling: null,
  };
  let child = node.firstChild;
  let previous: HeadingSyntaxNode | null = null;
  while (child) {
    const next = copyNode(child);
    if (previous) previous.nextSibling = next;
    else copy.firstChild = next;
    previous = next;
    child = child.nextSibling;
  }
  return copy;
}

/** Serializable heading syntax; the full document can be parsed in a worker. */
export function parseEditorHeadingSyntax(markdown: string): HeadingSyntax[] {
  const headings: HeadingSyntax[] = [];
  markdownParser.parse(markdown).iterate({
    enter(node) {
      const level = headingLevel(node.name);
      if (level === null) return;
      headings.push({ level, from: node.from, node: copyNode(node.node) });
      return false;
    },
  });
  return headings;
}
