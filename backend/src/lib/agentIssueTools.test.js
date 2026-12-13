import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeIssueTool, ISSUE_TOOL_SCHEMAS, ISSUE_WRITE_TOOLS } from './agentIssueTools.js';
import { TOOL_SCHEMAS, executeTool } from './agentTools.js';

// Minimal in-memory stand-in for the handful of statements the issue code runs.
function fakePool() {
  const db = {
    repos: [
      { id: 1, space_uid: 'acme', uid: 'web', is_public: false },
      { id: 2, space_uid: 'acme', uid: 'open', is_public: true },
    ],
    members: [{ space_uid: 'acme', user_uid: 'alice' }],
    users: [{ uid: 'alice', display_name: 'Alice' }, { uid: 'bob', display_name: 'Bob' }],
    issues: [],
    comments: [],
  };
  let seq = 0;
  async function query(sql, p = []) {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(s) || s.startsWith('SELECT 1 FROM repos')) return { rows: [] };
    if (s.startsWith('SELECT * FROM repos')) return { rows: db.repos.filter(r => r.space_uid === p[0] && r.uid === p[1]) };
    if (s.startsWith('SELECT 1 FROM space_members')) {
      return { rows: db.members.filter(m => m.space_uid === p[0] && m.user_uid === p[1]) };
    }
    if (s.startsWith('SELECT uid, display_name FROM users')) return { rows: db.users.filter(u => p[0].includes(u.uid)) };
    if (s.startsWith('SELECT coalesce(max(number)')) {
      return { rows: [{ n: Math.max(0, ...db.issues.filter(i => i.repo_id === p[0]).map(i => i.number)) + 1 }] };
    }
    if (s.startsWith('INSERT INTO issues')) {
      const row = {
        id: ++seq, repo_id: p[0], number: p[1], title: p[2], body: p[3], labels: JSON.parse(p[4]),
        author_uid: p[5], source: p[6], fingerprint: p[7], created: p[8], updated: p[8], state: 'open', closed: null,
      };
      db.issues.push(row);
      return { rows: [row] };
    }
    if (s.startsWith('SELECT * FROM issues WHERE repo_id = $1 AND number = $2')) {
      return { rows: db.issues.filter(i => i.repo_id === p[0] && i.number === p[1]) };
    }
    if (s.startsWith('SELECT * FROM issues WHERE repo_id = $1 AND ($2')) {
      const [repoId, state, q, , label, limit] = p;
      const rows = db.issues
        .filter(i => i.repo_id === repoId && (state === 'all' || i.state === state))
        .filter(i => !q || `${i.title}\n${i.body}`.toLowerCase().includes(q.toLowerCase()))
        .filter(i => !label || i.labels.includes(label))
        .sort((a, b) => b.created - a.created)
        .slice(0, limit);
      return { rows };
    }
    if (s.startsWith('SELECT issue_id, count(*)')) {
      const counts = {};
      for (const c of db.comments) if (p[0].includes(c.issue_id)) counts[c.issue_id] = (counts[c.issue_id] ?? 0) + 1;
      return { rows: Object.entries(counts).map(([issue_id, n]) => ({ issue_id, n })) };
    }
    if (s.startsWith('INSERT INTO issue_comments')) {
      const row = { id: ++seq, issue_id: p[0], author_uid: p[1], body: p[2], source: p[3], created: p[4] };
      db.comments.push(row);
      return { rows: [row] };
    }
    if (s.startsWith('SELECT * FROM issue_comments')) return { rows: db.comments.filter(c => c.issue_id === p[0]) };
    if (s.startsWith('UPDATE issues SET updated')) return { rows: [] };
    if (s.startsWith('UPDATE issues SET title')) {
      Object.assign(db.issues.find(i => i.id === p[0]), { title: p[1], body: p[2], labels: JSON.parse(p[3]), updated: p[4] });
      return { rows: [] };
    }
    if (s.startsWith('UPDATE issues SET state')) {
      const row = db.issues.find(i => i.id === p[0]);
      Object.assign(row, { state: p[1], updated: p[2], closed: p[3] });
      return { rows: [row] };
    }
    if (s.startsWith('SELECT is_public FROM spaces')) return { rows: [{ is_public: true }] };
    throw new Error(`fake pool: unhandled SQL ${s}`);
  }
  return { db, query, connect: async () => ({ query, release() {} }) };
}

const ctx = (pool, user, extra = {}) => ({
  pool,
  user,
  workspace: { kind: 'nixre', space: 'acme', repo: 'web' },
  ...extra,
});
const alice = { uid: 'alice', admin: false };
const bob = { uid: 'bob', admin: false };

