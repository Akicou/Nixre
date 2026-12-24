// Global instance search for the Ctrl+K command palette.
//
// Searches repositories, spaces, issues, pull requests, deployment services,
// and accounts in one fast round trip. Every query enforces the exact same
// visibility rules as lib/repoAccess.js (`canReadRepo`):
//   - blocked users receive empty results without touching other tables
//   - instance admins can read every space and repo
//   - anonymous visitors only see effectively public spaces and repos
//     (BOTH `r.is_public` AND parent `s.is_public` must be true)
//   - signed-in users also see spaces where they are a member
//   - user emails are NEVER selected or returned

import express from 'express';

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const MAX_QUERY_LEN = 120;

function viewer(req) {
  return req.auth?.user ?? null;
}

/** Escape SQL LIKE wildcards so literal `%` and `_` in user queries match literally. */
export function escapeLike(raw) {
  return String(raw || '').replace(/[\\%_]/g, ch => `\\${ch}`);
}

/** Build the WHERE fragment for readable repositories (`repos r JOIN spaces s ON s.uid = r.space_uid`). */
function readableReposClause(user, startIndex = 1) {
  if (!user) return { sql: '(r.is_public AND s.is_public)', params: [] };
  if (user.admin) return { sql: 'TRUE', params: [] };
  return {
    sql: `((r.is_public AND s.is_public) OR EXISTS (
      SELECT 1 FROM space_members m WHERE m.space_uid = r.space_uid AND m.user_uid = $${startIndex}
    ))`,
    params: [user.uid],
  };
}

/** Build the WHERE fragment for readable spaces (`spaces s`). */
function readableSpacesClause(user, startIndex = 1) {
  if (!user) return { sql: 's.is_public', params: [] };
  if (user.admin) return { sql: 'TRUE', params: [] };
  return {
    sql: `(s.is_public OR EXISTS (
      SELECT 1 FROM space_members m WHERE m.space_uid = s.uid AND m.user_uid = $${startIndex}
    ))`,
    params: [user.uid],
  };
}

function parseIssueOrPrNumber(q) {
  const m = /^#?(\d{1,9})$/.exec(q.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function emptyPayload(q) {
  return {
    query: q,
    repos: [],
    spaces: [],
    issues: [],
    pulls: [],
    deployments: [],
    users: [],
  };
}

