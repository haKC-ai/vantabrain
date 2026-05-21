/**
 * PostgreSQL connection pool for VantaBrain v3.
 *
 * PG is OPTIONAL. If BRAIN_DB_URL is not set, all exports are no-ops and
 * callers must fall back to .md-only mode. Check `isAvailable()` before use.
 */
import pg from "pg";

const { Pool } = pg;

let pool = null;

if (process.env.BRAIN_DB_URL) {
  pool = new Pool({
    connectionString: process.env.BRAIN_DB_URL,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  pool.on("error", (err) => {
    process.stderr.write(`[db] unexpected pool error: ${err.message}\n`);
  });
}

/**
 * Returns true when BRAIN_DB_URL is set and the pool has been initialised.
 * All callers must check this before calling query() or getClient().
 */
export function isAvailable() {
  return pool !== null;
}

/**
 * Execute a parameterised query against the pool.
 * Only call after confirming isAvailable() === true.
 *
 * @param {string} text - SQL statement with $1…$n placeholders
 * @param {Array}  params - bound parameter values
 * @returns {Promise<pg.QueryResult>}
 */
export async function query(text, params) {
  if (!pool) throw new Error("PostgreSQL not configured (BRAIN_DB_URL not set)");
  return pool.query(text, params);
}

/**
 * Acquire a dedicated client from the pool for multi-statement transactions.
 * Caller is responsible for calling client.release() in a finally block.
 *
 * @returns {Promise<pg.PoolClient>}
 */
export async function getClient() {
  if (!pool) throw new Error("PostgreSQL not configured (BRAIN_DB_URL not set)");
  return pool.connect();
}

/**
 * Gracefully close the pool. Call during process shutdown only.
 */
export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export { pool };
