// Shared pg pool — one pool per process, used by the server and libs that
// need direct DB access (e.g. the agent sandbox mints short-lived PATs).

import pg from 'pg';

export const pool = new pg.Pool({
  // Explicit URLs remain supported for external installations. Compose uses
  // standard PG* variables so passwords need no URI escaping.
  ...(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {}),
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
});

// Idle client disconnects (e.g. Postgres restart or transient network blip)
// must not emit an unhandled 'error' event that crashes nixre-core.
pool.on('error', err => {
  console.error('[db] idle client error:', err?.message || err);
});
