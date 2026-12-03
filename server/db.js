import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

// Next can load separate bundles for individual routes. Share the local
// database (and production pool) across those bundles and dev hot reloads.
const storage = globalThis[Symbol.for('folio.database')] ??= {};

async function localDatabase() {
  const db = new PGlite();
  const dir = path.join(process.cwd(), 'migrations');
  for (const file of (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(path.join(dir, file), 'utf8'));
  }
  return db;
}

export async function sql(statement, values = []) {
  const url = process.env.DATABASE_URL?.trim();
  if (url) {
    storage.pool ??= new pg.Pool({ connectionString: url, max: 5 });
    return (await storage.pool.query(statement, values)).rows;
  }
  storage.local ??= localDatabase().catch(err => {
    delete storage.local;
    throw err;
  });
  return (await (await storage.local).query(statement, values)).rows;
}
