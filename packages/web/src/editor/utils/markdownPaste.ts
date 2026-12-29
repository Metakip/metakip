import Papa from 'papaparse';

export function isLikelyMarkdown(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return [
    /^#{1,6}\s/m,
    /^>\s/m,
    /^[-*+]\s/m,
    /^\d+\.\s/m,
    /^-{3,}$/m,
    /^```/m,
    /\*\*[^*]+\*\*/,
    /`[^`]+`/,
    /\[[^\]]+\]\([^)]+\)/,
    /\|.+\|/,
    /~~[^~]+~~/,
    /^- \[( |x)\]\s/m,
    /\$[^$\r\n]+\$/,
    /^\$\$[\s\S]*?\$\$$/m,
  ].some((pattern) => pattern.test(trimmed));
}

function hasTableHeader(header: string | undefined, separator: string | undefined): boolean {
  if (!header || !separator || !header.includes('|')) return false;
  const separatorCells = separator.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return separatorCells.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell));
}

function isAmbiguousCsvCell(cell: string, column: number): boolean {
  // Papa preserves spaces after separators but keeps quoted commas inside a cell.
  if (column > 0 && cell.startsWith(' ')) return true;
  // Allow labels like "Price (USD)", not calls split across cells like add(a,b).
  return /[(){};]/.test(cell.replace(/\([^()]*\)/g, ''));
}

export function convertDelimitedToMarkdown(text: string): string | null {
  // Keep leading/trailing tabs: they represent empty spreadsheet cells.
  const trimmed = text.replace(/[\r\n]+$/, '');
  if (!trimmed.includes('\n') || !/[\t,]/.test(trimmed)) return null;
  const [header, separator] = trimmed.trim().split('\n', 2);
  if (hasTableHeader(header, separator)) return null;
  // Don't let delimiter guessing or a small sample turn mixed prose into CSV.
  const delimiter = trimmed.includes('\t') ? '\t' : ',';
  if (delimiter === ',' && isLikelyMarkdown(trimmed)) return null;
  const result = Papa.parse<string[]>(trimmed, { delimiter });
  const columnCount = result.data[0]?.length ?? 0;
  if (
    result.errors.length ||
    result.data.length < 2 ||
    columnCount < 2 ||
    result.data.some(
      (row) => row.length !== columnCount || (delimiter === ',' && row.some(isAmbiguousCsvCell)),
    )
  )
    return null;
  const rows = result.data.map(
    (row) => `| ${row.map((cell) => escapeTableCell(cell.trim())).join(' | ')} |`,
  );
  rows.splice(1, 0, `| ${Array(columnCount).fill('---').join(' | ')} |`);
  return rows.join('\n');
}

/** The final pipe is a hidden replacement, not an editable cell. Keep the
 * original text intact but put the caret before the last cell's padding. */
export function markdownPasteCaret(text: string): number {
  if (!/\|[ \t]*$/.test(text)) return text.length;
  const lines = text.split('\n');
  let first = lines.length - 1;
  while (first > 0 && lines[first - 1]?.includes('|')) first--;
  if (!hasTableHeader(lines[first], lines[first + 1])) return text.length;
  // In a header-only table the separator row is hidden too.
  const row = lines.length === first + 2 ? text.slice(0, text.lastIndexOf('\n')) : text;
  return row.trimEnd().replace(/\|$/, '').trimEnd().length;
}

function escapeTableCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}
