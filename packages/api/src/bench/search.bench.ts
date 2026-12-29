import { expect, test, vi } from 'vitest';
import { testQuery } from '../db/testQuery';
import { drainPageSearchIndexQueue, ensureSearchIndexGeneration } from '../search/searchIndexer';
import { startTestMeilisearch } from '../test-support/realMeilisearch';
import { createTestApp, createTestPage, createTestSession, createTestUser } from '../test-utils';

test('search API benchmarks', async ({ bench }) => {
  const client = await startTestMeilisearch();
  const app = await createTestApp();
  const user = await createTestUser();
  const session = await createTestSession(user.id);
  for (let i = 0; i < 50; i++) {
    await createTestPage(user.id, { title: `Document ${i}` });
  }

  await ensureSearchIndexGeneration(await client.ensurePageIndex());
  await vi.waitFor(
    async () => {
      await drainPageSearchIndexQueue();
      expect((await testQuery('select 1 from search_index_queue limit 1')).rows).toHaveLength(0);
    },
    { timeout: 15_000 },
  );

  async function search() {
    const response = await app.request('/api/search?q=Document', {
      headers: { Cookie: session.Cookie },
    });
    if (!response.ok)
      throw new Error(`Search failed (${response.status}): ${await response.text()}`);
    return response;
  }
  const { results } = await (await search()).json();
  expect(results).toHaveLength(20);
  expect(results).toContainEqual(
    expect.objectContaining({ title: expect.stringMatching(/^Document \d+$/) }),
  );
  await bench('search with 50 pages', search).run({ iterations: 10, time: 1000 });
});
