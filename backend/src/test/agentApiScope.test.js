// The AI sandbox's `agent_api` token: accepted on forge/deploy routes so the
// preinstalled `nixre` CLI works, but never admin and fenced away from
// credentials, account settings, AI routes and secret values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentApiAllowed, resolveBearer, sha256, AGENT_API_SCOPE } from '../lib/auth.js';
import { createApp } from '../server.js';

const AGENT_TOKEN = 'nxp_agent-api-abc_secretsecret';
const GIT_TOKEN = 'nxp_agent-sbx-abc_secretsecret';
const PLAIN_TOKEN = 'nxp_plain_secretsecret';

function fakePool() {
  const rows = {
    [sha256(AGENT_TOKEN)]: { scope: AGENT_API_SCOPE },
    [sha256(GIT_TOKEN)]: { scope: 'git_push:space/repo' },
    [sha256(PLAIN_TOKEN)]: { scope: null },
  };
  return {
    async query(sql, params = []) {
      if (/FROM sessions/.test(sql)) return { rows: [] };
      if (/FROM tokens/.test(sql)) {
        const hit = rows[params[0]];
        if (!hit) return { rows: [] };
        return { rows: [{
          ...hit, uid: 'lyan', email: 'l@example.test', display_name: 'L', admin: true,
          blocked: false, expires_at: Date.now() + 60_000, created: 1, updated: 1,
        }] };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

test('agentApiAllowed: forge and deploy routes the CLI uses are open', () => {
  for (const [m, p] of [
    ['GET', '/user'],
    ['GET', '/spaces'],
    ['GET', '/spaces/acme/repos'],
    ['POST', '/repos'],
    ['GET', '/repos/acme/app/+/raw/src/index.js'],
    ['GET', '/deployments/overview'],
    ['GET', '/repos/acme/app/+/deployments/services'],
    ['POST', '/repos/acme/app/+/deployments/services/3/deploy'],
    ['PATCH', '/repos/acme/app/+/deployments/services/3/env'],
    ['GET', '/repos/acme/app/+/deployments/services/3/env'],
    ['POST', '/repos/acme/app/+/deployments/services/3/domains'],
    ['GET', '/repos/acme/app/+/pullreq'],
    ['GET', '/spaces/acme/members'],
    ['GET', '/repos/acme/app/+/webhooks'],
  ]) assert.equal(agentApiAllowed(m, p), true, `${m} ${p}`);
});

test('agentApiAllowed: credentials, account, admin, AI and secret reads are closed', () => {
  for (const [m, p] of [
    ['GET', '/user/tokens'],
    ['POST', '/user/tokens'],
    ['DELETE', '/user/tokens/x'],
    ['GET', '/user/secrets'],
    ['PUT', '/user/secrets/github'],
    ['POST', '/user/emails'],
    ['POST', '/user/publickeys'],
    ['PUT', '/user/profile'],
    ['POST', '/logout'],
    ['GET', '/passkeys'],
    ['GET', '/conversations'],
    ['GET', '/prefs'],
    ['GET', '/admin/users'],
    ['PUT', '/admin/registration'],
    ['POST', '/admin/updates/apply'],
    ['POST', '/ai/jobs'],
    ['POST', '/ai/chat'],
    ['GET', '/ai/providers'],
    ['GET', '/internal/keys/all'],
    // write-only deployment env values, incl. case/trailing-slash/%2F tricks
    ['GET', '/repos/acme/app/+/deployments/services/3/env/DB_URL/reveal'],
    ['GET', '/repos/acme/app/+/deployments/services/3/env/DB_URL/REVEAL'],
    ['GET', '/repos/acme/app/+/deployments/services/3/env/DB_URL/reveal/'],
    ['GET', '/repos/acme/app/+/deployments/services/3/env/a%2Fb/reveal'],
    // membership, webhooks, repo deletion, visibility changes
    ['POST', '/spaces/acme/members'],
    ['PATCH', '/spaces/acme/members/bob'],
    ['DELETE', '/spaces/acme/members/bob'],
    ['POST', '/repos/acme/app/+/webhooks'],
    ['DELETE', '/repos/acme/app/+/webhooks/1'],
    ['DELETE', '/repos/acme/app/+'],
    ['PATCH', '/repos/acme/app/+/'],
    ['PATCH', '/spaces/acme'],
    // case games fail closed; dot segments and bad encoding are refused
    ['GET', '/USER/TOKENS'],
    ['GET', '/repos/../user/tokens'],
    ['GET', '/repos/%E0%A4%A'],
  ]) assert.equal(agentApiAllowed(m, p), false, `${m} ${p}`);
});

test('resolveBearer: agent_api token is accepted on API routes but never admin', async () => {
  const pool = fakePool();
  const r = await resolveBearer(pool, AGENT_TOKEN);
  assert.equal(r.scope, AGENT_API_SCOPE);
  assert.equal(r.user.uid, 'lyan');
  assert.equal(r.user.admin, false, 'admin must be stripped from the agent token');

  const plain = await resolveBearer(pool, PLAIN_TOKEN);
  assert.equal(plain.user.admin, true);
  assert.equal(plain.scope, undefined);
});

test('resolveBearer: scopes do not cross over', async () => {
  const pool = fakePool();
  // git push token stays useless on the API ...
  assert.equal(await resolveBearer(pool, GIT_TOKEN), null);
  assert.ok(await resolveBearer(pool, GIT_TOKEN, { allowScope: 'git_push:space/repo' }));
  // ... and the API token cannot push.
  assert.equal(await resolveBearer(pool, AGENT_TOKEN, { allowScope: 'git_push:space/repo' }), null);
});

test('createApp middleware: agent token gets /user, 403 on fenced routes', async t => {
  const app = createApp({ pool: fakePool() });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = (path, token, method = 'GET') => fetch(`${base}${path}`, {
    method, headers: { authorization: `Bearer ${token}` },
  });

  const me = await call('/user', AGENT_TOKEN);
  assert.equal(me.status, 200);
  assert.equal((await me.json()).admin, false);

  for (const [path, method] of [['/user/tokens', 'GET'], ['/user/secrets', 'GET'], ['/admin/users', 'GET'],
    ['/ai/providers', 'GET'], ['/conversations', 'GET'], ['/USER/TOKENS', 'GET'],
    ['/repos/acme/app/+/deployments/services/3/env/K/reveal', 'GET']]) {
    const res = await call(path, AGENT_TOKEN, method);
    assert.equal(res.status, 403, `${method} ${path}`);
  }
  // A normal PAT is unaffected by the fence.
  const plain = await call('/admin/users', PLAIN_TOKEN);
  assert.notEqual(plain.status, 403);
});
