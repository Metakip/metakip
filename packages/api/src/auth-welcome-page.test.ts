import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createAuth } from './auth';
import { testQuery } from './db/testQuery';
import { createTestUser } from './test-utils';
import { WELCOME_PAGE_CONTENT, WELCOME_PAGE_TITLE } from './utils/welcomePage';

const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:5173';

type AuthInstance = ReturnType<typeof createAuth>;

function createGoogleIdToken(email: string, sub: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      name: 'Google Welcome Test',
      email,
      email_verified: true,
      picture: 'https://example.com/avatar.png',
      iss: 'https://accounts.google.com',
      aud: process.env.GOOGLE_CLIENT_ID,
      exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
    }),
  ).toString('base64url');
  return `${header}.${payload}.test-signature`;
}

function mockGoogleTokenExchange(email: string, sub = `google-${randomUUID()}`): void {
  const idToken = createGoogleIdToken(email, sub);
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url !== 'https://oauth2.googleapis.com/token') {
      throw new Error(`Unexpected OAuth request: ${url}`);
    }
    return Response.json({
      access_token: 'google-access-token',
      expires_in: 3600,
      id_token: idToken,
      scope: 'openid email profile',
      token_type: 'Bearer',
    });
  });
}

function parseSocialSignIn(payload: unknown): { url: string } {
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('url' in payload) ||
    typeof payload.url !== 'string'
  ) {
    throw new Error('Social sign-in returned an invalid response');
  }
  return { url: payload.url };
}

async function completeSignIn(
  testAuth: AuthInstance,
  provider: 'google' | 'github',
): Promise<void> {
  const callbackURL = `${FRONTEND_URL}/onboarding/1`;
  const signInResponse = await testAuth.handler(
    new Request(`${FRONTEND_URL}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: FRONTEND_URL },
      body: JSON.stringify({
        provider,
        callbackURL,
        disableRedirect: true,
      }),
    }),
  );
  expect(signInResponse.status).toBe(200);
  const signIn = parseSocialSignIn(await signInResponse.json());
  const state = new URL(signIn.url).searchParams.get('state');
  if (!state) throw new Error('Sign-in URL did not include OAuth state');
  const stateCookie = signInResponse.headers.get('set-cookie')?.split(';', 1)[0];
  if (!stateCookie) throw new Error('Sign-in did not set an OAuth state cookie');

  const callback = await testAuth.handler(
    new Request(
      `${FRONTEND_URL}/api/auth/callback/${provider}?code=test-authorization-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: stateCookie, Origin: FRONTEND_URL } },
    ),
  );
  expect(callback.status).toBe(302);
  expect(callback.headers.get('location')).toBe(callbackURL);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('signs existing users into their original accounts when provider IDs overlap', async () => {
  const google = await createTestUser();
  const github = await createTestUser();
  const credential = await createTestUser();
  await testQuery(
    `insert into accounts (user_id, provider_id, account_id, issuer, created_at, updated_at) values
      ($1, 'google', '12345', 'https://accounts.google.com', now(), now()),
      ($2, 'github', '12345', 'local:oauth:github', now(), now()),
      ($3::uuid, 'credential', $3::uuid::text, 'local:credential', now(), now())`,
    [google.id, github.id, credential.id],
  );
  const testAuth = createAuth();
  mockGoogleTokenExchange(google.email, '12345');
  await completeSignIn(testAuth, 'google');
  expect((await testQuery('select user_id from sessions')).rows).toEqual([{ user_id: google.id }]);

  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    switch (url) {
      case 'https://github.com/login/oauth/access_token':
        return Response.json({ access_token: 'github-access-token', token_type: 'bearer' });
      case 'https://api.github.com/user':
        return Response.json({
          id: 12345,
          login: 'existing',
          email: github.email,
          name: github.name,
        });
      case 'https://api.github.com/user/emails':
        return Response.json([{ email: github.email, primary: true, verified: true }]);
      default:
        throw new Error(`Unexpected OAuth request: ${url}`);
    }
  });
  await completeSignIn(testAuth, 'github');
  expect(
    (await testQuery('select user_id from sessions where user_id <> $1', [google.id])).rows,
  ).toEqual([{ user_id: github.id }]);
  // Password login is not enabled; verify the retained account via Better Auth's identity lookup.
  const { internalAdapter } = await testAuth.$context;
  expect(
    await internalAdapter.findAccountOwnerByKey({
      providerId: 'credential',
      accountId: credential.id,
    }),
  ).toMatchObject({ kind: 'owned', user: { id: credential.id } });
  expect((await testQuery('select id from users')).rows).toHaveLength(3);
  expect((await testQuery('select id from accounts')).rows).toHaveLength(3);
});

describe('Better Auth welcome page hook', () => {
  it('creates a canonical, starred welcome page through the Google callback', async () => {
    const email = `welcome-${randomUUID()}@example.com`;
    mockGoogleTokenExchange(email);
    await completeSignIn(createAuth(), 'google');

    const users = await testQuery<{ id: string }>('select id from users where email = $1', [email]);
    const userId = users.rows[0]?.id;
    if (!userId) throw new Error('Google callback did not create a user');

    const result = await testQuery<{
      id: string;
      title: string;
      icon: string | null;
      position: string;
      properties: Record<string, unknown> | null;
      ydoc: Buffer | null;
    }>(
      `select id, title, icon, position, properties, ydoc
       from pages
       where created_by = $1`,
      [userId],
    );
    expect(result.rows).toHaveLength(1);
    const page = result.rows[0];
    if (!page?.ydoc) throw new Error('Welcome page was created without a Yjs document');
    expect(page).toMatchObject({
      title: WELCOME_PAGE_TITLE,
      icon: '👋',
      position: '0',
      properties: {
        author: 'Atharva Verma',
        url: 'https://atharvaverma.dev/',
        tags: ['metakip', 'welcome'],
      },
    });

    const document = new Y.Doc();
    Y.applyUpdate(document, page.ydoc);
    const content = document.getText('content').toString();
    expect(content).toBe(WELCOME_PAGE_CONTENT);
    expect(content).toContain("I'm Atharva, the sole developer behind Metakip");
    expect(content).toContain('Toggle sidebar');
    document.destroy();

    const metadata = await testQuery<{
      stars: number;
      tagConnections: number;
      workspaceVersions: number;
    }>(
      `select
         (select count(*)::int from user_stars
          where user_id = $1 and entity_type = 'page' and entity_id = $2) as stars,
         (select count(*)::int from connections
          where source_id = $2 and connection_type = 'tag') as "tagConnections",
         (select count(*)::int from workspace_access_versions
          where workspace_owner_id = $1) as "workspaceVersions"`,
      [userId, page.id],
    );
    expect(metadata.rows[0]).toEqual({
      stars: 1,
      tagConnections: 2,
      workspaceVersions: 1,
    });
  });

  it('does not fail Google signup when welcome page provisioning fails', async () => {
    const email = `welcome-failure-${randomUUID()}@example.com`;
    const testAuth = createAuth({
      provisionWelcomePage: async () => {
        throw new Error('Forced welcome page failure');
      },
    });

    mockGoogleTokenExchange(email);
    await completeSignIn(testAuth, 'google');

    const users = await testQuery<{ count: number }>(
      'select count(*)::int as count from users where email = $1',
      [email],
    );
    expect(users.rows[0]?.count).toBe(1);
  });
});
