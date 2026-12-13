// Pull request routes — phase 3, the last Gitness API dependency.
// Wire shapes match the UI (PullRequest interface, base64 patches).

import express from 'express';
import { aheadBehind, commitsAhead, diffRefs, mergeBranches, branchExists } from '../git/repo.js';
import { loadReadableRepo } from '../lib/repoAccess.js';
import { mergeBlockReason } from '../lib/commitStatus.js';
import { resolveRef } from '../lib/deployDrivers.js';

// Run pull_request workflows in the background; a PR action never waits on CI.
function kickActions(space, repo, pr, action, actor) {
  void import('../lib/actionsRuntime.js')
    .then(({ actionsEngine }) => actionsEngine.onPullRequest({ space, repo, pr, action, actor }))
    .catch(err => console.error('actions pull_request fanout failed:', err.message));
}

function now() {
  return Date.now();
}

// Author emails are only shown to signed-in viewers; guests on a public repo
// get the uid and display name.
async function rowToPr(pool, row, { showEmail = true } = {}) {
  let author = { uid: row.author_uid, display_name: row.author_uid, email: '' };
  let mergedBy;
  const uids = [row.author_uid, row.merged_by_uid].filter(Boolean);
  if (uids.length > 0) {
    const { rows } = await pool.query(
      'SELECT uid, display_name, email FROM users WHERE uid = ANY($1)',
      [uids],
    );
    const byUid = Object.fromEntries(rows.map(u => [u.uid, u]));
    const a = byUid[row.author_uid];
    if (a) author = { uid: a.uid, display_name: a.display_name, email: showEmail ? a.email : '' };
    const m = byUid[row.merged_by_uid];
    if (m) mergedBy = { uid: m.uid, display_name: m.display_name };
  }
  return {
    number: Number(row.number),
    title: row.title,
    description: row.description || '',
    state: row.state,
    is_draft: Boolean(row.is_draft),
    source_branch: row.source_branch,
    target_branch: row.target_branch,
    author,
    created: Number(row.created),
    updated: Number(row.updated),
    merged: row.merged == null ? undefined : Number(row.merged),
    merged_by: mergedBy,
  };
}