export function searchRoutes(pool, authenticate) {
  const api = express.Router();
  const optionalAuth = authenticate(false);

  api.get('/search', optionalAuth, async (req, res) => {
    const user = viewer(req);
    const rawQ = typeof req.query.q === 'string' ? req.query.q : '';
    const q = rawQ.trim().slice(0, MAX_QUERY_LEN);
    const repoScope = typeof req.query.repo === 'string' ? req.query.repo.trim().slice(0, 200) : '';
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Number.parseInt(String(req.query.limit || ''), 10) || DEFAULT_LIMIT),
    );

    if (user?.blocked) {
      res.json(emptyPayload(q));
      return;
    }

    const like = `%${escapeLike(q)}%`;
    const prefix = `${escapeLike(q)}%`;
    const numeric = parseIssueOrPrNumber(q);

    // 1. Repositories
    const repoVis = readableReposClause(user, 1);
    const repoParams = [...repoVis.params];
    const repoWhere = [repoVis.sql];
    let repoOrder = 'r.updated DESC';

    if (q) {
      const pLike = `$${repoParams.length + 1}`;
      const pPrefix = `$${repoParams.length + 2}`;
      const pExact = `$${repoParams.length + 3}`;
      repoParams.push(like, prefix, q);
      repoWhere.push(
        `(r.uid ILIKE ${pLike} ESCAPE '\\' OR r.space_uid ILIKE ${pLike} ESCAPE '\\' OR (r.space_uid || '/' || r.uid) ILIKE ${pLike} ESCAPE '\\' OR r.description ILIKE ${pLike} ESCAPE '\\')`,
      );
      repoOrder = `
        CASE
          WHEN lower(r.space_uid || '/' || r.uid) = lower(${pExact}) OR lower(r.uid) = lower(${pExact}) THEN 0
          WHEN r.uid ILIKE ${pPrefix} ESCAPE '\\' THEN 1
          WHEN (r.space_uid || '/' || r.uid) ILIKE ${pPrefix} ESCAPE '\\' THEN 2
          ELSE 3
        END,
        stars DESC,
        r.updated DESC
      `;
    }
    const repoLimitParam = `$${repoParams.length + 1}`;
    repoParams.push(limit);

    // 2. Spaces
    const spaceVis = readableSpacesClause(user, 1);
    const spaceParams = [...spaceVis.params];
    const spaceWhere = [spaceVis.sql];
    let spaceOrder = 's.is_personal ASC, s.updated DESC';

    if (q) {
      const pLike = `$${spaceParams.length + 1}`;
      const pPrefix = `$${spaceParams.length + 2}`;
      const pExact = `$${spaceParams.length + 3}`;
      spaceParams.push(like, prefix, q);
      spaceWhere.push(
        `(s.uid ILIKE ${pLike} ESCAPE '\\' OR s.description ILIKE ${pLike} ESCAPE '\\')`,
      );
      spaceOrder = `
        CASE
          WHEN lower(s.uid) = lower(${pExact}) THEN 0
          WHEN s.uid ILIKE ${pPrefix} ESCAPE '\\' THEN 1
          ELSE 2
        END,
        s.updated DESC
      `;
    }
    const spaceLimitParam = `$${spaceParams.length + 1}`;
    spaceParams.push(limit);

    // 3. Issues (only from readable repos; boost current repo if scoped)
    const issueVis = readableReposClause(user, 1);
    const issueParams = [...issueVis.params];
    const issueWhere = [issueVis.sql];
    if (q) {
      const pLike = `$${issueParams.length + 1}`;
      issueParams.push(like);
      if (numeric !== null) {
        const pNum = `$${issueParams.length + 1}`;
        issueParams.push(numeric);
        issueWhere.push(
          `(i.number = ${pNum} OR i.title ILIKE ${pLike} ESCAPE '\\' OR i.body ILIKE ${pLike} ESCAPE '\\' OR i.labels::text ILIKE ${pLike} ESCAPE '\\')`,
        );
      } else {
        issueWhere.push(
          `(i.title ILIKE ${pLike} ESCAPE '\\' OR i.body ILIKE ${pLike} ESCAPE '\\' OR i.labels::text ILIKE ${pLike} ESCAPE '\\')`,
        );
      }
    } else {
      issueWhere.push(`i.state = 'open'`);
    }
    let issueOrder = `CASE WHEN i.state = 'open' THEN 0 ELSE 1 END, i.updated DESC`;
    if (repoScope) {
      const pScope = `$${issueParams.length + 1}`;
      issueParams.push(repoScope);
      issueOrder = `CASE WHEN (r.space_uid || '/' || r.uid) = ${pScope} THEN 0 ELSE 1 END, ${issueOrder}`;
    }
    const issueLimitParam = `$${issueParams.length + 1}`;
    issueParams.push(limit);

    // 4. Pull Requests (only from readable repos; boost current repo if scoped)
    const prVis = readableReposClause(user, 1);
    const prParams = [...prVis.params];
    const prWhere = [prVis.sql];
    if (q) {
      const pLike = `$${prParams.length + 1}`;
      prParams.push(like);
      if (numeric !== null) {
        const pNum = `$${prParams.length + 1}`;
        prParams.push(numeric);
        prWhere.push(
          `(p.number = ${pNum} OR p.title ILIKE ${pLike} ESCAPE '\\' OR p.description ILIKE ${pLike} ESCAPE '\\' OR p.source_branch ILIKE ${pLike} ESCAPE '\\' OR p.target_branch ILIKE ${pLike} ESCAPE '\\')`,
        );
      } else {
        prWhere.push(
          `(p.title ILIKE ${pLike} ESCAPE '\\' OR p.description ILIKE ${pLike} ESCAPE '\\' OR p.source_branch ILIKE ${pLike} ESCAPE '\\' OR p.target_branch ILIKE ${pLike} ESCAPE '\\')`,
        );
      }
    } else {
      prWhere.push(`p.state = 'open'`);
    }
    let prOrder = `CASE WHEN p.state = 'open' THEN 0 ELSE 1 END, p.updated DESC`;
    if (repoScope) {
      const pScope = `$${prParams.length + 1}`;
      prParams.push(repoScope);
      prOrder = `CASE WHEN (r.space_uid || '/' || r.uid) = ${pScope} THEN 0 ELSE 1 END, ${prOrder}`;
    }
    const prLimitParam = `$${prParams.length + 1}`;
    prParams.push(limit);

    // 5. Deployment services (only from readable repos)
    const depVis = readableReposClause(user, 1);
    const depParams = [...depVis.params];
    const depWhere = [depVis.sql];
    if (q) {
      const pLike = `$${depParams.length + 1}`;
      depParams.push(like);
      depWhere.push(
        `(d.name ILIKE ${pLike} ESCAPE '\\' OR d.branch ILIKE ${pLike} ESCAPE '\\' OR (r.space_uid || '/' || r.uid) ILIKE ${pLike} ESCAPE '\\' OR EXISTS (SELECT 1 FROM deploy_domains dd WHERE dd.service_id = d.id AND dd.domain ILIKE ${pLike} ESCAPE '\\'))`,
      );
    }
    let depOrder = `CASE WHEN d.status = 'running' THEN 0 WHEN d.status = 'deploying' THEN 1 ELSE 2 END, d.updated DESC`;
    if (repoScope) {
      const pScope = `$${depParams.length + 1}`;
      depParams.push(repoScope);
      depOrder = `CASE WHEN (r.space_uid || '/' || r.uid) = ${pScope} THEN 0 ELSE 1 END, ${depOrder}`;
    }
    const depLimitParam = `$${depParams.length + 1}`;
    depParams.push(limit);

    // 6. Users (public profiles or any non-blocked account for signed-in viewers; never expose email)
    const userParams = [];
    const userWhere = ['NOT u.blocked'];
    if (!user) {
      userWhere.push(
        `EXISTS (SELECT 1 FROM spaces ps WHERE ps.uid = u.uid AND ps.is_personal = TRUE AND ps.is_public = TRUE)`,
      );
    }
    let userOrder = 'u.updated DESC';
    if (q) {
      const pLike = `$${userParams.length + 1}`;
      const pPrefix = `$${userParams.length + 2}`;
      const pExact = `$${userParams.length + 3}`;
      userParams.push(like, prefix, q);
      userWhere.push(
        `(u.uid ILIKE ${pLike} ESCAPE '\\' OR u.display_name ILIKE ${pLike} ESCAPE '\\')`,
      );
      userOrder = `
        CASE
          WHEN lower(u.uid) = lower(${pExact}) THEN 0
          WHEN u.uid ILIKE ${pPrefix} ESCAPE '\\' THEN 1
          ELSE 2
        END,
        u.uid ASC
      `;
    }
    const userLimitParam = `$${userParams.length + 1}`;
    userParams.push(limit);

    const [repoRes, spaceRes, issueRes, prRes, depRes, userRes] = await Promise.all([
      pool.query(
        `SELECT r.id, r.space_uid, r.uid, r.description, r.is_public, r.default_branch, r.updated,
                (SELECT count(*)::int FROM repo_stars st WHERE st.repo_id = r.id) AS stars,
                (SELECT count(*)::int FROM pull_requests pr WHERE pr.repo_id = r.id AND pr.state = 'open') AS num_open_pulls
           FROM repos r
           JOIN spaces s ON s.uid = r.space_uid
          WHERE ${repoWhere.join(' AND ')}
          ORDER BY ${repoOrder}
          LIMIT ${repoLimitParam}`,
        repoParams,
      ),
      pool.query(
        `SELECT s.uid, s.description, s.is_public, s.is_personal, s.updated,
                (s.avatar_data IS NOT NULL) AS has_space_avatar,
                (u.avatar_data IS NOT NULL) AS has_user_avatar
           FROM spaces s
           LEFT JOIN users u ON s.is_personal = TRUE AND u.uid = s.uid
          WHERE ${spaceWhere.join(' AND ')}
          ORDER BY ${spaceOrder}
          LIMIT ${spaceLimitParam}`,
        spaceParams,
      ),
      pool.query(
        `SELECT i.number, i.title, i.body, i.state, i.labels, i.source, i.author_uid, i.updated,
                r.space_uid, r.uid AS repo_uid
           FROM issues i
           JOIN repos r ON r.id = i.repo_id
           JOIN spaces s ON s.uid = r.space_uid
          WHERE ${issueWhere.join(' AND ')}
          ORDER BY ${issueOrder}
          LIMIT ${issueLimitParam}`,
        issueParams,
      ),
      pool.query(
        `SELECT p.number, p.title, p.description, p.state, p.is_draft,
                p.source_branch, p.target_branch, p.author_uid, p.updated,
                r.space_uid, r.uid AS repo_uid
           FROM pull_requests p
           JOIN repos r ON r.id = p.repo_id
           JOIN spaces s ON s.uid = r.space_uid
          WHERE ${prWhere.join(' AND ')}
          ORDER BY ${prOrder}
          LIMIT ${prLimitParam}`,
        prParams,
      ),
      pool.query(
        `SELECT d.id, d.name, d.branch, d.status, d.desired_state, d.container_port, d.updated,
                r.space_uid, r.uid AS repo_uid,
                COALESCE(
                  (SELECT array_agg(dd.domain ORDER BY dd.domain) FROM deploy_domains dd WHERE dd.service_id = d.id),
                  ARRAY[]::text[]
                ) AS domains
           FROM deploy_services d
           JOIN repos r ON r.id = d.repo_id
           JOIN spaces s ON s.uid = r.space_uid
          WHERE ${depWhere.join(' AND ')}
          ORDER BY ${depOrder}
          LIMIT ${depLimitParam}`,
        depParams,
      ),
      pool.query(
        `SELECT u.uid, u.display_name, (u.avatar_data IS NOT NULL) AS has_avatar
           FROM users u
          WHERE ${userWhere.join(' AND ')}
          ORDER BY ${userOrder}
          LIMIT ${userLimitParam}`,
        userParams,
      ),
    ]);

    res.json({
      query: q,
      repos: repoRes.rows.map(r => ({
        id: Number(r.id),
        space_uid: r.space_uid,
        uid: r.uid,
        path: `${r.space_uid}/${r.uid}`,
        description: r.description || '',
        is_public: Boolean(r.is_public),
        default_branch: r.default_branch || 'main',
        stars: Number(r.stars ?? 0),
        num_open_pulls: Number(r.num_open_pulls ?? 0),
        updated: Number(r.updated || 0),
      })),
      spaces: spaceRes.rows.map(s => ({
        uid: s.uid,
        description: s.description || '',
        is_public: Boolean(s.is_public),
        is_personal: Boolean(s.is_personal),
        avatar_url: s.is_personal
          ? (s.has_user_avatar ? `/api/v1/avatars/user/${s.uid}` : '')
          : (s.has_space_avatar ? `/api/v1/avatars/space/${s.uid}` : ''),
        updated: Number(s.updated || 0),
      })),
      issues: issueRes.rows.map(i => ({
        number: Number(i.number),
        repo_path: `${i.space_uid}/${i.repo_uid}`,
        title: i.title,
        snippet: String(i.body || '').slice(0, 220),
        state: i.state,
        labels: Array.isArray(i.labels) ? i.labels : [],
        source: i.source || 'user',
        author_uid: i.author_uid,
        updated: Number(i.updated || 0),
      })),
      pulls: prRes.rows.map(p => ({
        number: Number(p.number),
        repo_path: `${p.space_uid}/${p.repo_uid}`,
        title: p.title,
        snippet: String(p.description || '').slice(0, 220),
        state: p.state,
        is_draft: Boolean(p.is_draft),
        source_branch: p.source_branch,
        target_branch: p.target_branch,
        author_uid: p.author_uid,
        updated: Number(p.updated || 0),
      })),
      deployments: depRes.rows.map(d => ({
        id: Number(d.id),
        name: d.name,
        repo_path: `${d.space_uid}/${d.repo_uid}`,
        branch: d.branch,
        status: d.status,
        desired_state: d.desired_state,
        container_port: Number(d.container_port),
        domains: Array.isArray(d.domains) ? d.domains : [],
        updated: Number(d.updated || 0),
      })),
      users: userRes.rows.map(u => ({
        uid: u.uid,
        display_name: u.display_name || u.uid,
        avatar_url: u.has_avatar ? `/api/v1/avatars/user/${u.uid}` : '',
      })),
    });
  });

  return api;
}
