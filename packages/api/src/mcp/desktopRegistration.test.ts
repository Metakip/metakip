import { expect, it } from 'vitest';
import { createAuth } from '../auth';
import { mcpResource } from '../env';
import { publicFrontendUrl } from '../utils/publicWebUrl';

function register(
  auth: ReturnType<typeof createAuth>,
  host: string,
  applicationType?: 'web' | 'native',
) {
  return auth.handler(
    new Request(`${publicFrontendUrl}/api/auth/oauth2/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Desktop MCP',
        application_type: applicationType,
        redirect_uris: [`http://${host}:41000/callback`],
        token_endpoint_auth_method: 'none',
        scope: 'pages:read',
      }),
    }),
  );
}

it.each([
  ['localhost', undefined],
  ['127.0.0.1', undefined],
  ['[::1]', undefined],
  ['localhost', 'native'],
] as const)('allows a new loopback port for %s (%s)', async (host, type) => {
  const auth = createAuth();
  const response = await register(auth, host, type);
  const client = await response.json();
  expect(response.status, JSON.stringify(client)).toBe(201);
  expect(client.application_type).toBe('native');

  function authorize(redirect: string) {
    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirect,
      resource: mcpResource(),
      response_type: 'code',
      scope: 'pages:read',
      state: crypto.randomUUID(),
      code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256',
    });
    return auth.handler(new Request(`${publicFrontendUrl}/api/auth/oauth2/authorize?${query}`));
  }
  const valid = await authorize(`http://${host}:42000/callback`);
  expect(valid.headers.get('location')).toContain('/login?');
  for (const [invalid, reason] of [
    [`http://${host}:42000/other`, 'invalid_redirect'],
    [`http://${host}:42000/callback?extra=1`, 'invalid_redirect'],
    ['http://localhost.example.org:42000/callback', 'invalid_request'],
  ] as const) {
    const rejected = await authorize(invalid);
    expect(rejected.status).toBe(302);
    const error = new URL(rejected.headers.get('location') ?? '', publicFrontendUrl);
    expect(error.origin + error.pathname).toBe(`${publicFrontendUrl}/api/auth/error`);
    expect(error.searchParams.get('error')).toBe(reason);
  }
});

it('does not override an explicit web registration', async () => {
  expect((await register(createAuth(), 'localhost', 'web')).status).toBe(400);
});
