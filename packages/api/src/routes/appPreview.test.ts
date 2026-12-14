import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { testQuery } from '../db/testQuery';
import { createTestFolder, createTestPage, createTestSession, createTestUser } from '../test-utils';

const app = await createApp();
const titleHeader = 'X-Metakip-Preview-Title';
const getPreview = (path: string, options?: RequestInit) =>
  app.request(`/api/share-preview${path}`, options);

async function expectPreview(response: Response, title?: string) {
  expect(response.status).toBe(204);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get(titleHeader)).toBe(
    title === undefined ? null : Buffer.from(title).toString('base64'),
  );
  expect(await response.text()).toBe('');
}

describe('app share preview metadata', () => {
  it('returns titles for a public folder and a page that inherits its access', async () => {
    const owner = await createTestUser();
    const folder = await createTestFolder(owner.id, { name: 'A & B "notes" <draft> 🌳' });
    const page = await createTestPage(owner.id, { parentId: folder.id, title: 'Plans & notes' });
    await testQuery("update folders set public_permission = 'view' where id = $1", [folder.id]);

    const cases = [
      [`/Folder/${folder.id}`, folder.name, 'GET'],
      [`/${page.id.toUpperCase()}`, page.title, 'GET'],
      [`/${page.id}`, page.title, 'HEAD'],
    ] as const;
    for (const [path, title, method] of cases) {
      await expectPreview(await getPreview(path, { method }), title);
    }
  });

  it('omits private titles, even for the owner', async () => {
    const owner = await createTestUser();
    const { Cookie } = await createTestSession(owner.id);
    const folder = await createTestFolder(owner.id, { name: 'Private folder' });
    const page = await createTestPage(owner.id, { parentId: folder.id, title: 'Private page' });

    for (const path of [`/folder/${folder.id}`, `/${page.id}`]) {
      await expectPreview(await getPreview(path));
      await expectPreview(await getPreview(path, { headers: { Cookie } }));
    }
  });

  it('omits the title once public access is revoked', async () => {
    const owner = await createTestUser();
    const page = await createTestPage(owner.id, { title: 'Shared page' });
    const path = `/${page.id}`;
    await testQuery("update pages set public_permission = 'view' where id = $1", [page.id]);

    await expectPreview(await getPreview(path), 'Shared page');
    expect((await getPreview(`${path}/image.png`)).status).toBe(200);

    await testQuery('update pages set public_permission = null where id = $1', [page.id]);
    await expectPreview(await getPreview(path));
    expect((await getPreview(`${path}/image.png`, { method: 'HEAD' })).status).toBe(404);
  });

  it('renders distinct full-size PNGs for public pages and folders', async () => {
    const owner = await createTestUser();
    const folder = await createTestFolder(owner.id, { name: 'Research <&> notes', icon: '📚' });
    const page = await createTestPage(owner.id, { parentId: folder.id, title: 'Field notes' });
    await testQuery("update folders set public_permission = 'view' where id = $1", [folder.id]);

    const folderImage = await getPreview(`/FOLDER/${folder.id}/image.png`);
    const pageImage = await getPreview(`/${page.id}/image.png`);
    const images: Buffer[] = [];
    for (const response of [folderImage, pageImage]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/png');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const png = Buffer.from(await response.arrayBuffer());
      expect(await sharp(png).metadata()).toMatchObject({
        format: 'png',
        width: 1200,
        height: 630,
      });
      images.push(png);
    }
    expect(images[0]).not.toEqual(images[1]);
  });

  it('omits deleted or missing titles', async () => {
    const owner = await createTestUser();
    const page = await createTestPage(owner.id, { title: 'Deleted page' });
    const folder = await createTestFolder(owner.id, { name: 'Deleted folder' });
    await testQuery(
      "update pages set public_permission = 'view', is_deleted = true where id = $1",
      [page.id],
    );
    await testQuery(
      "update folders set public_permission = 'view', is_deleted = true where id = $1",
      [folder.id],
    );

    for (const path of [`/folder/${folder.id}`, `/${page.id}`, `/${randomUUID()}`]) {
      await expectPreview(await getPreview(path));
    }
  });

  it('rejects malformed metadata requests', async () => {
    expect((await getPreview('/not-an-id')).status).toBe(400);
    expect((await getPreview(`/not-a-folder/${randomUUID()}`)).status).toBe(404);
  });
});
