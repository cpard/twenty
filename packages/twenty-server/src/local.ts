import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { randomBytes } from 'crypto';
import { resolve } from 'path';
import { homedir } from 'os';

import {
  setupPGlite,
  initializePGliteSchema,
} from './database/pglite/pglite-server';

const resolveDataDir = (dataDir: string): string => {
  if (dataDir.startsWith('~')) {
    return resolve(homedir(), dataDir.slice(2));
  }

  return resolve(dataDir);
};

const LOCAL_DATA_DIR = resolveDataDir(
  process.env.LOCAL_DATA_DIR ?? '~/.twenty-crm',
);

// Set local mode environment variables before anything else
process.env.LOCAL_MODE = 'true';
process.env.SIGN_IN_PREFILLED = 'true';
process.env.IS_MULTIWORKSPACE_ENABLED = 'false';
process.env.STORAGE_TYPE = 'local';
process.env.STORAGE_LOCAL_PATH = resolve(LOCAL_DATA_DIR, 'storage');
process.env.IS_CONFIG_VARIABLES_IN_DB_ENABLED = 'false';

// Set SERVER_URL so the frontend config is injected correctly.
// Use 0.0.0.0 to accept connections from any interface (e.g. Tailscale, LAN).
const port = process.env.NODE_PORT ?? '3000';

if (!process.env.NODE_HOST) {
  process.env.NODE_HOST = '0.0.0.0';
}

if (!process.env.SERVER_URL) {
  process.env.SERVER_URL = `http://localhost:${port}`;
}

// Ensure data directory exists
if (!existsSync(LOCAL_DATA_DIR)) {
  mkdirSync(LOCAL_DATA_DIR, { recursive: true });
}

// Generate or load persistent APP_SECRET
const secretPath = resolve(LOCAL_DATA_DIR, '.app-secret');

if (existsSync(secretPath)) {
  process.env.APP_SECRET = readFileSync(secretPath, 'utf8').trim();
} else {
  const secret = randomBytes(32).toString('hex');

  writeFileSync(secretPath, secret, { mode: 0o600 });
  process.env.APP_SECRET = secret;
}

const isFirstRun = !existsSync(resolve(LOCAL_DATA_DIR, 'pgdata'));

if (isFirstRun) {
  process.env.LOCAL_FIRST_RUN = 'true';
}

const bootstrap = async () => {
  // eslint-disable-next-line no-console
  console.log(`[local-mode] Data directory: ${LOCAL_DATA_DIR}`);

  // Set up embedded PGlite database (in-process, no TCP)
  // eslint-disable-next-line no-console
  console.log('[local-mode] Setting up embedded PGlite database...');

  try {
    await setupPGlite({ dataDir: LOCAL_DATA_DIR });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[local-mode] Failed to set up PGlite:', error);
    process.exit(1);
  }

  // eslint-disable-next-line no-console
  console.log('[local-mode] PGlite ready (in-process driver)');

  // On first run, initialize database schema, run migrations, and seed
  if (isFirstRun) {
    // eslint-disable-next-line no-console
    console.log('[local-mode] First run detected, initializing database...');

    try {
      await initializePGliteSchema();
      // eslint-disable-next-line no-console
      console.log('[local-mode] Database schema initialized');
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[local-mode] Failed to initialize schema:', error);
      process.exit(1);
    }

    // Run TypeORM core migrations
    try {
      // eslint-disable-next-line no-console
      console.log('[local-mode] Running database migrations...');
      const { connectionSource } = await import(
        './database/typeorm/core/core.datasource'
      );

      await connectionSource.initialize();
      await connectionSource.runMigrations();
      await connectionSource.destroy();
      // eslint-disable-next-line no-console
      console.log('[local-mode] Migrations completed');
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[local-mode] Failed to run migrations:', error);
      process.exit(1);
    }
  }

  // Import and run the main server
  await import('./main');
};

bootstrap();
