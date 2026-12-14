import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { query } from '../db/query';
import { requireUuid } from '../utils/uuid';

async function previewMetadata(type: 'page' | 'folder', pathId: string): Promise<Response> {
  const id = requireUuid(pathId, `${type} ID`);
  // Resolve public access and read the title in the same database snapshot.
  const result = await query<{ title: string }>(
    type === 'page'
      ? sql`select title from pages where id = ${id} and get_public_page_permission(id) is not null`
      : sql`select name as title from folders where id = ${id} and get_public_folder_permission(id) is not null`,
  );
  const title = result.rows[0]?.title.trim();
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  // Caddy consumes this field without proxying it to the browser. Base64 preserves
  // Unicode and keeps arbitrary user-authored text out of the HTTP header syntax.
  if (title) headers.set('X-Metakip-Preview-Title', Buffer.from(title).toString('base64'));
  return new Response(null, { status: 204, headers });
}

const route = new Hono();
route.get('/:id', (c) => previewMetadata('page', c.req.param('id')));
route.get('/:kind/:id', (c) =>
  c.req.param('kind').toLowerCase() === 'folder'
    ? previewMetadata('folder', c.req.param('id'))
    : c.notFound(),
);

export default route;
