// Tests for the nixre CLI: argument parsing, request shapes, SSE follow,
// TLS-depth handling. Runs against a throwaway in-process mock of the API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEnvText, extractGlobals, detectRepoFromGit, parseRepoRemote } from './nixre.mjs';
import { execFileSync } from 'node:child_process';

const CLI = fileURLToPath(new URL('./nixre.mjs', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nixre-cli-test-'));

let server;
let baseUrl;
const calls = [];

function service(overrides = {}) {
  return {
    id: 7, name: 'svc', root_dir: '.', dockerfile_path: 'Dockerfile', branch: 'main',
    auto_deploy: true, container_port: 3000, cpu_nano_cpus: 1e9, memory_bytes: 512 * 1024 * 1024,
    desired_state: 'running', status: 'running', internal_hosts: ['svc-7'],
    runtime_options: { health_path: '/healthz' }, current_deployment_id: 99, ...overrides,
  };
}

const routes = {
  'GET /api/v1/user': () => ({ uid: 'Lyan', email: 'a@b.c', display_name: 'Akicou', admin: true }),
  'GET /api/v1/repos/Lyan/demo/+/deployments/services': () => [service()],
  'POST /api/v1/repos/Lyan/demo/+/deployments/services': (req, body) => ({
    status: 201, body: service({ name: body.name, container_port: body.container_port, cpu_nano_cpus: Math.round((body.cpu_cores || 1) * 1e9) }),
  }),
  'PATCH /api/v1/repos/Lyan/demo/+/deployments/services/7': (req, body) => ({ status: 200, body: service({ last_patch: body }) }),
  'GET /api/v1/repos/Lyan/demo/+/deployments/services/7/env': () => [{ key: 'A', updated: Date.now() }],
  'GET /api/v1/repos/Lyan/demo/+/deployments/services/7/deployments': () => [{ id: 99, status: 'live', short_sha: 'abc1234', ref: 'main', serving: true, started: Date.now() - 60000 }],
  'GET /api/v1/repos/Lyan/demo/+/deployments/services/7/domains': () => [],
  'POST /api/v1/repos/Lyan/demo/+/deployments/services/7/domains': (req, body) => {
    if (body.domain === 'deep.sub.example.com' && !body.confirm) {
      return { status: 409, body: { message: 'TLS depth needs confirmation', code: 'TLS_DEPTH_CONFIRMATION' } };
    }
    return { status: 201, body: { id: 1, domain: body.domain, kind: body.kind, verified: false, guidance: { dns: [{ type: 'TXT', name: '_nixre', value: 'x' }] } } };
  },
  'POST /api/v1/repos/Lyan/demo/+/deployments/services/7/deploy': (req, body) => ({ status: 202, body: { deploymentId: 100, deployment: { id: 100, ref: body.ref || 'main' } } }),
};

before(async () => {
  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = undefined;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { /* ignore */ }
    const url = new URL(req.url, 'http://x');
    const key = `${req.method} ${url.pathname}`;
    calls.push({ key, query: Object.fromEntries(url.searchParams), body, headers: req.headers });

    if (key.endsWith('/events') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      send({ type: 'hello', serviceId: 7 });
      send({ type: 'status', status: 'building', deploymentId: 100 });
      send({ type: 'log', phase: 'build', line: 'Step 1/3 : FROM node:22' });
      send({ type: 'status', status: 'live', deploymentId: 100 });
      res.write(': heartbeat\n\n');
      res.end();
      return;
    }

    const handler = routes[key];
    if (!handler) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message: `mock: no route ${key}` })); return; }
    const out = handler(req, body);
    const status = out.status || 200;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out.body ?? out));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => { server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

function run(args, { env = {}, config } = {}) {
  const cfgPath = path.join(TMP, `cfg-${Math.random().toString(36).slice(2)}.json`);
  if (config) fs.writeFileSync(cfgPath, JSON.stringify(config));
  // async spawn: the mock server lives in this process, so the event loop must
  // stay free while the CLI child talks to it.
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NO_COLOR: '1',
        NIXRE_CONFIG: cfgPath,
        NIXRE_URL: baseUrl,
        NIXRE_TOKEN: 'nxp_test',
        ...env,
      },
    });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

// ---- pure helpers ---------------------------------------------------------

test('parseEnvText handles comments, export, quotes, blank lines', async () => {
  const env = parseEnvText("A=1\n# c\nexport B=\"two words\"\nC='x'\n\nBAD LINE\n");
  assert.deepEqual(env, { A: '1', B: 'two words', C: 'x' });
});

test('extractGlobals pulls --json/--url/--token out and keeps the rest', async () => {
  const { globals, rest } = extractGlobals(['deploy', 'ls', '--json', '--url=https://x', '--token', 't']);
  assert.equal(globals.json, true);
  assert.equal(globals.url, 'https://x');
  assert.equal(globals.token, 't');
  assert.deepEqual(rest, ['deploy', 'ls']);
});

