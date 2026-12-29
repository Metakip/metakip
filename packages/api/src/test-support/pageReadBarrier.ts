import { sql } from 'drizzle-orm';
import { db } from '../db/connection';
import { executeQuery, type QueryExecutor } from '../db/query';
import { waitForBlockedPid, withTestLock } from '../db/testLocks';
import { testQuery } from '../db/testQuery';
import { createTestPage, createTestSession, createTestUser } from '../test-utils';
import { lockWorkspaceAccessMutation } from '../utils/share-access';

export type PageRead = (pageId: string, sessionCookie: string) => Response | Promise<Response>;

type Barrier =
  | { table: 'connections' | 'page_versions'; permission: 'view'; mutationWaitsOn: 'reader' }
  | { table: 'shares'; permission: 'admin'; mutationWaitsOn: 'reader' | 'table' };

export async function runPageReadBarrier(
  options: Barrier & {
    request: PageRead;
    insertSecret: (tx: QueryExecutor, pageId: string, ownerId: string) => Promise<void>;
  },
) {
  const owner = await createTestUser();
  const reader = await createTestUser();
  const page = await createTestPage(owner.id);
  const session = await createTestSession(reader.id);
  await testQuery(
    `insert into shares (entity_type, entity_id, shared_by, recipient_user_id, permission)
     values ('page', $1, $2, $3, $4)`,
    [page.id, owner.id, reader.id, options.permission],
  );

  async function revokeAndInsertSecret() {
    await db.transaction(async (tx) => {
      await lockWorkspaceAccessMutation(tx, owner.id);
      await executeQuery(
        tx,
        sql`delete from shares
        where entity_type = 'page' and entity_id = ${page.id} and recipient_user_id = ${reader.id}`,
      );
      await options.insertSecret(tx, page.id, owner.id);
    });
  }

  const { read, mutation } = await withTestLock({ table: options.table }, async (pid, track) => {
    const read = track(options.request(page.id, session.Cookie));
    const readerPid = await waitForBlockedPid(pid);
    const mutation = track(revokeAndInsertSecret());
    if (options.mutationWaitsOn === 'table') {
      await waitForBlockedPid(pid, [readerPid]);
    } else {
      await waitForBlockedPid(readerPid);
    }
    return { read, mutation };
  });
  const response = await read;
  await mutation;
  return { response, pageId: page.id, sessionCookie: session.Cookie };
}