export function pullRequestRoutes(pool, authenticate) {
  const api = express.Router();
  const auth = authenticate(true);
  // Public reads: guests may list and view PRs on public repos.
  const optionalAuth = authenticate(false);

  // All PR operations require visibility; mutations additionally check write access.
  async function loadRepo(req, res) {
    const { repo, error } = await loadReadableRepo(
      pool, req.params.space, req.params.repo, req.auth?.user ?? null,
    );
    if (error) {
      res.status(error.status).json({ message: error.message });
      return null;
    }
    return repo;
  }

  async function canWrite(pool, spaceUid, user) {
    if (!user) return false;
    if (user.admin) return true;
    const { rows } = await pool.query(
      'SELECT 1 FROM space_members WHERE space_uid = $1 AND user_uid = $2',
      [spaceUid, user.uid],
    );
    return rows.length > 0;
  }

  // GET /repos/{space}/{repo}/+/pullreq?state=
  api.get('/repos/:space/:repo/\\+/pullreq', optionalAuth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    const state = ['open', 'merged', 'closed'].includes(String(req.query.state))
      ? String(req.query.state)
      : 'open';
    const page = Math.max(1, Math.min(10_000, Math.trunc(Number(req.query.page)) || 1));
    const limit = Math.max(1, Math.min(100, Math.trunc(Number(req.query.limit)) || 50));
    const offset = (page - 1) * limit;
    const { rows } = await pool.query(
      'SELECT * FROM pull_requests WHERE repo_id = $1 AND state = $2 ORDER BY created DESC LIMIT $3 OFFSET $4',
      [repo.id, state, limit, offset],
    );
    const prs = await Promise.all(rows.map(r => rowToPr(pool, r, { showEmail: Boolean(req.auth?.user) })));
    res.json(prs);
  });

  // POST /repos/{space}/{repo}/+/pullreq
  api.post('/repos/:space/:repo/\\+/pullreq', auth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    if (!(await canWrite(pool, repo.space_uid, req.auth.user))) {
      res.status(403).json({ message: 'No write access' });
      return;
    }
    const title = String(req.body?.title || '').trim();
    const description = String(req.body?.description || '');
    const sourceBranch = String(req.body?.source_branch || '');
    const targetBranch = String(req.body?.target_branch || repo.default_branch);
    if (!title || !sourceBranch) {
      res.status(400).json({ message: 'title and source_branch are required' });
      return;
    }
    if (sourceBranch === targetBranch) {
      res.status(400).json({ message: 'Source and target branches must differ' });
      return;
    }
    if (!(await branchExists(repo.space_uid, repo.uid, sourceBranch))) {
      res.status(400).json({ message: `Source branch '${sourceBranch}' not found` });
      return;
    }
    if (!(await branchExists(repo.space_uid, repo.uid, targetBranch))) {
      res.status(400).json({ message: `Target branch '${targetBranch}' not found` });
      return;
    }

    const dup = await pool.query(
      `SELECT id FROM pull_requests WHERE repo_id = $1 AND source_branch = $2
       AND target_branch = $3 AND state = 'open'`,
      [repo.id, sourceBranch, targetBranch],
    );
    if (dup.rows.length > 0) {
      res.status(409).json({ message: 'An open pull request already exists for these branches' });
      return;
    }

    const ts = now();
    const next = await pool.query(
      'SELECT coalesce(max(number), 0) + 1 AS n FROM pull_requests WHERE repo_id = $1',
      [repo.id],
    );
    const number = next.rows[0].n;
    const { rows } = await pool.query(
      `INSERT INTO pull_requests (repo_id, number, title, description, source_branch, target_branch, state, author_uid, created, updated)
       VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8, $8) RETURNING *`,
      [repo.id, number, title, description, sourceBranch, targetBranch, req.auth.user.uid, ts],
    );
    await pool.query('UPDATE repos SET updated = $2 WHERE id = $1', [repo.id, ts]);
    const pr = await rowToPr(pool, rows[0]);
    kickActions(repo.space_uid, repo.uid, rows[0], 'opened', req.auth.user.uid);
    // pull_request webhook event
    import('../lib/webhooks.js').then(({ fireWebhooks }) =>
      fireWebhooks(pool, repo.space_uid, repo.uid, {
        type: 'pull_request',
        action: 'opened',
        number: pr.number,
        title: pr.title,
        source_branch: sourceBranch,
        target_branch: targetBranch,
        author: req.auth.user.uid,
      }),
    ).catch(() => {});
    res.status(201).json(pr);
  });

  // GET /repos/{space}/{repo}/+/pullreq/{n}
  api.get('/repos/:space/:repo/\\+/pullreq/:number', optionalAuth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    const { rows } = await pool.query(
      'SELECT * FROM pull_requests WHERE repo_id = $1 AND number = $2',
      [repo.id, Number(req.params.number)],
    );
    if (rows.length === 0) {
      res.status(404).json({ message: 'Pull request not found' });
      return;
    }
    const pr = await rowToPr(pool, rows[0], { showEmail: Boolean(req.auth?.user) });
    // Divergence of the PR. ahead = commits on the source branch the target
    // lacks; behind = commits on the target the source lacks (i.e. how stale
    // the branch is). Only meaningful while the branches still exist.
    const { ahead, behind } = await aheadBehind(
      repo.space_uid, repo.uid, pr.source_branch, pr.target_branch,
    );
    res.json({ ...pr, ahead, behind });
  });

  // GET /repos/{space}/{repo}/+/pullreq/{n}/diff?include_patch=true
  api.get('/repos/:space/:repo/\\+/pullreq/:number/diff', optionalAuth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    const { rows } = await pool.query(
      'SELECT * FROM pull_requests WHERE repo_id = $1 AND number = $2',
      [repo.id, Number(req.params.number)],
    );
    const pr = rows[0];
    if (!pr) {
      res.status(404).json({ message: 'Pull request not found' });
      return;
    }
    try {
      const files = await diffRefs(repo.space_uid, repo.uid, pr.target_branch, pr.source_branch);
      res.json(
        files.map(f => ({
          ...f,
          // The UI decodes base64 patches (ui/src/lib/diff.ts).
          patch: Buffer.from(f.patch, 'utf8').toString('base64'),
        })),
      );
    } catch (err) {
      console.error('diff failed:', err.message);
      res.json([]);
    }
  });

  // GET /repos/{space}/{repo}/+/compare?base=&head= — branch diff without a
  // PR (used by the assistant description generator).
  api.get('/repos/:space/:repo/\\+/compare', optionalAuth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    const base = String(req.query.base || '');
    const head = String(req.query.head || '');
    if (!base || !head) {
      res.status(400).json({ message: 'base and head are required' });
      return;
    }
    try {
      const files = await diffRefs(repo.space_uid, repo.uid, base, head);
      res.json(
        files.map(f => ({
          ...f,
          patch: Buffer.from(f.patch, 'utf8').toString('base64'),
        })),
      );
    } catch (err) {
      console.error('compare failed:', err.message);
      res.json([]);
    }
  });

  // GET /repos/{space}/{repo}/+/pullreq/{n}/commits — the commits still to
  // land, recomputed against the target's current head on every request. A PR
  // that was partly merged already reports only what is left.
  api.get('/repos/:space/:repo/\\+/pullreq/:number/commits', optionalAuth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    const { rows } = await pool.query(
      'SELECT * FROM pull_requests WHERE repo_id = $1 AND number = $2',
      [repo.id, Number(req.params.number)],
    );
    const pr = rows[0];
    if (!pr) {
      res.status(404).json({ message: 'Pull request not found' });
      return;
    }
    try {
      res.json(await commitsAhead(repo.space_uid, repo.uid, pr.target_branch, pr.source_branch));
    } catch (err) {
      console.error('pr commits failed:', err.message);
      res.json([]);
    }
  });

  // GET /repos/{space}/{repo}/+/compare/commits?base=&head= — commits in `head`
  // that `base` does not have yet (used by the description generator).
  api.get('/repos/:space/:repo/\\+/compare/commits', optionalAuth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    const base = String(req.query.base || '');
    const head = String(req.query.head || '');
    if (!base || !head) {
      res.status(400).json({ message: 'base and head are required' });
      return;
    }
    try {
      res.json(await commitsAhead(repo.space_uid, repo.uid, base, head));
    } catch (err) {
      console.error('compare commits failed:', err.message);
      res.json([]);
    }
  });

  // POST /repos/{space}/{repo}/+/pullreq/{n}/merge {method}
  api.post('/repos/:space/:repo/\\+/pullreq/:number/merge', auth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    if (!(await canWrite(pool, repo.space_uid, req.auth.user))) {
      res.status(403).json({ message: 'No write access' });
      return;
    }
    const { rows } = await pool.query(
      'SELECT * FROM pull_requests WHERE repo_id = $1 AND number = $2',
      [repo.id, Number(req.params.number)],
    );
    const pr = rows[0];
    if (!pr) {
      res.status(404).json({ message: 'Pull request not found' });
      return;
    }
    if (pr.state !== 'open') {
      res.status(409).json({ message: `Pull request is already ${pr.state}` });
      return;
    }
    // Branch protection: with "require passing checks" on, every commit
    // status on the PR head must be green (and at least one must exist).
    // Fail closed if the head SHA cannot be resolved.
    if (repo.require_checks) {
      let headSha = null;
      try {
        ({ sha: headSha } = await resolveRef(repo.space_uid, repo.uid, `refs/heads/${pr.source_branch}`));
      } catch {
        res.status(409).json({
          message: `Could not verify required checks for '${pr.source_branch}'`,
          code: 'checks_required',
        });
        return;
      }
      const { rows: statuses } = await pool.query(
        'SELECT context, state FROM commit_statuses WHERE repo_id = $1 AND sha = $2',
        [repo.id, headSha],
      );
      const reason = mergeBlockReason(statuses);
      if (reason) {
        res.status(409).json({ message: reason, code: 'checks_required' });
        return;
      }
    }
    const method = ['merge', 'squash'].includes(String(req.body?.method))
      ? String(req.body?.method)
      : 'merge';

    try {
      await mergeBranches(repo.space_uid, repo.uid, pr.target_branch, pr.source_branch, method, {
        authorName: req.auth.user.display_name || req.auth.user.uid,
        authorEmail: req.auth.user.email,
      });
    } catch (err) {
      console.error('merge failed:', err.message);
      // Distinct causes get distinct answers: a real conflict is the user's
      // problem to resolve, a missing branch or a push race is not, and both
      // used to be reported as "branches diverged irreconcilably".
      const status = err.code === 'merge_conflict' ? 409 : err.code === 'missing_branch' ? 400 : 422;
      res.status(status).json({
        message: err.code === 'merge_conflict'
          ? `${err.message}. Rebase or merge '${pr.target_branch}' into '${pr.source_branch}' and resolve the conflicts first.`
          : err.message,
        code: err.code || 'merge_failed',
      });
      return;
    }

    const ts = now();
    const { rows: updated } = await pool.query(
      `UPDATE pull_requests SET state = 'merged', merged = $2, merged_by_uid = $3, updated = $2
       WHERE id = $1 AND state = 'open' RETURNING *`,
      [pr.id, ts, req.auth.user.uid],
    );
    if (updated.length === 0) {
      res.status(409).json({ message: 'Pull request was already merged or closed' });
      return;
    }
    await pool.query('UPDATE repos SET updated = $2 WHERE id = $1', [repo.id, ts]);
    const merged = await rowToPr(pool, updated[0]);
    // pull_request webhook event
    import('../lib/webhooks.js').then(({ fireWebhooks }) =>
      fireWebhooks(pool, repo.space_uid, repo.uid, {
        type: 'pull_request',
        action: 'merged',
        number: merged.number,
        title: merged.title,
        source_branch: pr.source_branch,
        target_branch: pr.target_branch,
        author: pr.author_uid,
        merged_by: req.auth.user.uid,
      }),
    ).catch(() => {});
    res.json(merged);
  });

  // POST /repos/{space}/{repo}/+/pullreq/{n}/state {state: closed|open}
  api.post('/repos/:space/:repo/\\+/pullreq/:number/state', auth, async (req, res) => {
    const repo = await loadRepo(req, res);
    if (!repo) return;
    if (!(await canWrite(pool, repo.space_uid, req.auth.user))) {
      res.status(403).json({ message: 'No write access' });
      return;
    }
    const state = String(req.body?.state);
    if (!['open', 'closed'].includes(state)) {
      res.status(400).json({ message: 'state must be open or closed' });
      return;
    }
    const { rows } = await pool.query(
      // A merged PR is final; only open <-> closed may change.
      "UPDATE pull_requests SET state = $3, updated = $4 WHERE repo_id = $1 AND number = $2 AND state <> $3 AND state <> 'merged' RETURNING *",
      [repo.id, Number(req.params.number), state, now()],
    );
    if (rows.length === 0) {
      res.status(404).json({ message: 'Pull request not found, merged, or already in that state' });
      return;
    }
    if (state === 'open') kickActions(repo.space_uid, repo.uid, rows[0], 'reopened', req.auth.user.uid);
    res.json(await rowToPr(pool, rows[0]));
  });

  return api;
}

// Open-PR count for repo listings (wired into forge.js rowToRepo).
export async function openPrCounts(pool, repoIds) {
  if (repoIds.length === 0) return new Map();
  const { rows } = await pool.query(
    `SELECT repo_id, count(*)::int AS n FROM pull_requests
     WHERE repo_id = ANY($1) AND state = 'open' GROUP BY repo_id`,
    [repoIds],
  );
  return new Map(rows.map(r => [Number(r.repo_id), r.n]));
}
