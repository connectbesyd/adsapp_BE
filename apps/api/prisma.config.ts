import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { defineConfig, env } from 'prisma/config';

// Local dev keeps a single .env at the repo root. In containers the variables
// come from the environment and these files simply don't exist.
loadEnv({ path: path.resolve(process.cwd(), '.env'), quiet: true });
loadEnv({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

export default defineConfig({
  schema: 'prisma/schema',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx src/cli/seed.ts',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
