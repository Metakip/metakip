import { markdownToYjsState } from '@metakip/shared/markdown-yjs';
import { test } from 'vitest';

test('markdownToYjsState benchmarks', async ({ bench }) => {
  const smallMd = '# Hello\n\nThis is a small markdown document.';

  const mediumMd = Array.from(
    { length: 50 },
    (_, i) =>
      `## Section ${i + 1}\n\nThis is paragraph ${i + 1} with some **bold** and *italic* text.\n\n- Item A\n- Item B\n- Item C\n`,
  ).join('\n');

  const largeMd = Array.from(
    { length: 500 },
    (_, i) =>
      `## Section ${i + 1}\n\nThis is paragraph ${i + 1} with some **bold** and *italic* text and \`inline code\`.\n\n1. First\n2. Second\n3. Third\n\n> A blockquote here\n`,
  ).join('\n');

  for (const [size, markdown] of Object.entries({ smallMd, mediumMd, largeMd })) {
    await bench(size, () => {
      markdownToYjsState(markdown);
    }).run();
  }
});
