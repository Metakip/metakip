import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { loadEnv } from './loadEnv';

it('uses one .env in cwd, package, workspace order and preserves injected values', () => {
  const root = mkdtempSync(join(tmpdir(), 'metakip-env-'));
  const pkg = join(root, 'packages', 'api');
  const cwd = join(root, 'scripts');
  try {
    mkdirSync(pkg, { recursive: true });
    mkdirSync(cwd);
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
    vi.stubEnv('TEST_INJECTED', 'injected');
    vi.stubEnv('TEST_SOURCE', undefined);
    vi.stubEnv('TEST_ROOT_ONLY', undefined);
    writeFileSync(join(root, '.env'), 'TEST_SOURCE=root\nTEST_ROOT_ONLY=1');
    writeFileSync(join(pkg, '.env'), 'TEST_SOURCE=package');
    writeFileSync(join(cwd, '.env'), 'TEST_SOURCE=cwd\nTEST_INJECTED=ignored');

    for (const [dir, source] of [
      [cwd, 'cwd'],
      [pkg, 'package'],
      [root, 'root'],
    ] as const) {
      loadEnv(pkg);
      expect(process.env.TEST_SOURCE).toBe(source);
      expect(process.env.TEST_INJECTED).toBe('injected');
      expect(process.env.TEST_ROOT_ONLY).toBe(dir === root ? '1' : undefined);
      rmSync(join(dir, '.env'));
      delete process.env.TEST_SOURCE;
    }
    loadEnv(pkg);
    expect(process.env.TEST_SOURCE).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
