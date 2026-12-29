import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { db } from '../db/connection';
import { pages, pageVersions, users } from '../db/schema';
import { requireAuth } from '../middleware/auth';
import { notifyPageRename, updatePageMetadata } from '../utils/pageMutation';
import { normalizePageTitle } from '../utils/pageTitle';
import { ensurePageAccess, lockEntityAccess } from '../utils/share-access';

const versionFields = {
  id: pageVersions.id,
  pageId: pageVersions.pageId,
  title: pageVersions.title,
  createdAt: pageVersions.createdAt,
};

const versionsRoute = new Hono();

versionsRoute.use('*', requireAuth);

async function requireEditablePage(pageId: string, userId: string) {
  const [page] = await db.select({ id: pages.id }).from(pages).where(eq(pages.id, pageId));
  if (!page) throw new HTTPException(404, { message: 'Page not found' });
  await ensurePageAccess(pageId, userId, 'edit');
}

versionsRoute.get(':pageId/versions', async (c) => {
  const pageId = c.req.param('pageId');
  const user = c.get('user');
  return db.transaction(async (tx) => {
    await lockEntityAccess(tx, 'page', pageId);
    await ensurePageAccess(pageId, user.id, 'view', tx);

    const versions = await tx
      .select({ ...versionFields, createdByName: users.name })
      .from(pageVersions)
      .leftJoin(users, eq(users.id, pageVersions.createdBy))
      .where(eq(pageVersions.pageId, pageId))
      .orderBy(desc(pageVersions.createdAt));

    return c.json(versions);
  });
});

versionsRoute.post(':pageId/versions', async (c) => {
  const pageId = c.req.param('pageId');
  const user = c.get('user');
  await requireEditablePage(pageId, user.id);

  const body = await c.req.json<{ title?: unknown }>();
  const title = body?.title;

  if (!title || typeof title !== 'string') {
    throw new HTTPException(400, { message: 'title is required' });
  }
  const normalizedTitle = normalizePageTitle(title);

  const [version] = await db.transaction(async (tx) => {
    await lockEntityAccess(tx, 'page', pageId);
    await ensurePageAccess(pageId, user.id, 'edit', tx);
    return tx
      .insert(pageVersions)
      .values({ pageId, content: {}, title: normalizedTitle, createdBy: user.id })
      .returning(versionFields);
  });

  return c.json(version);
});

versionsRoute.post(':pageId/versions/:versionId/restore', async (c) => {
  const pageId = c.req.param('pageId');
  const versionId = c.req.param('versionId');
  const user = c.get('user');
  await requireEditablePage(pageId, user.id);
  const [version] = await db
    .select({ title: pageVersions.title })
    .from(pageVersions)
    .where(and(eq(pageVersions.id, versionId), eq(pageVersions.pageId, pageId)));
  if (!version) throw new HTTPException(404, { message: 'Version not found' });
  const versionTitle = normalizePageTitle(version.title ?? '');

  const page = await db.transaction(async (tx) => {
    await lockEntityAccess(tx, 'page', pageId);
    await ensurePageAccess(pageId, user.id, 'edit', tx);
    const updated = await updatePageMetadata(tx, { pageId, title: versionTitle });
    if (!updated) throw new HTTPException(404, { message: 'Page not found' });
    await notifyPageRename(tx, pageId);
    return { id: updated.id, title: updated.title };
  });

  return c.json(page);
});

export default versionsRoute;
