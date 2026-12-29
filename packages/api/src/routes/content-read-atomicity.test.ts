import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { executeQuery } from '../db/query';
import { runPageReadBarrier } from '../test-support/pageReadBarrier';
import { createTestApp } from '../test-utils';

describe('access-controlled content read atomicity', () => {
  it('does not return versions created after the reader is revoked', async () => {
    const app = await createTestApp();
    const result = await runPageReadBarrier({
      table: 'page_versions',
      permission: 'view',
      mutationWaitsOn: 'reader',
      request: (pageId, sessionCookie) =>
        app.request(`/api/pages/${pageId}/versions`, {
          headers: { Cookie: sessionCookie },
        }),
      insertSecret: async (executor, pageId, ownerId) => {
        await executeQuery(
          executor,
          sql`insert into page_versions (page_id, content, title, created_by)
           values (${pageId}, '{}'::jsonb, 'post-revocation version secret', ${ownerId})`,
        );
      },
    });

    expect(result.response.status).toBe(200);
    expect(JSON.stringify(await result.response.json())).not.toContain(
      'post-revocation version secret',
    );
    const afterRevoke = await app.request(`/api/pages/${result.pageId}/versions`, {
      headers: { Cookie: result.sessionCookie },
    });
    expect(afterRevoke.status).toBe(403);
  });

  it('does not return outgoing link metadata created after the reader is revoked', async () => {
    const app = await createTestApp();
    const result = await runPageReadBarrier({
      table: 'connections',
      permission: 'view',
      mutationWaitsOn: 'reader',
      request: (pageId, sessionCookie) =>
        app.request(`/api/backlinks/outgoing?pageId=${pageId}`, {
          headers: { Cookie: sessionCookie },
        }),
      insertSecret: async (executor, pageId) => {
        await executeQuery(
          executor,
          sql`insert into connections (
             source_type, source_id, target_type, target_slug, target_label,
             connection_type, link_text
           ) values (
             'page', ${pageId}, 'page', 'post-revocation-secret',
             'post-revocation connection secret', 'wikilink',
             'post-revocation connection secret'
           )`,
        );
      },
    });

    expect(result.response.status).toBe(200);
    expect(JSON.stringify(await result.response.json())).not.toContain(
      'post-revocation connection secret',
    );
    const afterRevoke = await app.request(`/api/backlinks/outgoing?pageId=${result.pageId}`, {
      headers: { Cookie: result.sessionCookie },
    });
    expect(afterRevoke.status).toBe(403);
  });
});
