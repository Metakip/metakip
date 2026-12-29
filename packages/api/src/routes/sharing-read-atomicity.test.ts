import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { executeQuery } from '../db/query';
import { waitForBlockedPid, withTestLock } from '../db/testLocks';
import { testQuery as query } from '../db/testQuery';
import { type PageRead, runPageReadBarrier } from '../test-support/pageReadBarrier';
import { createTestApp, createTestPage, createTestSession, createTestUser } from '../test-utils';

async function runRevocationBarrier(request: PageRead, mutationWaitsOn: 'reader' | 'table') {
  const secretUser = await createTestUser({ name: 'Post-revocation secret collaborator' });
  const result = await runPageReadBarrier({
    table: 'shares',
    permission: 'admin',
    mutationWaitsOn,
    request,
    async insertSecret(tx, pageId, ownerId) {
      await executeQuery(
        tx,
        sql`insert into shares (
        entity_type, entity_id, shared_by, recipient_user_id, permission
      ) values ('page', ${pageId}, ${ownerId}, ${secretUser.id}, 'view')`,
      );
    },
  });
  return { ...result, secretUserId: secretUser.id, secretEmail: secretUser.email };
}

describe('sharing management read atomicity', () => {
  it('does not mix a pre-revoke summary authorization with post-revoke grant data', async () => {
    const app = await createTestApp();
    const result = await runRevocationBarrier(
      (pageId, sessionCookie) =>
        app.request(`/api/shares/entity/page/${pageId}`, {
          headers: { Cookie: sessionCookie },
        }),
      'reader',
    );

    expect(result.response.status).toBe(200);
    const summary = (await result.response.json()) as {
      visibility: string;
      grants: Array<{ recipientUserId: string | null }>;
    };
    expect(summary.visibility).toBe('full');
    expect(summary.grants).not.toContainEqual(
      expect.objectContaining({ recipientUserId: result.secretUserId }),
    );
    expect(JSON.stringify(summary)).not.toContain(result.secretEmail);

    const afterRevoke = await app.request(`/api/shares/entity/page/${result.pageId}`, {
      headers: { Cookie: result.sessionCookie },
    });
    expect(afterRevoke.status).toBe(403);
  });

  it('does not mix collaborator authorization with post-revoke identities', async () => {
    const app = await createTestApp();
    const result = await runRevocationBarrier(
      (pageId, sessionCookie) =>
        app.request(`/api/shares/pages/collaborators?ids=${pageId}`, {
          headers: { Cookie: sessionCookie },
        }),
      // Collaborator reads prefilter IDs before locking, then recheck access.
      // The mutation therefore waits on the table barrier, not the reader.
      'table',
    );

    expect(result.response.status).toBe(200);
    const collaborators = (await result.response.json()) as Record<
      string,
      Array<{ userId?: string; email?: string }>
    >;
    expect(collaborators[result.pageId]).not.toContainEqual(
      expect.objectContaining({ userId: result.secretUserId }),
    );
    expect(JSON.stringify(collaborators)).not.toContain(result.secretEmail);

    const afterRevoke = await app.request(`/api/shares/pages/collaborators?ids=${result.pageId}`, {
      headers: { Cookie: result.sessionCookie },
    });
    expect(afterRevoke.status).toBe(200);
    expect(await afterRevoke.json()).toEqual({ [result.pageId]: [] });
  });

  it('omits an entity deleted while collaborator workspace locks are pending', async () => {
    const app = await createTestApp();
    const owner = await createTestUser();
    const viewer = await createTestUser();
    const session = await createTestSession(viewer.id);
    const deletedPage = await createTestPage(owner.id);
    const survivingPage = await createTestPage(owner.id);
    await query(
      `insert into shares (entity_type, entity_id, shared_by, recipient_user_id, permission)
       values
         ('page', $1, $3, $4, 'view'),
         ('page', $2, $3, $4, 'view')`,
      [deletedPage.id, survivingPage.id, owner.id, viewer.id],
    );

    const { responsePromise } = await withTestLock(
      { workspace: owner.id },
      async (blockerPid, track) => {
        const responsePromise = track(
          app.request(`/api/shares/pages/collaborators?ids=${deletedPage.id},${survivingPage.id}`, {
            headers: { Cookie: session.Cookie },
          }),
        );
        await waitForBlockedPid(blockerPid);
        await query('delete from pages where id = $1', [deletedPage.id]);
        return { responsePromise };
      },
    );

    const response = await responsePromise;
    expect(response.status).toBe(200);
    const collaborators = (await response.json()) as Record<string, Array<{ userId: string }>>;
    expect(collaborators[deletedPage.id]).toEqual([]);
    expect(collaborators[survivingPage.id]).toContainEqual(
      expect.objectContaining({ userId: owner.id }),
    );
  });
});
