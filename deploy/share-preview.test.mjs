// Run with: node --test deploy/share-preview.test.mjs (requires Caddy).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const uuid = '12345678-1234-1234-1234-123456789abc';
const pagePath = `/sample-page-${uuid}`;
const folderPath = `/FOLDER/sample-folder-${uuid.toUpperCase()}/`;
const titleHeader = 'X-Metakip-Preview-Title';
const title = 'Plans & <draft> "Q2" 🔎 {{anything}}';
const escapedTitle = 'Plans &amp; &lt;draft&gt; &#34;Q2&#34; 🔎 {{anything}}';

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

const close = (server) => new Promise((resolve) => server.close(resolve));

test('Caddy enriches the live app shell without depending on the preview API', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'metakip-preview-'));
  const dist = join(temp, 'dist');
  const next = join(temp, 'dist.next');
  const previous = join(temp, 'dist.previous');
  t.after(() => rm(temp, { recursive: true, force: true }));

  const index = await readFile(new URL('../packages/web/index.html', import.meta.url), 'utf8');
  const shell = (asset) =>
    index.replace('</head>', `<script type="module" src="/assets/${asset}.js"></script></head>`);
  const fallback = shell('old-build')
    .replace(/<meta (?:property="og|name="twitter):description"[^>]*>/g, '')
    .replaceAll('https://metakip.com/metakip-og.png', 'https://app.metakip.com/icon-light-512.png')
    .replace('property="og:image:width" content="1200"', 'property="og:image:width" content="512"')
    .replace('property="og:image:height" content="630"', 'property="og:image:height" content="512"')
    .replace(
      'name="twitter:card" content="summary_large_image"',
      'name="twitter:card" content="summary"',
    )
    .replaceAll('Metakip — A shared knowledge base for humans and agents', 'Metakip');
  for (const [root, asset] of [
    [dist, 'old-build'],
    [next, 'new-build'],
  ]) {
    await mkdir(join(root, 'assets'), { recursive: true });
    await writeFile(join(root, 'assets', `${asset}.js`), `// ${asset}`);
    await writeFile(join(root, 'index.html'), shell(asset));
  }

  let preview = 'public';
  let lastRequest;
  const upstream = createServer((req, res) => {
    lastRequest = req;
    if (preview === 'timeout') return; // Connected but no response headers.
    if (preview === 'public') {
      res.writeHead(204, { [titleHeader]: Buffer.from(title).toString('base64') }).end();
    } else {
      res.writeHead(preview).end();
    }
  });
  const apiPort = await listen(upstream);
  t.after(() => close(upstream));

  const reservation = createServer();
  const caddyPort = await listen(reservation);
  await close(reservation);
  const origin = `http://${host}:${caddyPort}`;
  const config = await readFile(new URL('./Caddyfile', import.meta.url), 'utf8');
  const appConfig = config
    .split('\nmcp.metakip.com {')[0]
    .replace('app.metakip.com {', `${origin} {`)
    .replace('/var/www/metakip/packages/web/dist', JSON.stringify(dist))
    .replaceAll('localhost:3001', `${host}:${apiPort}`);
  const caddy = spawn('caddy', ['run', '--config', '-', '--adapter', 'caddyfile'], {
    env: { ...process.env, XDG_CONFIG_HOME: temp, XDG_DATA_HOME: temp },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  const stopped = once(caddy, 'close');
  t.after(async () => {
    caddy.kill();
    await stopped;
  });
  let log = '';
  caddy.stderr.on('data', (chunk) => {
    log += chunk;
  });
  caddy.stdin.on('error', () => {}); // Startup failures are reported by the readiness check.
  caddy.stdin.end(`{\n admin off\n auto_https off\n}\n${appConfig}`);

  const request = (path, options) =>
    fetch(`${origin}${path}`, { signal: AbortSignal.timeout(5000), ...options });
  let ready;
  for (let attempt = 0; attempt < 40 && caddy.exitCode === null; attempt++) {
    ready = await request('/').catch(() => null);
    if (ready?.ok) break;
    await delay(50);
  }
  assert.ok(ready?.ok, `Caddy did not start:\n${log}`);
  assert.equal(await ready.text(), shell('old-build'));

  const getShareHtml = async (path, options) => {
    const response = await request(path, options);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(response.headers.get(titleHeader), null);
    return response.text();
  };

  await t.test('renders escaped titles and sends only anonymous metadata requests', async () => {
    const html = await getShareHtml(folderPath, {
      headers: { Cookie: 'session=test', Authorization: 'Bearer test' },
    });
    assert.ok(html.includes(`property="og:title" content="${escapedTitle}"`));
    assert.ok(html.includes(`name="twitter:title" content="${escapedTitle}"`));
    assert.ok(
      html.includes(
        `property="og:image" content="https://app.metakip.com/api/share-preview/FOLDER/${uuid.toUpperCase()}/image.png"`,
      ),
    );
    assert.ok(!html.includes('A shared knowledge base for humans and agents'));
    assert.equal(lastRequest.url, `/api/share-preview/FOLDER/${uuid.toUpperCase()}`);
    assert.equal(lastRequest.headers.cookie, undefined);
    assert.equal(lastRequest.headers.authorization, undefined);
    assert.equal(await getShareHtml(pagePath, { method: 'HEAD' }), '');
    assert.equal(lastRequest.url, `/api/share-preview/${uuid}`);
  });

  await t.test('both app and preview follow the active release and its assets', async () => {
    await rename(dist, previous);
    await rename(next, dist);
    assert.equal(await (await request('/settings')).text(), shell('new-build'));
    assert.ok((await getShareHtml(pagePath)).includes('/assets/new-build.js'));
    assert.equal(await (await request('/assets/new-build.js')).text(), '// new-build');

    await rename(dist, next);
    await rename(previous, dist);
    assert.ok((await getShareHtml(pagePath)).includes('/assets/old-build.js'));
    assert.equal(await (await request('/assets/old-build.js')).text(), '// old-build');
  });

  await t.test(
    'uses the generic preview without the tagline when metadata is absent or lookup fails',
    async () => {
      for (preview of [204, 404, 500, 'timeout']) {
        assert.equal(await getShareHtml(pagePath), fallback);
      }
      await close(upstream);
      assert.equal(await getShareHtml(folderPath), fallback);
      assert.equal(await getShareHtml(pagePath, { method: 'HEAD' }), '');
      assert.equal((await request('/api/health')).status, 502);
    },
  );
});
