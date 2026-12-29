import { setTimeout } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { lockWorkspaceAccessMutation } from '../utils/share-access';
import { db } from './connection';
import { testQuery } from './testQuery';

type Lock = { workspace: string } | { table: 'connections' | 'page_versions' | 'shares' };

export async function waitForBlockedPid(blockerPid: number, excludedPids: number[] = []) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows } = await testQuery<{ pid: number }>(
      `select pid from pg_stat_activity
       where $1 = any(pg_blocking_pids(pid)) and not (pid = any($2::int[]))
       order by pid limit 1`,
      [blockerPid, excludedPids],
    );
    if (rows[0]) return rows[0].pid;
    await setTimeout(10);
  }
  throw new Error(`Timed out waiting for a request blocked by PID ${blockerPid}`);
}

// Only await the barrier inside the transaction. Drain started requests after
// commit or rollback, even when polling fails before the last request starts.
export async function withTestLock<T>(
  lock: Lock,
  run: (pid: number, track: <R>(request: R | Promise<R>) => Promise<R>) => Promise<T>,
) {
  const pending: Promise<unknown>[] = [];
  function track<R>(request: R | Promise<R>) {
    const promise = Promise.resolve(request);
    pending.push(Promise.allSettled([promise]));
    return promise;
  }
  try {
    return await db.transaction(async (tx) => {
      if ('workspace' in lock) await lockWorkspaceAccessMutation(tx, lock.workspace);
      else await tx.execute(sql`lock table ${sql.identifier(lock.table)} in access exclusive mode`);
      const [row] = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
        'objects',
      );
      if (!row) throw new Error('Missing lock holder PID');
      return run(row.pid, track);
    });
  } finally {
    await Promise.all(pending);
  }
}

type Request = () => Response | Promise<Response>;

export async function queueWorkspaceRequests(workspace: string, first: Request, second: Request) {
  const requests = await withTestLock({ workspace }, async (pid, track) => {
    const a = track(first());
    const firstPid = await waitForBlockedPid(pid);
    const b = track(second());
    await waitForBlockedPid(pid, [firstPid]);
    return [a, b] as const;
  });
  return Promise.all(requests);
}
