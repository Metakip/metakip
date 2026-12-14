import { createRequire } from 'node:module';
import type { ShareEntityType } from '@metakip/shared';
import sharp from 'sharp';

const resolve = createRequire(import.meta.url).resolve;
const fontfile = resolve('@metakip/brand/assets/fonts/Inter-SemiBold.ttf');
const mark = resolve('@metakip/brand/assets/logos/metakip.svg');
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function pangoText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function text(value: string, size: number, width?: number) {
  return sharp({
    text: {
      text: pangoText(value),
      font: `Inter Semi-Bold ${size}`,
      fontfile,
      rgba: true,
      ...(width === undefined ? {} : { width, wrap: 'word-char' }),
    },
  });
}

const glyphs = {
  page: '<path d="M24 12h30l18 18v54H24z M54 12v18h18 M34 47h28 M34 59h28"/>',
  folder: '<path d="M12 25h29l9 10h34v43H12z"/>',
};

export async function renderSharePreviewImage(
  type: ShareEntityType,
  title: string,
  icon: string | null,
): Promise<Buffer> {
  const segments = Array.from(
    graphemes.segment(title.replace(/\s+/gu, ' ')),
    ({ segment }) => segment,
  );
  const displayTitle =
    segments.length > 128 ? `${segments.slice(0, 127).join('')}…` : segments.join('');
  const largeTitle = await text(displayTitle, 66, 1024).png().toBuffer({ resolveWithObject: true });
  const titleImage =
    largeTitle.info.height <= 244
      ? largeTitle.data
      : await text(displayTitle, 45, 1024).png().toBuffer();

  const symbol = icon?.trim() ?? '';
  const firstGrapheme = graphemes.segment(symbol).containing(0);
  // Stored icons are text, not markup or remote images.
  const iconImage =
    firstGrapheme && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(symbol)
      ? await text(firstGrapheme.segment, 84)
          .resize(88, 88, { fit: 'inside' })
          .grayscale()
          .png()
          .toBuffer()
      : Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><g fill="none" stroke="#161616" stroke-width="5" stroke-linejoin="round" stroke-linecap="round">${glyphs[type]}</g></svg>`,
        );
  const brandWord = await text('Metakip', 31).png().toBuffer();
  const brandMark = await sharp(mark).resize(43).png().toBuffer();
  const band = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="211"><rect width="1200" height="210" fill="#f0f0f0"/><path d="M0 210h1200" stroke="#dedede"/></svg>',
  );

  return sharp({ create: { width: 1200, height: 630, channels: 3, background: '#ffffff' } })
    .composite([
      { input: band, left: 0, top: 0 },
      { input: brandMark, left: 86, top: 62 },
      { input: brandWord, left: 143, top: 69 },
      { input: iconImage, left: 87, top: 166 },
      { input: titleImage, left: 88, top: 292 },
    ])
    .png()
    .toBuffer();
}
