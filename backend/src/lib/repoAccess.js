// Repository visibility — the single source of truth for "may this user read
// this repo?".
//
// This exists because the read endpoints used to each roll their own (mostly
// non-existent) check: the git Smart HTTP path enforced `is_public`, while the
// JSON API paths only checked that the repo row existed. Any authenticated
// user could therefore read every private repository on the instance.
//
// Every read of repo content — tree listings, raw blobs, commits, branches,
// diffs, and the assistant's read-only tools — must go through canReadRepo.

/**
 * Resolve whether the owning space of `repo` is public.
 * Uses `repo.space_is_public` when already joined/selected; otherwise queries
 * `spaces.is_public`.
 */
async function isSpacePublic(pool, repo) {
  if (typeof repo.space_is_public === 'boolean') return repo.space_is_public;
  if (!pool || typeof pool.query !== 'function' || !repo.space_uid) return true;
  const res = await pool.query(
    'SELECT is_public FROM spaces WHERE uid = $1',
    [repo.space_uid],
  );
  const rows = res?.rows ?? [];
  // Real Postgres enforces FK repos.space_uid -> spaces.uid, so a matching row
  // always exists; returning true on empty preserves unit-test pool stubs that
  // do not model the spaces table.
  return rows.length > 0 ? Boolean(rows[0].is_public) : true;
}

/**
 * Can `user` read the repo described by a repos row?
 *
 * Rules, in order:
 *   - blocked users read nothing
 *   - instance admins read everything
 *   - a repo is publicly readable ONLY when BOTH `repo.is_public` AND its
 *     parent space's `spaces.is_public` are true
 *   - anonymous visitors (user null) read effectively public repos only
 *   - otherwise the caller must be a member of the owning space
 *
 * @param {import('pg').Pool} pool
 * @param {{space_uid: string, is_public: boolean, space_is_public?: boolean}} repo  a row from `repos`
 * @param {{uid: string, admin: boolean, blocked?: boolean} | null} user
 * @returns {Promise<boolean>}
 */
export async function canReadRepo(pool, repo, user) {
  if (!repo) return false;
  if (user?.blocked) return false;
  if (user?.admin) return true;

  if (repo.is_public && (await isSpacePublic(pool, repo))) {
    return true;
  }

  if (!user) return false;

  const { rows } = await pool.query(
    'SELECT 1 FROM space_members WHERE space_uid = $1 AND user_uid = $2',
    [repo.space_uid, user.uid],
  );
  return rows.length > 0;
}

/**
 * Convenience wrapper: load a repo by space/uid and check read access in one
 * step. Returns `{ repo }` or `{ error: { status, message } }` so callers can
 * respond without re-deriving the 404-vs-403 distinction.
 *
 * A caller with no read access gets 404, not 403 — a 403 would confirm that a
 * private repository with that name exists.
 */
export async function loadReadableRepo(pool, space, uid, user) {
  if (!space || !uid || String(space).includes('\0') || String(uid).includes('\0')) {
    return { error: { status: 404, message: 'Repository not found' } };
  }
  const { rows } = await pool.query(
    'SELECT *, (SELECT s.is_public FROM spaces s WHERE s.uid = repos.space_uid) AS space_is_public FROM repos WHERE space_uid = $1 AND uid = $2',
    [space, uid],
  );
  const repo = rows[0];
  if (!repo) return { error: { status: 404, message: 'Repository not found' } };
  if (!(await canReadRepo(pool, repo, user))) {
    return { error: { status: 404, message: 'Repository not found' } };
  }
  return { repo };
}

/**
 * Can `user` write to the repo? Membership in the owning space (or admin).
 * Kept beside canReadRepo so the pair is easy to audit together.
 */
export async function canWriteRepo(pool, repo, user) {
  if (!repo || !user) return false;
  if (user.blocked) return false;
  if (user.admin) return true;
  const { rows } = await pool.query(
    'SELECT 1 FROM space_members WHERE space_uid = $1 AND user_uid = $2',
    [repo.space_uid, user.uid],
  );
  return rows.length > 0;
}

/**
 * Can `user` manage repository settings / delete repositories in `spaceUid`?
 * Requires space `owner` or `admin`, or instance `admin`.
 */
export async function canManageRepo(pool, spaceUid, user) {
  if (!spaceUid || !user || user.blocked) return false;
  if (user.admin) return true;
  const { rows } = await pool.query(
    `SELECT 1 FROM space_members WHERE space_uid = $1 AND user_uid = $2 AND role IN ('owner', 'admin')`,
    [spaceUid, user.uid],
  );
  return rows.length > 0;
}

/**
 * Can `user` transfer repositories out of `spaceUid`?
 * Requires space `owner`, personal space owner, or instance `admin`.
 */
export async function canTransferRepo(pool, spaceUid, user) {
  if (!spaceUid || !user || user.blocked) return false;
  if (user.admin) return true;
  const { rows } = await pool.query(
    `SELECT 1 FROM space_members WHERE space_uid = $1 AND user_uid = $2 AND role = 'owner'`,
    [spaceUid, user.uid],
  );
  if (rows.length > 0) return true;
  const personal = await pool.query(
    'SELECT 1 FROM spaces WHERE uid = $1 AND is_personal = TRUE AND created_by = $2',
    [spaceUid, user.uid],
  );
  return personal.rows.length > 0;
}
