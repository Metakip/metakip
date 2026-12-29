import { describe, expect, it } from 'vitest';
import { testQuery } from '../db/testQuery';
import {
  createTestApp,
  createTestSession,
  createTestTemplate,
  createTestUser,
} from '../test-utils';

describe('templates API', () => {
  describe('auth guard', () => {
    it('returns 401 without session cookie', async () => {
      const app = await createTestApp();
      const res = await app.request('/api/templates');
      expect(res.status).toBe(401);
    });
  });

  describe('GET /api/templates', () => {
    it('lists templates for the user', async () => {
      const app = await createTestApp();
      const user = await createTestUser();
      const session = await createTestSession(user.id);
      const template = await createTestTemplate(user.id);
      const createdAt = '2026-01-01 12:00:00.123456';
      const updatedAt = '2026-07-01 12:00:00.654321';
      await testQuery('update templates set created_at = $1, updated_at = $2 where id = $3', [
        createdAt,
        updatedAt,
        template.id,
      ]);

      const res = await app.request('/api/templates', {
        headers: { Cookie: session.Cookie },
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body)).toBe(true);
      expect(body).toEqual([expect.objectContaining({ id: template.id, createdAt, updatedAt })]);
    });
  });

  describe('POST /api/templates', () => {
    it('creates a template', async () => {
      const app = await createTestApp();
      const user = await createTestUser();
      const session = await createTestSession(user.id);

      const res = await app.request('/api/templates', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: session.Cookie,
          Origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          title: 'My Template',
          icon: 'note',
          description: null,
          contentBlocks: [{ type: 'doc', content: [] }],
        }),
      });

      expect(res.status).toBe(201);
      const body = await res.json();
      const { rows } = await testQuery(
        'select created_at::text as "createdAt", updated_at::text as "updatedAt" from templates where id = $1',
        [body.id],
      );
      expect(rows).toHaveLength(1);
      expect(body).toMatchObject({
        ...rows[0],
        title: 'My Template',
        icon: 'note',
        description: null,
        createdBy: user.id,
        contentBlocks: [{ type: 'doc', content: [] }],
      });
    });
  });

  describe('DELETE /api/templates/:id', () => {
    it('distinguishes another user’s template from a missing one without deleting it', async () => {
      const app = await createTestApp();
      const owner = await createTestUser();
      const other = await createTestUser();
      const tmpl = await createTestTemplate(owner.id);
      const remove = async (userId: string) => {
        const session = await createTestSession(userId);
        return app.request(`/api/templates/${tmpl.id}`, {
          method: 'DELETE',
          headers: { Cookie: session.Cookie },
        });
      };
      expect((await remove(other.id)).status).toBe(403);
      expect((await remove(owner.id)).status).toBe(200);
      expect((await remove(other.id)).status).toBe(404);
    });

    it('deletes a template', async () => {
      const app = await createTestApp();
      const user = await createTestUser();
      const session = await createTestSession(user.id);
      const tmpl = await createTestTemplate(user.id);

      const res = await app.request(`/api/templates/${tmpl.id}`, {
        method: 'DELETE',
        headers: { Cookie: session.Cookie },
      });

      expect(res.status).toBe(200);
    });
  });
});
