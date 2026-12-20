// Auth primitives: argon2id password hashing, token generation, and
// session / personal-access-token resolution for the auth middleware.

import crypto from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

// --- password hashing ---------------------------------------------------------

export async function hashPassword(password) {
  return hash(password);
}

export async function verifyPassword(hashValue, password) {
  try {
    return await verify(hashValue, password);
  } catch {
    return false;
  }
}

// --- tokens ---------------------------------------------------------------------

// Sessions: opaque bearer `nxs_<secret>`. Only sha256(secret) is stored, in
// `sessions.token_hash`; the row's `id` is a separate opaque identifier so the
// token itself is never persisted. A database read therefore yields no usable
// credential — the same guarantee PATs always had.
//
// PATs: `nxp_<id>_<secret>` with only sha256(secret) stored.

export function newSessionToken() {
  return `nxs_${crypto.randomBytes(32).toString('base64url')}`;
}

/** Opaque row id for a session — never the token, never derived from it. */
export function newSessionId() {
  return crypto.randomBytes(16).toString('base64url');
}

export function newPatSecret() {
  return crypto.randomBytes(24).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Constant-time string comparison.
 *
 * Plain `===` (and `!==`) leaks how many leading bytes matched through timing,
 * which matters for anything secret-shaped: internal tokens, hashed lookups,
 * verification challenges. Compares over the sha256 digests of both sides so
 * length is also normalised away.
 */
export function timingSafeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// --- AI sandbox API token ------------------------------------------------------
//
// Every assistant sandbox gets a short-lived PAT with this scope so the
// preinstalled `nixre` CLI works out of the box. The agent reads untrusted
// input (repo files, issues, web pages), so the token is deliberately weaker
// than a normal PAT: an allowlist of forge routes, never admin, and nothing
// that touches credentials, account settings, the AI routes (no recursive
// agents) or secret values.
export const AGENT_API_SCOPE = 'agent_api';

const AGENT_API_READ = [
  /^\/user$/,
  /^\/user\/memberships$/,
  /^\/users\/[^/]+(\/(contributions|goals))?$/,
  /^\/activity$/,
  /^\/avatars\//,
  /^\/deployments\/overview$/,
];
const AGENT_API_FORGE = /^\/(spaces|repos)(\/|$)/;
// Inside the forge allowlist, the agent still may not (Express routes are
// case-insensitive, so these are too; trailing slashes are stripped first):
//   - read encrypted deployment env values (they stay write-only for it),
//   - add/change/remove space members (a prompt injection could invite an outsider),
//   - create/delete webhooks (a persistent exfiltration hook outliving the sandbox),
//   - delete a repo, or PATCH space/repo settings (visibility: private -> public).
// Patterns use `.+` rather than `[^/]+` because the path is percent-decoded
// first: a param holding %2F becomes extra segments here but still routes to
// the same handler in Express. Over-matching only ever denies.
const AGENT_API_DENY = [
  { methods: null, re: /\/env\/.+\/reveal$/i },
  { methods: ['POST', 'PUT', 'PATCH', 'DELETE'], re: /^\/spaces\/.+\/members(\/|$)/i },
  { methods: ['POST', 'PUT', 'PATCH', 'DELETE'], re: /^\/repos\/.+\/\+\/webhooks(\/|$)/i },
  { methods: ['DELETE', 'PATCH', 'PUT'], re: /^\/repos\/.+\/\+$/i },
  { methods: ['DELETE', 'PATCH', 'PUT'], re: /^\/spaces\/[^/]+$/i },
];

// `path` is relative to /api/v1 (or /api/sync/v1), query string excluded.
export function agentApiAllowed(method, path) {
  let p;
  try { p = decodeURIComponent(String(path || '')); } catch { return false; }
  p = p.replace(/\/{2,}/g, '/');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  if (p.split('/').some(seg => seg === '..' || seg === '.')) return false;
  const m = String(method || '').toUpperCase();
  if (AGENT_API_DENY.some(d => (!d.methods || d.methods.includes(m)) && d.re.test(p))) return false;
  if (AGENT_API_FORGE.test(p)) return true;
  if (m === 'GET' || m === 'HEAD') return AGENT_API_READ.some(re => re.test(p));
  return false;
}

// --- validation --------------------------------------------------------------

// Resolves an Authorization: Bearer token to { user, kind: 'session' | 'pat' }.
// Returns null when the token is unknown/expired or the user is blocked.
export async function resolveBearer(pool, token, { allowScope = null } = {}) {
  if (!token || typeof token !== 'string') return null;

  // Both lookups are by hash, so a token is never compared against a stored
  // plaintext value and a DB dump grants no usable credentials.
  const tokenHash = sha256(token);

  // Sessions: matched on token_hash, never on the token itself.
  const session = await pool.query(
    `SELECT s.id, s.expires, u.* FROM sessions s
     JOIN users u ON u.uid = s.user_uid
     WHERE s.token_hash = $1`,
    [tokenHash],
  );
  if (session.rows.length > 0) {
    const row = session.rows[0];
    if (row.blocked) return null;
    if (Number(row.expires) < Date.now()) {
      await pool.query('DELETE FROM sessions WHERE id = $1', [row.id]);
      return null;
    }
    return { kind: 'session', user: rowToUser(row), sessionId: row.id };
  }

  // PATs: nxp_<identifier>_<secret>; identifier may contain no underscores
  // (enforced at creation), so split from the right is safe. The whole token
  // is hashed, so the identifier is not needed to look the row up.
  const pat = await pool.query(
    `SELECT t.*, u.* FROM tokens t
     JOIN users u ON u.uid = t.user_uid
     WHERE t.secret_hash = $1`,
    [tokenHash],
  );
  if (pat.rows.length > 0) {
    const row = pat.rows[0];
    if (row.blocked) return null;
    if (Number(row.expires_at) < Date.now()) return null;
    // Scoped tokens (e.g. git_push:<space>/<repo> minted for AI sandboxes)
    // are rejected on all API routes unless the caller explicitly allows that scope.
    // The one exception is the AI sandbox's own API token (AGENT_API_SCOPE):
    // it is accepted on ordinary API routes, but only as a de-privileged
    // caller — admin is forced off and agentApiAllowed() fences the routes.
    if (row.scope === AGENT_API_SCOPE && allowScope === null) {
      return { kind: 'pat', scope: AGENT_API_SCOPE, user: { ...rowToUser(row), admin: false } };
    }
    if (row.scope && row.scope !== allowScope) return null;
    return { kind: 'pat', user: rowToUser(row) };
  }

  return null;
}

export function rowToUser(row) {
  return {
    uid: row.uid,
    email: row.email,
    display_name: row.display_name,
    admin: Boolean(row.admin),
    blocked: Boolean(row.blocked),
    avatar_url: row.avatar_data ? `/api/v1/avatars/user/${row.uid}` : '',
    socials: Array.isArray(row.socials) ? row.socials : [],
    created: Number(row.created),
    updated: Number(row.updated),
  };
}
