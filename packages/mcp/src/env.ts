import { resolve } from 'node:path';
import { loadEnv } from '@metakip/shared/node/load-env';

loadEnv(resolve(import.meta.dirname, '..'));
