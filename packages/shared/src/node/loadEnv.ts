import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';

// Load only the first file, never merging local credentials with workspace defaults.
export function loadEnv(packageDir: string) {
  const path = [process.cwd(), packageDir, resolve(packageDir, '../..')]
    .map((dir) => resolve(dir, '.env'))
    .find(existsSync);
  if (path) config({ path, quiet: true });
}