test('issue tools are registered with the agent and route through executeTool', async () => {
  for (const t of ISSUE_TOOL_SCHEMAS) assert.ok(TOOL_SCHEMAS.some(s => s.name === t.name), t.name);
  const pool = fakePool();
  const { output } = await executeTool('create_issue', 'acme', 'web', { title: 'Via executeTool' }, {}, ctx(pool, alice));
  assert.match(output, /Created issue #1/);
});

test('a member can create, list, comment, read and close issues; rows are tagged agent', async () => {
  const pool = fakePool();
  const c = ctx(pool, alice);
  assert.match((await executeIssueTool('create_issue', { title: 'Login breaks', body: 'Stack trace', labels: ['bug', 'bug'] }, c)).output, /#1: Login breaks/);
  await executeIssueTool('create_issue', { title: 'Docs typo' }, c);
  assert.deepEqual(pool.db.issues[0].labels, ['bug']);
  assert.equal(pool.db.issues[0].source, 'agent');
  assert.equal(pool.db.issues[0].author_uid, 'alice');

  const listed = (await executeIssueTool('list_issues', {}, c)).output;
  assert.match(listed, /2 issue\(s\)/);
  assert.match(listed, /#1 \[open\] Login breaks \[bug\] — Alice/);
  assert.match((await executeIssueTool('list_issues', { label: 'bug' }, c)).output, /^1 issue/);
  assert.match((await executeIssueTool('list_issues', { query: 'typo' }, c)).output, /Docs typo/);

  assert.equal((await executeIssueTool('comment_issue', { number: 1, body: 'Reproduced' }, c)).output, 'Commented on issue #1');
  assert.equal(pool.db.comments[0].source, 'agent');
  const read = (await executeIssueTool('read_issue', { number: 1 }, c)).output;
  assert.match(read, /Stack trace/);
  assert.match(read, /1 comment\(s\)\n--- Alice on .* \(agent\)\nReproduced/);

  assert.equal((await executeIssueTool('update_issue', { number: 1, state: 'closed', labels: ['bug', 'fixed'] }, c)).output,
    'Updated issue #1: labels, closed');
  assert.equal((await executeIssueTool('update_issue', { number: 1, state: 'closed' }, c)).output, 'Issue #1 unchanged');
  assert.match((await executeIssueTool('list_issues', {}, c)).output, /^1 issue.*Docs typo/s);
  assert.match((await executeIssueTool('list_issues', { state: 'closed' }, c)).output, /#1 \[closed\]/);
});

test('non-members cannot see private repo issues and cannot write public ones', async () => {
  const pool = fakePool();
  await executeIssueTool('create_issue', { title: 'secret' }, ctx(pool, alice));
  await assert.rejects(executeIssueTool('list_issues', {}, ctx(pool, bob)), /Repository not found/);
  await assert.rejects(executeIssueTool('read_issue', { number: 1 }, ctx(pool, bob)), /Repository not found/);

  const pub = { workspace: { kind: 'nixre', space: 'acme', repo: 'open' } };
  assert.match((await executeIssueTool('list_issues', {}, ctx(pool, bob, pub))).output, /No open issues/);
  await assert.rejects(executeIssueTool('create_issue', { title: 'x' }, ctx(pool, bob, pub)), /write access/);
  assert.equal(pool.db.issues.length, 1);
  await assert.rejects(executeIssueTool('list_issues', {}, ctx(pool, { uid: 'alice', blocked: true })), /Repository not found/);
});

test('issue tools refuse GitHub mirrors, unbound chats, plan mode and bad input', async () => {
  const pool = fakePool();
  await assert.rejects(
    executeIssueTool('list_issues', {}, ctx(pool, alice, { workspace: { kind: 'github', owner: 'a', repo: 'b' } })),
    /hosted on this Nixre instance/,
  );
  await assert.rejects(executeIssueTool('list_issues', {}, ctx(pool, alice, { workspace: { kind: 'unrestricted' } })), /not bound/);
  for (const name of ISSUE_WRITE_TOOLS) {
    await assert.rejects(executeIssueTool(name, { number: 1, title: 't', body: 'b' }, ctx(pool, alice, { mode: 'plan' })), /Plan mode/);
  }
  assert.match((await executeIssueTool('list_issues', {}, ctx(pool, alice, { mode: 'plan' }))).output, /No open issues/);
  await assert.rejects(executeIssueTool('create_issue', { title: '   ' }, ctx(pool, alice)), /title is required/);
  await assert.rejects(executeIssueTool('read_issue', { number: 'x' }, ctx(pool, alice)), /positive issue number/);
  await assert.rejects(executeIssueTool('read_issue', { number: 9 }, ctx(pool, alice)), /Issue #9 not found/);
  await executeIssueTool('create_issue', { title: 'ok' }, ctx(pool, alice));
  await assert.rejects(executeIssueTool('comment_issue', { number: 1, body: ' ' }, ctx(pool, alice)), /body is required/);
  await assert.rejects(executeIssueTool('update_issue', { number: 1, state: 'merged' }, ctx(pool, alice)), /state must be/);
  await assert.rejects(executeIssueTool('update_issue', { number: 1, labels: 'bug' }, ctx(pool, alice)), /labels must be an array/);
});
