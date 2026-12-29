import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { db } from './connection';
import { waitForBlockedPid, withTestLock } from './testLocks';

it('releases an exclusive table lock when the first wait times out', async () => {
  await expect(
    withTestLock({ table: 'page_versions' }, async (pid) => {
      await waitForBlockedPid(pid);
    }),
  ).rejects.toThrow('Timed out waiting for a request blocked by PID');
  await db.transaction(async (tx) => {
    await tx.execute(sql`lock table page_versions in access exclusive mode nowait`);
  });
});
