import { existsSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { homedir } from 'os';

export interface PGliteSetupOptions {
  dataDir: string;
}

// Stored globally so datasource files can access it
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pgliteDriverInstance: any = null;

export const getPGliteDriver = () => {
  if (!pgliteDriverInstance) {
    throw new Error(
      'PGlite driver not initialized. Call setupPGlite() first.',
    );
  }

  return pgliteDriverInstance;
};

const resolveDataDir = (dataDir: string): string => {
  if (dataDir.startsWith('~')) {
    return resolve(homedir(), dataDir.slice(2));
  }

  return resolve(dataDir);
};

export const setupPGlite = async (
  options: PGliteSetupOptions,
): Promise<void> => {
  // Dynamic imports so these packages are only loaded in local mode
  const { PGliteDriver } = await import('typeorm-pglite');
  const { uuid_ossp } = await import('@electric-sql/pglite/contrib/uuid_ossp');
  const { unaccent } = await import('@electric-sql/pglite/contrib/unaccent');

  const resolvedDataDir = resolveDataDir(options.dataDir);
  const pgDataDir = resolve(resolvedDataDir, 'pgdata');

  if (!existsSync(pgDataDir)) {
    mkdirSync(pgDataDir, { recursive: true });
  }

  // TypeORM's PostgresDriver converts booleans to 0/1 (for the pg text protocol),
  // but PGlite expects actual JavaScript booleans. Pass a custom boolean serializer
  // via PGlite options so it persists across instance recreations (e.g. after
  // connectionSource.destroy() closes the singleton during migrations).
  const BOOL_OID = 16;

  const driver = new PGliteDriver({
    dataDir: pgDataDir,
    extensions: { uuid_ossp, unaccent },
    serializers: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      [BOOL_OID]: (value: any) => {
        if (typeof value === 'boolean') return value ? 't' : 'f';
        if (typeof value === 'number') return value ? 't' : 'f';
        if (typeof value === 'string')
          return value === 'true' || value === 't' || value === '1'
            ? 't'
            : 'f';
        throw new Error(`Invalid input for boolean type: ${value}`);
      },
    },
  });

  // Monkey-patch PGlitePool to auto-refresh array type serializers after DDL
  // statements (CREATE TYPE, ALTER TYPE, etc.). Without this, custom ENUM array
  // types created during workspace migrations won't have serializers, causing
  // "malformed array literal" errors when inserting array data.
  //
  // Important: we intercept the callback to delay TypeORM's resolution until
  // after the refresh completes, preventing a race condition where the next
  // query starts before new array types are registered.
  const { PGlitePool } = await import('typeorm-pglite/dist/pglite-pool');
  const originalQuery = PGlitePool.prototype.query;

  const DDL_TYPE_RE = /^\s*(CREATE|ALTER|DROP)\s+TYPE/i;

  PGlitePool.prototype.query = async function (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sqlQuery: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    queryParameters?: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    callback?: any,
  ) {
    const isDDLType =
      typeof sqlQuery === 'string' && DDL_TYPE_RE.test(sqlQuery);

    if (!isDDLType) {
      // Fast path: no DDL, pass through unchanged
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (originalQuery as any).call(
        this,
        sqlQuery,
        queryParameters,
        callback,
      );
    }

    // DDL path: intercept callback so we can refresh before TypeORM proceeds
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let actualCb: any = callback;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let actualParams: any = queryParameters;

    if (typeof queryParameters === 'function') {
      actualCb = queryParameters;
      actualParams = undefined;
    }

    // Execute without callback so we control when it fires
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (originalQuery as any).call(
      this,
      sqlQuery,
      actualParams,
    );

    // Refresh array type serializers
    const { getPGliteInstance } = await import('typeorm-pglite');
    const db = await getPGliteInstance();

    await db.refreshArrayTypes();

    // Now fire the callback
    if (actualCb) {
      actualCb(null, result);
    }

    return result;
  };

  // Monkey-patch TypeORM's PostgresDriver.prepareHydratedValue to handle
  // PGlite returning enum arrays as actual JS arrays instead of PostgreSQL
  // array literal strings like "{val1,val2}". Without this patch, TypeORM
  // calls .substr() on the array, causing "value.substr is not a function".
  const { PostgresDriver } = await import(
    'typeorm/driver/postgres/PostgresDriver'
  );
  const originalPrepareHydratedValue =
    PostgresDriver.prototype.prepareHydratedValue;

  PostgresDriver.prototype.prepareHydratedValue = function (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    value: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    columnMetadata: any,
  ) {
    // If it's an enum/simple-enum array and PGlite already returned a JS array,
    // skip the string-parsing logic and just return it (with transformer applied)
    if (
      value !== null &&
      value !== undefined &&
      Array.isArray(value) &&
      columnMetadata.isArray &&
      (columnMetadata.type === 'enum' ||
        columnMetadata.type === 'simple-enum')
    ) {
      if (columnMetadata.transformer) {
        const { ApplyValueTransformers } = require(
          'typeorm/util/ApplyValueTransformers',
        );

        return ApplyValueTransformers.transformFrom(
          columnMetadata.transformer,
          value,
        );
      }

      return value;
    }

    return originalPrepareHydratedValue.call(this, value, columnMetadata);
  };

  pgliteDriverInstance = driver.driver;
};

export const initializePGliteSchema = async (): Promise<void> => {
  const { getPGliteInstance } = await import('typeorm-pglite');
  const db = await getPGliteInstance();

  await db.exec('CREATE SCHEMA IF NOT EXISTS "public"');
  await db.exec('CREATE SCHEMA IF NOT EXISTS "core"');
  await db.exec('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await db.exec('CREATE EXTENSION IF NOT EXISTS "unaccent"');

  // Immutable unaccent wrapper function used by Twenty CRM
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.unaccent_immutable(input text)
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    AS $$
    SELECT public.unaccent('public.unaccent'::regdictionary, input)
    $$;
  `);
};
