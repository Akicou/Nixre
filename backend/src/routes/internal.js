// Internal routes — consumed by sibling containers (nixre-ssh), not the UI.
// Authenticated with the shared INTERNAL_TOKEN secret.

import express from 'express';
import { timingSafeEqual } from '../lib/auth.js';
import { normalizeSshKey } from './account.js';

export function internalRoutes(pool, authenticate) {
  const api = express.Router();

  // Shared-secret guard. INTERNAL_TOKEN must be configured by the operator
  // (see assertRequiredSecrets in server.js — core refuses to boot with the
  // old hard-coded dev default, which was published in this repository while
  // these routes are reachable from the internet through Caddy's /api/*
  // proxy).
  const internalToken = process.env.INTERNAL_TOKEN || '';
  const internalAuth = (req, res, next) => {
    if (!internalToken) {
      res.status(503).json({ message: 'INTERNAL_TOKEN not configured' });
      return;
    }
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) {
      res.status(401).json({ message: 'Bad internal token' });
      return;
    }
    // Constant-time: a plain string compare leaks matching-prefix length.
    if (!timingSafeEqual(auth.slice('Bearer '.length), internalToken)) {
      res.status(401).json({ message: 'Bad internal token' });
      return;
    }
    next();
  };

  // GET /internal/keys/all -> authorized_keys lines for every user, each
  // wrapped with a per-key ForcedCommand pinned to the owner's uid (the
  // standard Gitea-style SSH passthrough pattern). Consumed by sshd's
  // AuthorizedKeysCommand in the nixre-ssh container.
  api.get('/internal/keys/all', internalAuth, async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT pk.user_uid, pk.content FROM public_keys pk
       JOIN users u ON u.uid = pk.user_uid
       WHERE u.blocked = FALSE ORDER BY pk.user_uid, pk.created`,
    );
    const lines = rows.flatMap(r => {
      const owner = r.user_uid.replace(/[^a-z0-9-_.]/gi, '');
      const key = normalizeSshKey(r.content);
      if (!key) return [];
      const opts = 'restrict,no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty';
      return [`command="/srv/nixre-git-shell ${owner}",${opts} ${key}`];
    });
    res.type('text/plain').send(lines.map(l => `${l}\n`).join(''));
  });

  // GET /internal/access/{uid}/{space}/{repo} -> { exists, read, write }
  // The git-shell ForcedCommand wrapper asks core whether the user may act.
  api.get('/internal/access/:uid/:space/:repo', internalAuth, async (req, res) => {
    const { uid, space, repo } = req.params;
    const { rows } = await pool.query(
      'SELECT is_public FROM repos WHERE space_uid = $1 AND uid = $2',
      [space, repo],
    );
    if (rows.length === 0) {
      res.json({ exists: false, read: false, write: false });
      return;
    }
    const active = await pool.query('SELECT 1 FROM users WHERE uid = $1 AND blocked = FALSE', [uid]);
    if (active.rows.length === 0) {
      res.json({ exists: false, read: false, write: false });
      return;
    }
    const member = await pool.query(
      `SELECT 1 FROM space_members WHERE space_uid = $1 AND user_uid = $2
       UNION SELECT 1 FROM users WHERE uid = $2 AND admin = TRUE`,
      [space, uid],
    );
    const isMember = member.rows.length > 0;
    res.json({ exists: true, read: rows[0].is_public || isMember, write: isMember });
  });

  // POST /internal/push-event — called by the post-receive hook for every
  // updated branch or tag. Branches fan out repo webhooks and auto-deploys;
  // both kinds start matching Actions workflows.
  api.post('/internal/push-event', internalAuth, async (req, res) => {
    const { space, repo, before, after, pusher } = req.body || {};
    let { branch, ref } = req.body || {};
    if (!ref && branch) ref = `refs/heads/${branch}`;
    if (!branch && typeof ref === 'string' && ref.startsWith('refs/heads/')) branch = ref.slice(11);
    const isTag = typeof ref === 'string' && ref.startsWith('refs/tags/');
    if (!space || !repo || (!branch && !isTag)) {
      res.status(400).json({ message: 'space, repo and a branch or tag ref are required' });
      return;
    }
    // Drives the "Recently updated" sort. Best-effort, never fails the push.
    try {
      await pool.query('UPDATE repos SET updated = $3 WHERE space_uid = $1 AND uid = $2', [String(space), String(repo), Date.now()]);
    } catch (err) {
      console.error('repo updated-time write failed:', err.message);
    }
    let deliveries = 0;
    if (branch) {
      try {
        const { fireWebhooks } = await import('../lib/webhooks.js');
        deliveries = await fireWebhooks(pool, space, repo, {
          type: 'push',
          branch,
          before: String(before || ''),
          after: String(after || ''),
          pusher: String(pusher || ''),
        });
      } catch (err) {
        console.error('push-event failed:', err.message);
        res.status(500).json({ message: 'webhook fanout failed' });
        return;
      }
      // Webhook failures must not block deploys; deploy hiccups must not fail
      // the push either — best-effort kick, engine records its own state.
      try {
        const { deployEngine } = await import('../lib/deployRuntime.js');
        await deployEngine.maybeAutoDeploy({ space, repo, branch, after });
      } catch (err) {
        console.error('auto-deploy fanout failed:', err.message);
      }
    }
    // Workflows are discovered and queued in the background so a push never
    // waits on reading workflow files.
    const actor = pusher && pusher !== 'webhook' ? String(pusher) : '';
    // Remember who pushed (authenticated by the transport, unlike commit
    // authors). Skips unknown names such as 'webhook'.
    if (actor) {
      try {
        await pool.query(
          'INSERT INTO push_events (user_uid, space, repo, created) SELECT uid, $2, $3, $4 FROM users WHERE uid = $1',
          [actor, String(space), String(repo), Date.now()],
        );
        await pool.query('DELETE FROM push_events WHERE created < $1', [Date.now() - 90 * 24 * 60 * 60 * 1000]);
      } catch (err) {
        console.error('push-event record failed:', err.message);
      }
    }
    void import('../lib/actionsRuntime.js')
      .then(({ actionsEngine }) =>
        actionsEngine.onPush({ space, repo, ref, before: String(before || ''), after: String(after || ''), pusher: actor }),
      )
      .catch(err => console.error('actions push fanout failed:', err.message));
    res.json({ deliveries });
  });

  // `authenticate` is unused: these routes use the shared internal secret,
  // not user sessions.
  void authenticate;
  return api;
}
