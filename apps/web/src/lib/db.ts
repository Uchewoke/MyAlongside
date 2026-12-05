// Direct connection from the website (Next.js) to your Neon database.
// Uses DATABASE_URL, the same address your backend uses.
// It only reads and writes the `leads` and `lead_events` tables. It has no schema,
// so it can never change or delete your other tables.
import { Pool, type PoolClient } from 'pg';

const globalForDb = globalThis as unknown as { myalongsideDb?: Pool };

function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Add it in Vercel → Settings → Environment Variables.');
  }
  // A few connections per server instance is plenty; Neon's pooled address handles the rest.
  return new Pool({ connectionString, max: 3, idleTimeoutMillis: 10_000 });
}

export function db(): Pool {
  if (!globalForDb.myalongsideDb) globalForDb.myalongsideDb = createPool();
  return globalForDb.myalongsideDb;
}

/** Runs several statements so they all save, or none do. */
export async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
