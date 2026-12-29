import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, onTestFinished, vi } from 'vitest';
import { createMeilisearchClient } from '../search/meilisearch';

export async function startTestMeilisearch() {
  const key = randomUUID();
  const container = execFileSync(
    'podman',
    [
      'run',
      '-d',
      '-p',
      '127.0.0.1::7700',
      '-e',
      `MEILI_MASTER_KEY=${key}`,
      '-e',
      'MEILI_NO_ANALYTICS=true',
      'docker.io/getmeili/meilisearch:v1.12.8',
    ],
    { encoding: 'utf8' },
  ).trim();
  onTestFinished(() => {
    vi.unstubAllEnvs();
    execFileSync('podman', ['rm', '-f', container]);
  });
  const address = execFileSync('podman', ['port', container, '7700/tcp'], {
    encoding: 'utf8',
  }).trim();
  vi.stubEnv('MEILISEARCH_URL', `http://${address}`);
  vi.stubEnv('MEILI_MASTER_KEY', key);
  await vi.waitFor(
    async () => {
      expect((await fetch(`http://${address}/health`)).ok).toBe(true);
    },
    { timeout: 10_000 },
  );

  const client = createMeilisearchClient();
  if (!client) throw new Error('Meilisearch is not configured');
  return client;
}
