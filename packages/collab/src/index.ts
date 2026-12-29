import { resolve } from 'node:path';
import { getCollabLogger, requireCollaborationInternalSecret, setupLogger } from '@metakip/shared';
import { loadEnv } from '@metakip/shared/node/load-env';
import { createCollabServer } from './server';
import { getDbHostname } from './utils';

loadEnv(resolve(import.meta.dirname, '..'));

async function main() {
  await setupLogger();
  const logger = getCollabLogger();

  const port = Number(process.env.COLLAB_PORT ?? '1234');
  const databaseUrl = process.env.DATABASE_URL;
  const internalSecret = requireCollaborationInternalSecret(process.env.COLLAB_INTERNAL_SECRET);

  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required for collab server');
  }
  const { Pool } = await import('pg');

  const dbHostname = getDbHostname(databaseUrl);
  const isLocalDb = dbHostname === 'localhost' || dbHostname === '127.0.0.1';

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
    ssl: isLocalDb ? false : undefined,
  });

  pool.on('error', (err) => {
    logger.error(`Database pool error: ${err.message}`);
  });

  const server = createCollabServer({ port, pool, logger, databaseUrl, internalSecret });
  server.listen();
}

main();
