import { expect, type Page, test } from '@playwright/test';
import { createNewPage, focusEditor, pasteClipboardText } from '../fixtures';

async function caretInPane(page: Page) {
  return page.locator('.codemirror-editor .cm-content').evaluate((editor) => {
    const selection = window.getSelection();
    const pane = editor.closest('[data-app-shell-scroll]')?.getBoundingClientRect();
    if (!selection?.rangeCount || !editor.contains(selection.anchorNode) || !pane) return false;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    return (
      rect.height > 0 &&
      rect.top >= pane.top &&
      rect.bottom <= pane.bottom &&
      rect.left >= pane.left &&
      rect.right <= pane.right
    );
  });
}

test('clicking a newly mounted code line keeps the caret visible', async ({ page }) => {
  await createNewPage(page);
  await focusEditor(page);
  await expect(page.locator('[data-app-shell-scroll]')).toHaveCSS('scroll-behavior', 'auto');
  const lines = Array.from({ length: 1500 }, (_, i) => `row${i} ${'abcdefghi '.repeat(11)}`);
  await pasteClipboardText(page, 'text/plain', ['```js', ...lines, '```'].join('\n'));
  await page.keyboard.press('Control+Home');
  const body = page.locator('.cm-md-code-body').first();
  await expect(body).toBeVisible();
  await expect.poll(() => body.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Wrap Lines' }).click();
  await expect(body).toHaveClass(/cm-md-code-wrap/);
  const point = await page.locator('.codemirror-editor .cm-content').evaluate(async (editor) => {
    const pane = editor.closest('[data-app-shell-scroll]');
    if (!pane) throw new Error('Missing editor scroll pane');
    pane.scrollTop = pane.scrollHeight / 2;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = pane.getBoundingClientRect();
    const x = editor.getBoundingClientRect().left + 90;
    const y = rect.bottom - 80;
    const line = document.elementFromPoint(x, y)?.closest('.cm-md-code-wrap > .cm-line');
    if (!line) throw new Error('Unformatted code line after scrolling');
    return { x, y };
  });
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => caretInPane(page)).toBe(true);
});

test('formatted pastes keep the insertion point inside the scroll pane', async ({ page }) => {
  await createNewPage(page);
  await focusEditor(page);
  await pasteClipboardText(
    page,
    'text/plain',
    '# Section\n\nHere is **bold** text.\n\n'.repeat(1200).trimEnd(),
  );
  await expect(page.locator('.cm-md-heading').last()).toBeVisible();
  await expect.poll(() => caretInPane(page)).toBe(true);
  await page.keyboard.press('Control+a');
  await pasteClipboardText(
    page,
    'text/plain',
    Array.from({ length: 200 }, (_, i) => `Field ${i}\tValue ${i}`).join('\n'),
  );
  await expect(page.locator('.cm-md-table-last-row')).toBeInViewport();
  await expect.poll(() => caretInPane(page)).toBe(true);
});
