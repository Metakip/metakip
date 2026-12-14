import type { ShareEntityType } from '@metakip/shared';
import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { query } from '../db/query';
import { renderSharePreviewImage } from '../utils/sharePreviewImage';
import { requireUuid } from '../utils/uuid';

async function getPublicPreview(type: ShareEntityType, pathId: string) {
  const id = requireUuid(pathId, `${type} ID`);
  // Resolve public access and read the title in the same database snapshot.
  const result = await query<{ title: string; icon: string | null }>(
    type === 'page'
      ? sql`select title, icon from pages where id = ${id} and get_public_page_permission(id) is not null`
      : sql`select name as title, icon from folders where id = ${id} and get_public_folder_permission(id) is not null`,
  );
  const preview = result.rows[0];
  const title = preview?.title.trim();
  return preview && title ? { title, icon: preview.icon } : null;
}

async function previewMetadata(type: ShareEntityType, id: string): Promise<Response> {
  const preview = await getPublicPreview(type, id);
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  // Caddy consumes this field without proxying it to the browser. Base64 preserves
  // Unicode and keeps arbitrary user-authored text out of the HTTP header syntax.
  if (preview) {
    headers.set('X-Metakip-Preview-Title', Buffer.from(preview.title).toString('base64'));
  }
  return new Response(null, { status: 204, headers });
}

async function previewImage(type: ShareEntityType, id: string): Promise<Response> {
  const preview = await getPublicPreview(type, id);
  if (!preview) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const image = await renderSharePreviewImage(type, preview.title, preview.icon);
  return new Response(new Uint8Array(image), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
}

const route = new Hono();
route.get('/:id/image.png', (c) => previewImage('page', c.req.param('id')));
route.get('/:kind/:id/image.png', (c) =>
  c.req.param('kind').toLowerCase() === 'folder'
    ? previewImage('folder', c.req.param('id'))
    : c.notFound(),
);
route.get('/:id', (c) => previewMetadata('page', c.req.param('id')));
route.get('/:kind/:id', (c) =>
  c.req.param('kind').toLowerCase() === 'folder'
    ? previewMetadata('folder', c.req.param('id'))
    : c.notFound(),
);

export default route;
