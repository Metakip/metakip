import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { db } from './connection';
import { executeQuery } from './query';

const migration = readFileSync(
  new URL(
    '../../drizzle/20261229090900_restore_provider_account_identity/migration.sql',
    import.meta.url,
  ),
  'utf8',
).split('--> statement-breakpoint');

async function migrateAccounts(conflict: boolean) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local search_path = pg_temp`);
    await tx.execute(sql`create temporary table accounts (
      provider_id text not null, account_id text not null, issuer text not null, user_id text not null
    ) on commit drop`);
    await tx.execute(
      sql`create unique index accounts_issuer_account_id_unique on accounts (issuer, account_id)`,
    );
    await tx.execute(sql`insert into accounts values
      ('google', '123', 'https://accounts.google.com', 'alice'),
      ('github', '123', 'local:oauth:github', 'bob'),
      ('credential', 'carol', 'local:credential', 'carol')`);
    if (conflict)
      await tx.execute(sql`insert into accounts values ('google', '123', 'other', 'dave')`);
    for (const statement of migration) await executeQuery(tx, sql.raw(statement));
    await tx.execute(
      sql`insert into accounts (provider_id, account_id, user_id) values ('google', '456', 'dave')`,
    );
    return tx.execute(sql`select user_id, issuer from accounts order by user_id`, 'objects');
  });
}

it('retains existing account owners and issuers and accepts new accounts without issuers', async () => {
  expect(await migrateAccounts(false)).toEqual([
    { user_id: 'alice', issuer: 'https://accounts.google.com' },
    { user_id: 'bob', issuer: 'local:oauth:github' },
    { user_id: 'carol', issuer: 'local:credential' },
    { user_id: 'dave', issuer: null },
  ]);
});

it('rejects conflicting provider identities rather than merging them', async () => {
  await expect(migrateAccounts(true)).rejects.toMatchObject({
    code: '23505',
    constraint: 'accounts_provider_account_id_unique',
  });
});
