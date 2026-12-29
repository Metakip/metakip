import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { db } from '../db/connection';
import { templates } from '../db/schema';
import { requireAuth } from '../middleware/auth';

type CreateTemplateBody = {
  title: string;
  contentBlocks: unknown[];
  icon?: string | null;
  description?: string | null;
};

const templatesRoute = new Hono();

templatesRoute.use('*', requireAuth);

templatesRoute.get('/', async (c) => {
  const rows = await db
    .select()
    .from(templates)
    .where(eq(templates.createdBy, c.get('user').id))
    .orderBy(desc(templates.createdAt));
  return c.json(rows);
});

templatesRoute.post('/', async (c) => {
  const {
    title,
    icon = null,
    description = null,
    contentBlocks,
  } = await c.req.json<CreateTemplateBody>();

  if (!title || typeof title !== 'string') {
    throw new HTTPException(400, { message: 'title is required' });
  }

  if (!Array.isArray(contentBlocks)) {
    throw new HTTPException(400, { message: 'contentBlocks must be an array' });
  }

  const [created] = await db
    .insert(templates)
    .values({
      title: title.trim(),
      icon,
      description,
      contentBlocks,
      createdBy: c.get('user').id,
    })
    .returning();
  return c.json(created, 201);
});

templatesRoute.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const [deleted] = await db
    .delete(templates)
    .where(and(eq(templates.id, id), eq(templates.createdBy, c.get('user').id)))
    .returning({ id: templates.id });
  if (deleted) return c.json({ success: true });

  const [existing] = await db
    .select({ id: templates.id })
    .from(templates)
    .where(eq(templates.id, id));
  if (!existing) throw new HTTPException(404, { message: 'Template not found' });
  throw new HTTPException(403, { message: 'You can only delete your own templates' });
});

export default templatesRoute;