// ---- CLI e2e against the mock ---------------------------------------------

test('whoami prints the user', async () => {
  const r = await run(['whoami']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Lyan/);
  assert.match(r.out, /admin/);
});

test('whoami --json is valid JSON', async () => {
  const r = await run(['--json', 'whoami']);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).uid, 'Lyan');
});

test('deploy create maps flags to the documented API body', async () => {
  const r = await run(['deploy', 'create', 'Lyan/demo', 'api', '--port', '8080', '--cpu', '2', '--memory', '768',
    '--no-auto-deploy', '--health-path', '/up', '--env', 'A=1', '--env', 'B=2']);
  assert.equal(r.code, 0, r.err);
  const call = calls.filter((c) => c.key === 'POST /api/v1/repos/Lyan/demo/+/deployments/services').pop();
  assert.equal(call.body.name, 'api');
  assert.equal(call.body.container_port, 8080);
  assert.equal(call.body.cpu_cores, 2);
  assert.equal(call.body.memory_mb, 768);
  assert.equal(call.body.auto_deploy, false);
  assert.deepEqual(call.body.runtime_options, { health_path: '/up' });
  assert.deepEqual(call.body.env, { A: '1', B: '2' });
});

test('deploy env set uses the partial PATCH merge (set + null delete)', async () => {
  const r = await run(['deploy', 'env', 'set', 'Lyan/demo', 'svc', 'NEW=value', '--rm-env', 'OLD']);
  assert.equal(r.code, 0, r.err);
  const call = calls.filter((c) => c.key === 'PATCH /api/v1/repos/Lyan/demo/+/deployments/services/7').pop();
  assert.deepEqual(call.body.env, { NEW: 'value', OLD: null });
});

test('deploy set merges runtime_options instead of wiping them', async () => {
  const r = await run(['deploy', 'set', 'Lyan/demo', 'svc', '--health-path', '/ready']);
  assert.equal(r.code, 0, r.err);
  const call = calls.filter((c) => c.key === 'PATCH /api/v1/repos/Lyan/demo/+/deployments/services/7').pop();
  assert.equal(call.body.runtime_options.health_path, '/ready');
});

test('deploy run follows SSE and exits 0 on live', async () => {
  const r = await run(['deploy', 'run', 'Lyan/demo', 'svc']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /deploy #100 queued/);
  assert.match(r.out, /Step 1\/3 : FROM node:22/);
  assert.match(r.out, /live/);
});

test('deploy domain add surfaces the TLS depth gate and --confirm-tls-depth passes it', async () => {
  const blocked = await run(['deploy', 'domain', 'add', 'Lyan/demo', 'svc', 'deep.sub.example.com']);
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, /--confirm-tls-depth/);

  const forced = await run(['deploy', 'domain', 'add', 'Lyan/demo', 'svc', 'deep.sub.example.com', '--confirm-tls-depth']);
  assert.equal(forced.code, 0, forced.err);
  const call = calls.filter((c) => c.key.endsWith('/domains') && c.body?.domain === 'deep.sub.example.com').pop();
  assert.equal(call.body.confirm, true);
});

test('missing token produces a helpful error', async () => {
  const r = await run(['whoami'], { env: { NIXRE_TOKEN: '', NIXRE_CONFIG: path.join(TMP, 'nope.json') } });
  assert.equal(r.code, 1);
  assert.match(r.err, /nixre login/);
});

test('config show reads the config file and masks the token', async () => {
  const r = await run(['config'], { env: { NIXRE_TOKEN: '' }, config: { url: baseUrl, token: 'nxp_abcdef123456' } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /nxp_abc…3456/);
});

test('parseRepoRemote reads https, ssh and scp-style remotes', async () => {
  assert.deepEqual(parseRepoRemote('https://git.example.test/git/acme/app.git'), { space: 'acme', repo: 'app' });
  assert.deepEqual(parseRepoRemote('ssh://git@git.example.test:3022/acme/app.git'), { space: 'acme', repo: 'app' });
  assert.deepEqual(parseRepoRemote('git@git.example.test:acme/app.git'), { space: 'acme', repo: 'app' });
  assert.equal(parseRepoRemote('/data/repos/acme/app.git'), null);
  assert.equal(parseRepoRemote(''), null);
});

test('detectRepoFromGit falls back to the push URL (assistant sandbox layout)', async () => {
  // The sandbox clones from a local bare repo but pushes to core's smart-HTTP URL.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nixre-cli-detect-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', '/data/repos/acme/app.git']);
    assert.equal(detectRepoFromGit(dir), null);
    execFileSync('git', ['-C', dir, 'remote', 'set-url', '--push', 'origin', 'http://nixre-core:3002/git/acme/app.git']);
    assert.deepEqual(detectRepoFromGit(dir), { space: 'acme', repo: 'app' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
