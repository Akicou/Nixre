// Global Ctrl+K search route: visibility enforcement (public vs member vs admin
// vs blocked), wildcard escaping, numeric #issue/#pr lookup, and never leaking emails.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { searchRoutes, escapeLike } from '../routes/search.js';

function stubPool(log) {
  return {
    async query(sql, params = []) {
      log.push({ sql, params });
      if (sql.includes('FROM repos r')) {
        return {
          rows: [{
            id: 42,
            space_uid: 'acme',
            uid: 'nixre-core',
            description: 'Sovereign forge',
            is_public: true,
            default_branch: 'main',
            stars: 9,
            num_open_pulls: 2,
            updated: 1700000000000,
          }],
        };
      }
      if (sql.includes('FROM spaces s')) {
        return {
          rows: [{
            uid: 'acme',
            description: 'Acme org',
            is_public: true,
            is_personal: false,
            has_space_avatar: true,
            has_user_avatar: false,
            updated: 1700000000000,
          }],
        };
      }
      if (sql.includes('FROM issues i')) {
        return {
          rows: [{
            number: 12,
            space_uid: 'acme',
            repo_uid: 'nixre-core',
            title: 'Add Ctrl+K palette',
            body: 'Fast global search across repos',
            state: 'open',
            labels: ['ui', 'ux'],
            source: 'user',
            author_uid: 'ada',
            updated: 1700000000000,
          }],
        };
      }
      if (sql.includes('FROM pull_requests p')) {
        return {
          rows: [{
            number: 12,
            space_uid: 'acme',
            repo_uid: 'nixre-core',
            title: 'Implement command bar',
            description: 'Adds Ctrl+K',
            state: 'open',
            is_draft: false,
            source_branch: 'feat/ctrl-k',
            target_branch: 'main',
            author_uid: 'ada',
            updated: 1700000000000,
          }],
        };
      }
      if (sql.includes('FROM deploy_services d')) {
        return {
          rows: [{
            id: 7,
            name: 'web',
            space_uid: 'acme',
            repo_uid: 'nixre-core',
            branch: 'main',
            status: 'running',
            desired_state: 'running',
            container_port: 3000,
            domains: ['app.example.com'],
            updated: 1700000000000,
          }],
        };
      }
      if (sql.includes('FROM users u')) {
        return {
          rows: [{
            uid: 'ada',
            display_name: 'Ada Lovelace',
            has_avatar: true,
          }],
        };
      }
      return { rows: [] };
    },
  };
}

async function serve(t, pool, user, queryString = '') {
  const app = express();
  const auth = () => (req, _res, next) => { if (user) req.auth = { user }; next(); };
  app.use('/api/v1', searchRoutes(pool, auth));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/search${queryString}`);
  return { status: res.status, json: await res.json() };
}

test('escapeLike escapes SQL LIKE wildcards and backslashes', () => {
  assert.equal(escapeLike('100%_test\\path'), '100\\%\\_test\\\\path');
});

test('returns grouped results for signed-in users and enforces membership filter', async t => {
  const log = [];
  const { status, json } = await serve(t, stubPool(log), { uid: 'ada', admin: false }, '?q=nixre&repo=acme/nixre-core');
  assert.equal(status, 200);
  assert.equal(json.query, 'nixre');
  assert.equal(json.repos[0].path, 'acme/nixre-core');
  assert.equal(json.spaces[0].avatar_url, '/api/v1/avatars/space/acme');
  assert.equal(json.issues[0].number, 12);
  assert.equal(json.pulls[0].source_branch, 'feat/ctrl-k');
  assert.equal(json.deployments[0].domains[0], 'app.example.com');
  assert.equal(json.users[0].avatar_url, '/api/v1/avatars/user/ada');
  assert.equal('email' in json.users[0], false);

  const repoQuery = log.find(q => q.sql.includes('FROM repos r'));
  assert.ok(repoQuery.sql.includes('space_members'), 'non-admin queries must filter by space_members');
  assert.equal(repoQuery.params[0], 'ada');

  const issueQuery = log.find(q => q.sql.includes('FROM issues i'));
  assert.ok(issueQuery.params.includes('acme/nixre-core'), 'repo scope param boosts current repo');
});

test('guests are restricted to effectively public spaces and repos', async t => {
  const log = [];
  const { status } = await serve(t, stubPool(log), null, '?q=acme');
  assert.equal(status, 200);

  const repoQuery = log.find(q => q.sql.includes('FROM repos r'));
  assert.ok(repoQuery.sql.includes('r.is_public AND s.is_public'));
  assert.ok(!repoQuery.sql.includes('space_members'));

  const userQuery = log.find(q => q.sql.includes('FROM users u'));
  assert.ok(userQuery.sql.includes('ps.is_public = TRUE'));
});

test('numeric #12 query binds integer issue/PR lookup alongside text search', async t => {
  const log = [];
  const { status } = await serve(t, stubPool(log), { uid: 'ada', admin: true }, '?q=%2312');
  assert.equal(status, 200);

  const issueQuery = log.find(q => q.sql.includes('FROM issues i'));
  assert.ok(issueQuery.sql.includes('i.number ='), 'matches issue number directly');
  assert.ok(issueQuery.params.includes(12));

  const prQuery = log.find(q => q.sql.includes('SELECT p.number'));
  assert.ok(prQuery.sql.includes('p.number ='), 'matches PR number directly');
  assert.ok(prQuery.params.includes(12));
});

test('blocked users receive empty results without touching the database', async t => {
  const log = [];
  const { status, json } = await serve(t, stubPool(log), { uid: 'bad', admin: false, blocked: true }, '?q=nixre');
  assert.equal(status, 200);
  assert.equal(log.length, 0);
  assert.deepEqual(json.repos, []);
  assert.deepEqual(json.issues, []);
  assert.deepEqual(json.pulls, []);
  assert.deepEqual(json.users, []);
});
