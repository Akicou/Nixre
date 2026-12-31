#!/usr/bin/env node
// nixre — a single-file, zero-dependency CLI for a Nixre instance.
//
// Talks to the same JSON API the web UI uses (see skills/nixre/references/deploy-api.md).
// Auth: personal access token (nxp_…) via `nixre login`, NIXRE_TOKEN, or --token.
//
//   curl -fsSL https://nixre.dev/nixre.mjs -o ~/.local/bin/nixre && chmod +x ~/.local/bin/nixre
//   nixre login --url https://git.example.com
//   nixre deploy ls
//
// Requires Node 18+ (uses the built-in fetch). No npm dependencies.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const VERSION = '0.1.0';
const USER_AGENT = `nixre-cli/${VERSION}`;

// ---------------------------------------------------------------------------
// Tiny output helpers (colors disabled when not a TTY or NO_COLOR is set)
// ---------------------------------------------------------------------------

const wantsColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && !process.env.NIXRE_NO_COLOR;
const esc = (n) => (wantsColor ? `\x1b[${n}m` : '');
const sgr = (n) => (s) => `${esc(n)}${s}${esc(39)}`;

const bold = (s) => `${esc(1)}${s}${esc(22)}`;
const dim = sgr(2);
const red = sgr(31);
const green = sgr(32);
const yellow = sgr(33);
const blue = sgr(34);
const magenta = sgr(35);
const cyan = sgr(36);
const italic = sgr(3);

const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

class CliError extends Error {
  constructor(message, { hint, exitCode = 1 } = {}) {
    super(message);
    this.name = 'CliError';
    this.hint = hint;
    this.exitCode = exitCode;
  }
}

class ApiError extends Error {
  constructor(status, message, { code, body } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

// ---------------------------------------------------------------------------
// Config: ~/.config/nixre/config.json (XDG aware), NIXRE_CONFIG override
// ---------------------------------------------------------------------------

export function configFile() {
  if (process.env.NIXRE_CONFIG) return process.env.NIXRE_CONFIG;
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'nixre', 'config.json');
}

export function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), 'utf8')) || {};
  } catch {
    return {};
  }
}

export function saveConfig(cfg) {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* windows */ }
}

function maskToken(t) {
  if (!t) return dim('(none)');
  if (t.length <= 12) return `${t.slice(0, 3)}…`;
  return `${t.slice(0, 7)}…${t.slice(-4)}`;
}

function resolveTarget(globals) {
  const cfg = loadConfig();
  const url = String(globals.url || process.env.NIXRE_URL || cfg.url || '').replace(/\/+$/, '');
  const token = globals.token || process.env.NIXRE_TOKEN || cfg.token || '';
  return { url, token };
}

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

function makeApi({ url, token, requireAuth = true }) {
  if (!url) {
    throw new CliError('No Nixre URL configured.', {
      hint: 'Run `nixre login --url https://your.nixre.host` or set NIXRE_URL.',
    });
  }
  if (requireAuth && !token) {
    throw new CliError('No API token configured.', {
      hint: 'Run `nixre login --url ' + url + '` (mints a PAT under Settings → Access Tokens) or set NIXRE_TOKEN.',
    });
  }
  const base = `${url}/api/v1`;

  const headers = (extra = {}) => ({
    Accept: 'application/json',
    'User-Agent': USER_AGENT,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  });

  async function request(method, p, { body, query, expect = 'json', timeoutMs = 60_000, signal } = {}) {
    let qs = '';
    if (query && Object.keys(query).length) {
      const entries = Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '');
      if (entries.length) qs = `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`;
    }
    const fullUrl = `${base}${p}${qs}`;
    // Explicit timeout handle (unref'd, cleared after the body is read) so a
    // finished request never keeps the process alive waiting for the timer.
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = signal ? null : setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    timer?.unref?.();
    let res;
    try {
      res = await fetch(fullUrl, {
        method,
        headers: headers(body ? { 'Content-Type': 'application/json' } : {}),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal || ctrl.signal,
      });
    } catch (e) {
      if (timer) clearTimeout(timer);
      const reason = timedOut ? `timed out after ${Math.round(timeoutMs / 1000)}s`
        : e?.cause?.code === 'ECONNREFUSED' ? 'connection refused'
        : (e?.cause?.message || e?.message || 'network error');
      throw new CliError(`Cannot reach ${url} (${reason}).`, { hint: 'Check the URL, your network, or `nixre doctor`.' });
    }
    const status = res.status;
    let text;
    try {
      text = await res.text();
    } finally {
      if (timer) clearTimeout(timer);
    }
    let json = null;
    if (text) { try { json = JSON.parse(text); } catch { json = undefined; } }
    if (!res.ok) {
      const msg = (json && (json.message || json.error)) || (text && text.slice(0, 200)) || `HTTP ${status}`;
      throw new ApiError(status, msg, {
        code: json && json.code,
        body: json && typeof json === 'object' ? json : text,
      });
    }
    if (expect === 'text') return text;
    // The UI's SPA fallback answers unknown paths with index.html + 200, so a
    // wrong base URL (e.g. a trailing path segment) would otherwise "succeed".
    if (json === undefined && /^\s*</.test(text)) {
      throw new CliError(`${url} returned an HTML page instead of JSON for ${p}.`, {
        hint: 'The URL must be the instance root (e.g. https://git.example.com, no path). Re-run `nixre login --url <root>`.',
      });
    }
    if (json === undefined) return text; // non-JSON 2xx
    return json;
  }

  return {
    url,
    token,
    base,
    headers,
    request,
    get: (p, opts) => request('GET', p, opts),
    post: (p, body, opts) => request('POST', p, { ...opts, body }),
    patch: (p, body, opts) => request('PATCH', p, { ...opts, body }),
    put: (p, body, opts) => request('PUT', p, { ...opts, body }),
    del: (p, opts) => request('DELETE', p, opts),
  };
}

// ---------------------------------------------------------------------------
// SSE helper: GET a text/event-stream and yield parsed JSON events
// ---------------------------------------------------------------------------

async function* sseEvents(url, headers, signal) {
  let res;
  try {
    res = await fetch(url, { headers: { ...headers, Accept: 'text/event-stream' }, signal });
  } catch (e) {
    throw new ApiError(0, `SSE connection failed: ${e?.message || e}`);
  }
  if (!res.ok || !res.body) {
    throw new ApiError(res.status, `SSE HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const dataLines = chunk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
        if (!dataLines.length) continue; // heartbeat/comment
        try { yield JSON.parse(dataLines.join('\n')); } catch { /* ignore malformed */ }
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function padEnd(s, w) { return s + ' '.repeat(Math.max(0, w - stripAnsi(s).length)); }

function printTable(headers, rows, { indent = '' } = {}) {
  const cols = headers.length;
  const widths = headers.map((h, i) => Math.max(stripAnsi(h).length, ...rows.map((r) => stripAnsi(String(r[i] ?? '')).length)));
  const line = (cells, paintFn) => cells.map((c, i) => paintFn(padEnd(String(c ?? ''), widths[i]))).join('  ');
  console.log(indent + dim(line(headers, (s) => s)));
  for (const r of rows) console.log(indent + line(r, (s) => s));
}

function printJson(obj) { console.log(JSON.stringify(obj, null, 2)); }

function ago(ms) {
  if (ms == null) return '';
  const diff = Date.now() - Number(ms);
  if (diff < 0) return 'in a moment';
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function fmtDuration(ms) {
  if (ms == null) return '';
  const s = Math.round(Number(ms) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

function fmtBytes(n) {
  const b = Number(n || 0);
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(b / 1024 ** 3 >= 2 ? 0 : 1)} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  return `${b} B`;
}

function fmtCpu(nanos) {
  const c = Number(nanos || 0) / 1e9;
  return `${Number.isInteger(c) ? c : c.toFixed(1)} CPU`;
}

function fmtStatus(status, { live } = {}) {
  const s = String(status || 'unknown');
  if (live === true || s === 'live' || s === 'running') return green(s);
  if (s === 'failed' || s === 'error') return red(s);
  if (s === 'queued' || s === 'building' || s === 'releasing' || s === 'deploying') return yellow(s);
  if (s === 'cancelled' || s === 'superseded' || s === 'idle') return dim(s);
  return s;
}

// ---------------------------------------------------------------------------
// Repo/service context resolution
// ---------------------------------------------------------------------------

/** Parse "space/repo", "service", "space/repo service" or detect the repo from git. */
export function parseRepoArgs(args, { allowService = true } = {}) {
  const first = args[0];
  if (first && first.includes('/')) {
    const [space, repo] = first.split('/');
    if (!space || !repo) throw new CliError(`Invalid repository "${first}" — expected space/repo.`);
    const service = args[1];
    if (allowService && !service) throw new CliError('Missing service name.', { hint: `Usage: pass <space>/<repo> <service> (or run inside a git clone).` });
    return { space, repo, service, rest: args.slice(allowService ? 2 : 1) };
  }
  const detected = detectRepoFromGit();
  if (!detected) {
    throw new CliError('Could not tell which repository you mean.', {
      hint: 'Pass <space>/<repo> (or run this from inside a clone of the repo).',
    });
  }
  return { space: detected.space, repo: detected.repo, service: allowService ? first : undefined, rest: args.slice(allowService ? 1 : 0) };
}

export function detectRepoFromGit(cwd = process.cwd()) {
  let url;
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
  } catch { return null; }
  if (!url) return null;
  // https://host/git/space/repo.git
  let m = url.match(/\/git\/([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (m) return { space: decodeURIComponent(m[1]), repo: decodeURIComponent(m[2]) };
  // ssh://git@host:3022/space/repo.git  or  git@host:space/repo.git
  m = url.match(/^ssh:\/\/[^/]+\/([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (m) return { space: m[1], repo: m[2] };
  m = url.match(/^[^@]+@[^:]+:([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (m) return { space: m[1], repo: m[2] };
  return null;
}

const svcPath = (space, repo, serviceId) => `/repos/${encodeURIComponent(space)}/${encodeURIComponent(repo)}/+/deployments/services${serviceId != null ? `/${serviceId}` : ''}`;

async function fetchService(api, space, repo, ref) {
  const services = await api.get(svcPath(space, repo));
  const list = Array.isArray(services) ? services : (services?.services || []);
  if (!list.length) throw new CliError(`No deployment services in ${space}/${repo}.`, { hint: 'Create one with `nixre deploy create <space>/<repo> <name> …`.' });
  let svc = null;
  if (/^\d+$/.test(String(ref))) svc = list.find((s) => Number(s.id) === Number(ref));
  if (!svc) svc = list.find((s) => s.name === ref);
  if (!svc) {
    throw new CliError(`No service "${ref}" in ${space}/${repo}.`, {
      hint: `Services: ${list.map((s) => s.name).join(', ')}`,
    });
  }
  return svc;
}

// ---------------------------------------------------------------------------
// Small parsing utilities
// ---------------------------------------------------------------------------

/** Parse a .env-style file (or stdin via '-') into an object. */
export function parseEnvText(text) {
  const out = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

async function readFileOrStdin(file) {
  if (file === '-') {
    let data = '';
    for await (const chunk of process.stdin) data += chunk;
    return data;
  }
  return fs.readFileSync(file, 'utf8');
}

function parseKeyValues(pairs) {
  const out = {};
  for (const p of pairs || []) {
    const i = p.indexOf('=');
    if (i < 1) throw new CliError(`Expected KEY=VALUE, got "${p}".`);
    out[p.slice(0, i)] = p.slice(i + 1);
  }
  return out;
}

async function confirm(question) {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return a === 'y' || a === 'yes';
  } finally { rl.close(); }
}

/** Read a line from a TTY without echoing it (for tokens). */
async function promptHidden(question) {
  if (!process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin });
    try { for await (const line of rl) return line.trim(); } finally { rl.close(); }
    return '';
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(question);
    const stdin = process.stdin;
    let value = '';
    rl.pause();
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n') {
        cleanup();
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') { cleanup(); process.stdout.write('\n'); process.exit(130); }
      else if (ch === '\u007f' || ch === '\b') { value = value.slice(0, -1); }
      else value += ch;
    };
    const cleanup = () => {
      stdin.setRawMode?.(false);
      stdin.removeListener('data', onData);
      rl.close();
    };
    stdin.on('data', onData);
  });
}

// ---------------------------------------------------------------------------
// Command handlers
// ---------------------------------------------------------------------------

async function cmdLogin({ globals }) {
  const cfg = loadConfig();
  let url = globals.url || process.env.NIXRE_URL || cfg.url;
  if (!url) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try { url = (await rl.question('Nixre URL (https://…): ')).trim(); } finally { rl.close(); }
  }
  url = String(url || '').replace(/\/+$/, '');
  if (!url) throw new CliError('A Nixre URL is required.');

  let token = globals.token || process.env.NIXRE_TOKEN;
  if (!token) {
    token = await promptHidden('Personal access token (nxp_…): ');
  }
  if (!token) throw new CliError('No token provided.', { hint: 'Mint one under Settings → Access Tokens in the Nixre UI.' });

  const api = makeApi({ url, token });
  const user = await api.get('/user');
  saveConfig({ ...cfg, url, token });
  console.log(`${green('✓')} Logged in as ${bold(user.uid)} (${user.email || 'no email'}) at ${cyan(url)}`);
  console.log(dim(`  config saved to ${configFile()}`));
}

async function cmdLogout() {
  const cfg = loadConfig();
  delete cfg.token;
  saveConfig(cfg);
  console.log(`${green('✓')} Token removed from ${configFile()}`);
}

async function cmdWhoami({ api, globals }) {
  const user = await api.get('/user');
  if (globals.json) return printJson(user);
  console.log(`${bold(user.uid)}  ${user.email || ''}${user.admin ? `  ${magenta('admin')}` : ''}`);
  if (user.display_name) console.log(dim(`  ${user.display_name}`));
}

async function cmdConfig({ globals }) {
  const cfg = loadConfig();
  const url = globals.url || process.env.NIXRE_URL || cfg.url || '';
  const token = globals.token || process.env.NIXRE_TOKEN || cfg.token || '';
  const out = {
    config_file: configFile(),
    url: url || null,
    token_source: globals.token ? 'flag' : process.env.NIXRE_TOKEN ? 'env' : cfg.token ? 'config' : null,
    token: maskToken(token),
  };
  if (globals.json) return printJson(out);
  printTable(['KEY', 'VALUE'], [
    ['config', out.config_file],
    ['url', out.url || dim('(unset)')],
    ['token', `${out.token} ${out.token_source ? dim(`(${out.token_source})`) : ''}`],
  ]);
}

async function cmdDoctor({ globals, target }) {
  const lines = [];
  const check = (label, ok, detail = '') => {
    lines.push([ok ? green('✓') : red('✗'), label, dim(detail)]);
    return ok;
  };
  let okAll = true;
  okAll = check('URL configured', Boolean(target.url), target.url || 'set NIXRE_URL or run `nixre login`') && okAll;
  okAll = check('Token configured', Boolean(target.token), target.token ? maskToken(target.token) : 'run `nixre login`') && okAll;
  if (target.url && target.token) {
    try {
      const api = makeApi(target);
      const user = await api.get('/user');
      okAll = check('Authenticated', true, `${user.uid}${user.admin ? ' (admin)' : ''}`) && okAll;
      try {
        const spaces = await api.get('/spaces');
        okAll = check('List spaces', true, `${spaces.length} space(s)`) && okAll;
      } catch (e) { okAll = check('List spaces', false, e.message) && okAll; }
      try {
        const services = await api.get('/deployments/overview');
        okAll = check('Deployments overview', true, `${services.length} service(s)`) && okAll;
      } catch (e) { okAll = check('Deployments overview', false, e.message) && okAll; }
    } catch (e) {
      okAll = check('Authenticated', false, e.message) && okAll;
    }
  }
  if (globals.json) return printJson({ ok: okAll, checks: lines.map((l) => `${stripAnsi(l[0])} ${l[1]} ${stripAnsi(l[2])}`) });
  for (const l of lines) console.log(`${l[0]} ${padEnd(l[1], 22)} ${l[2]}`);
  if (!okAll) process.exitCode = 1;
}

async function cmdSpacesLs({ api, globals }) {
  const spaces = await api.get('/spaces');
  if (globals.json) return printJson(spaces);
  printTable(['UID', 'VISIBILITY', 'PERSONAL', 'DESCRIPTION'], spaces.map((s) => [
    bold(s.uid), s.is_public ? 'public' : dim('private'), s.is_personal ? 'yes' : '', s.description || '',
  ]));
}

async function cmdReposLs({ api, globals, flags }) {
  const spaces = flags.space ? [flags.space] : (await api.get('/spaces')).map((s) => s.uid);
  const lists = await Promise.all(spaces.map((uid) =>
    api.get(`/spaces/${encodeURIComponent(uid)}/repos`).then((r) => (Array.isArray(r) ? r : r?.repos || []).map((x) => ({ ...x, space: x.space || uid })))
      .catch(() => [])));
  const repos = lists.flat();
  if (globals.json) return printJson(repos);
  if (!repos.length) { console.log(dim('No repositories.')); return; }
  repos.sort((a, b) => `${a.space}/${a.uid}`.localeCompare(`${b.space}/${b.uid}`));
  printTable(['REPO', 'VISIBILITY', 'BRANCH', 'DESCRIPTION'], repos.map((r) => [
    `${r.space}/${r.uid}`, r.is_public ? 'public' : dim('private'), r.default_branch || 'main', r.description || '',
  ]));
}

async function cmdRepoCreate({ api, globals, args, flags }) {
  const who = args[0];
  if (!who || !who.includes('/')) throw new CliError('Usage: nixre repo create <space>/<name> [--private] [--description TEXT]');
  const [space, name] = who.split('/');
  const body = {
    parent_ref: space,
    uid: name,
    description: flags.description || '',
    is_public: !(flags.private === true || flags.private === 'true'),
    readme: flags.readme === true,
    default_branch: flags.branch || 'main',
  };
  const repo = await api.post('/repos', body);
  if (globals.json) return printJson(repo);
  const host = api.url.replace(/^https?:\/\//, '');
  console.log(`${green('✓')} Created ${bold(`${space}/${repo.uid || name}`)} ${repo.is_public ? '' : dim('(private)')}`);
  console.log(`  clone: ${cyan(`${api.url}/git/${space}/${repo.uid || name}.git`)}`);
  console.log(dim(`  git remote add origin ${api.url}/git/${space}/${repo.uid || name}.git`));
  void host;
}

async function cmdCat({ api, globals, args, flags }) {
  const { space, repo, rest } = parseRepoArgs(args, { allowService: false });
  const file = rest[0];
  if (!file) throw new CliError('Usage: nixre cat <space>/<repo> <path> [--ref REF]');
  const text = await api.get(`/repos/${encodeURIComponent(space)}/${encodeURIComponent(repo)}/+/raw/${file.split('/').map(encodeURIComponent).join('/')}`, {
    query: { git_ref: flags.ref }, expect: 'text',
  });
  process.stdout.write(text);
  if (!text.endsWith('\n')) process.stdout.write('\n');
}

// ---- deploy -----------------------------------------------------------------

function printServiceLine(s) {
  const state = s.live ? green('live') : s.alert ? red('failed') : fmtStatus(s.status);
  return `${bold(s.name)} ${dim(`#${s.id}`)}  ${state}  ${dim(`:${s.container_port}`)}`;
}

async function cmdDeployLs({ api, globals, flags }) {
  const services = await api.get('/deployments/overview');
  const rows = (Array.isArray(services) ? services : []).filter((s) => !flags.space || s.space === flags.space);
  if (globals.json) return printJson(rows);
  if (!rows.length) { console.log(dim('No deployment services.')); return; }
  printTable(['SERVICE', 'REPO', 'STATUS', 'PORT', 'CPU', 'MEM', 'REQ/24H', 'LATEST', 'DOMAINS'], rows.map((s) => {
    const state = s.live ? green('live') : s.alert ? red('failed') : fmtStatus(s.status);
    const latest = s.current ? `${fmtStatus(s.current.status)} ${dim(s.current.short_sha || '')}` : dim('—');
    const domains = (s.unverified_domains?.length ? yellow(`${s.unverified_domains.length} unverified`) : '');
    return [bold(s.name), `${s.space}/${s.repo_uid}`, state, String(s.container_port), fmtCpu(s.cpu_nano_cpus), fmtBytes(s.memory_bytes), String(s.requests_24h ?? 0), latest, domains];
  }));
}

async function cmdDeployShow({ api, globals, args }) {
  const { space, repo, service } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy show <space>/<repo> <service>');
  const svc = await fetchService(api, space, repo, service);
  const base = svcPath(space, repo, svc.id);
  const [deployments, domains] = await Promise.all([
    api.get(`${base}/deployments`, { query: { limit: 5 } }).catch(() => []),
    api.get(`${base}/domains`).catch(() => []),
  ]);
  const latest = Array.isArray(deployments) ? deployments[0] : null;
  if (globals.json) return printJson({ ...svc, latest, domains });
  const state = svc.status === 'running' && latest?.status === 'live' ? green('live') : fmtStatus(svc.status);
  console.log(`${bold(svc.name)} ${dim(`#${svc.id}`)}  ${state}  ${dim(`${space}/${repo}`)}`);
  console.log(`  build     ${svc.root_dir}/${svc.dockerfile_path} ${dim(`(branch ${svc.branch})`)}`);
  console.log(`  port      ${svc.container_port}`);
  console.log(`  limits    ${fmtCpu(svc.cpu_nano_cpus)} · ${fmtBytes(svc.memory_bytes)}`);
  console.log(`  auto      ${svc.auto_deploy ? 'deploy on push' : 'manual'}`);
  console.log(`  state     desired=${svc.desired_state}`);
  if (svc.runtime_options?.health_path) console.log(`  health    ${svc.runtime_options.health_path}${svc.runtime_options.health_timeout_ms ? ` (${svc.runtime_options.health_timeout_ms}ms)` : ''}`);
  if (svc.internal_hosts?.length) console.log(`  hosts     ${svc.internal_hosts.join(', ')}`);
  if (Array.isArray(domains) && domains.length) {
    console.log(`  domains   ${domains.map((d) => `${d.domain} ${dim(`[${d.kind}${d.verified ? '' : ', unverified'}]`)}`).join(', ')}`);
  } else {
    console.log(`  domains   ${dim('none')}`);
  }
  if (latest) {
    console.log(`  latest    ${fmtStatus(latest.status)} ${dim(`#${latest.id} ${latest.short_sha || ''} ${latest.ref || ''} · ${ago(latest.started)}`)}${latest.serving ? ` ${green('(serving)')}` : ''}`);
    if (latest.error) console.log(`  error     ${red(String(latest.error).slice(0, 300))}`);
  }
}

async function cmdDeployCreate({ api, globals, args, flags }) {
  const { space, repo, service: name } = parseRepoArgs(args);
  if (!name) throw new CliError('Usage: nixre deploy create <space>/<repo> <name> --port PORT [options]');
  if (flags.port == null) throw new CliError('Missing --port (the port your app listens on inside the container).');
  const env = { ...(flags['env-file'] ? parseEnvText(await readFileOrStdin(flags['env-file'])) : {}), ...parseKeyValues(flags.env) };
  const body = {
    name,
    root_dir: flags['root-dir'] || '.',
    dockerfile_path: flags.dockerfile || 'Dockerfile',
    container_port: Number(flags.port),
    auto_deploy: flags['auto-deploy'] !== false,
    cpu_cores: flags.cpu != null ? Number(flags.cpu) : 1,
    memory_mb: flags.memory != null ? Number(flags.memory) : 512,
  };
  if (flags.branch) body.branch = flags.branch;
  if (flags['health-path'] || flags['health-timeout'] != null) {
    body.runtime_options = {};
    if (flags['health-path']) body.runtime_options.health_path = flags['health-path'];
    if (flags['health-timeout'] != null) body.runtime_options.health_timeout_ms = Number(flags['health-timeout']);
  }
  if (Object.keys(env).length) body.env = env;
  const svc = await api.post(svcPath(space, repo), body);
  if (globals.json) return printJson(svc);
  console.log(`${green('✓')} Created service ${bold(svc.name)} ${dim(`#${svc.id}`)} in ${space}/${repo}`);
  console.log(`  port ${svc.container_port} · ${fmtCpu(svc.cpu_nano_cpus)} · ${fmtBytes(svc.memory_bytes)} · ${svc.auto_deploy ? 'auto-deploy' : 'manual'} · branch ${svc.branch}`);
  if (svc.internal_hosts?.length) console.log(`  hosts: ${svc.internal_hosts.join(', ')}`);
  if (flags.deploy) {
    await runDeployAndWatch(api, { space, repo, svc, follow: true, ref: undefined, globals });
  } else {
    console.log(dim(`  next: nixre deploy run ${space}/${repo} ${svc.name}`));
  }
}

async function cmdDeploySet({ api, globals, args, flags }) {
  const { space, repo, service } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy set <space>/<repo> <service> [options]');
  const svc = await fetchService(api, space, repo, service);
  const patch = {};
  if (flags.cpu != null) patch.cpu_nano_cpus = Math.round(Number(flags.cpu) * 1e9);
  if (flags.memory != null) patch.memory_bytes = Math.round(Number(flags.memory) * 1024 * 1024);
  if (flags.port != null) patch.container_port = Number(flags.port);
  if (flags.branch) patch.branch = flags.branch;
  if (flags['root-dir']) patch.root_dir = flags['root-dir'];
  if (flags.dockerfile) patch.dockerfile_path = flags.dockerfile;
  if (flags['auto-deploy'] !== undefined) patch.auto_deploy = Boolean(flags['auto-deploy']);
  if (flags['desired-state']) patch.desired_state = flags['desired-state'];
  const env = { ...(flags['env-file'] ? parseEnvText(await readFileOrStdin(flags['env-file'])) : {}), ...parseKeyValues(flags.env) };
  for (const k of flags['rm-env'] || []) env[k] = null;
  if (Object.keys(env).length) patch.env = env;
  if (flags['health-path'] || flags['health-timeout'] != null) {
    // runtime_options is replaced wholesale — merge with what the service has
    const cur = svc.runtime_options || {};
    patch.runtime_options = {
      ...cur,
      ...(flags['health-path'] ? { health_path: flags['health-path'] } : {}),
      ...(flags['health-timeout'] != null ? { health_timeout_ms: Number(flags['health-timeout']) } : {}),
    };
  }
  if (!Object.keys(patch).length) throw new CliError('Nothing to change. Pass one of --cpu --memory --port --branch --root-dir --dockerfile --auto-deploy --desired-state --health-path --health-timeout --env --rm-env.');
  const out = await api.patch(svcPath(space, repo, svc.id), patch);
  if (globals.json) return printJson(out);
  console.log(`${green('✓')} Updated ${bold(svc.name)} ${dim(`#${svc.id}`)}: ${Object.keys(patch).join(', ')}`);
}

async function cmdDeployRm({ api, globals, args, flags }) {
  const { space, repo, service } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy rm <space>/<repo> <service> [--yes]');
  const svc = await fetchService(api, space, repo, service);
  if (!flags.yes && !(await confirm(`Delete service "${svc.name}" (#${svc.id}) and its deployment history from ${space}/${repo}?`))) {
    throw new CliError('Aborted.');
  }
  await api.del(svcPath(space, repo, svc.id));
  if (globals.json) return printJson({ deleted: svc.id });
  console.log(`${green('✓')} Deleted service ${bold(svc.name)} ${dim(`#${svc.id}`)}`);
}

async function cmdDeployDockerfiles({ api, globals, args, flags }) {
  const { space, repo } = parseRepoArgs(args, { allowService: false });
  const out = await api.get(`/repos/${encodeURIComponent(space)}/${encodeURIComponent(repo)}/+/deployments/dockerfiles`, {
    query: { root_dir: flags['root-dir'] || '.', ref: flags.ref },
  });
  if (globals.json) return printJson(out);
  const files = Array.isArray(out) ? out : (out?.dockerfiles || out?.files || []);
  if (!files.length) { console.log(dim('No Dockerfiles found.')); return; }
  for (const f of files) console.log(typeof f === 'string' ? f : (f.file || f.path || JSON.stringify(f)));
}

async function cmdDeployHistory({ api, globals, args, flags }) {
  const { space, repo, service } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy history <space>/<repo> <service> [--limit N]');
  const svc = await fetchService(api, space, repo, service);
  const list = await api.get(`${svcPath(space, repo, svc.id)}/deployments`, { query: { limit: flags.limit || 15 } });
  if (globals.json) return printJson(list);
  const rows = Array.isArray(list) ? list : [];
  if (!rows.length) { console.log(dim('No deployments yet.')); return; }
  printTable(['ID', 'STATUS', 'SHA', 'REF', 'TRIGGER', 'STARTED', 'DUR', 'SERVING', 'MESSAGE'], rows.map((d) => [
    `#${d.id}`, fmtStatus(d.status), d.short_sha || '', d.ref || '', d.trigger || '', ago(d.started), fmtDuration(d.duration_ms),
    d.serving ? green('●') : '', (d.message || d.error || '').slice(0, 48),
  ]));
}

/** Watch a service's deploy events via SSE; returns the terminal status event. */
async function watchEvents(api, space, repo, svcId, { deploymentId, timeoutMs = 15 * 60_000, showLogs = true } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const url = `${api.base}${svcPath(space, repo, svcId)}/events`;
  const terminal = new Set(['live', 'failed', 'cancelled', 'superseded']);
  let final = null;
  try {
    for await (const evt of sseEvents(url, api.headers(), ctrl.signal)) {
      if (!evt || typeof evt !== 'object') continue;
      if (evt.type === 'log') {
        if (showLogs) printLogEvent(evt);
      } else if (evt.type === 'status') {
        if (deploymentId && evt.deploymentId && Number(evt.deploymentId) !== Number(deploymentId)) continue;
        if (evt.status && terminal.has(evt.status)) {
          final = evt;
          break;
        }
      }
    }
  } catch (e) {
    if (!final) throw e;
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
  return final;
}

function printLogEvent(evt) {
  const phase = evt.phase ? dim(`[${evt.phase}] `) : '';
  for (const line of String(evt.line ?? '').split('\n')) {
    console.log(`${phase}${line}`);
  }
}

async function fetchFailureLog(api, space, repo, svcId, deploymentId) {
  try {
    const text = await api.get(`${svcPath(space, repo, svcId)}/deployments/${deploymentId}/log`, {
      query: { stream: 'all', tail: 60 }, expect: 'text',
    });
    if (text && text.trim()) {
      console.log(dim('--- log tail ---'));
      console.log(text.trimEnd());
      console.log(dim('--- end ---'));
    }
  } catch { /* best effort */ }
}

async function runDeployAndWatch(api, { space, repo, svc, follow, ref, globals }) {
  const res = await api.post(`${svcPath(space, repo, svc.id)}/deploy`, ref ? { ref } : {});
  const deploymentId = res?.deploymentId ?? res?.deployment?.id ?? res?.id;
  if (globals.json) printJson(res);
  else console.log(`${cyan('▶')} deploy ${bold(`#${deploymentId}`)} queued for ${bold(svc.name)}${ref ? ` (ref ${ref})` : ''}`);
  if (!follow) return 0;
  let final = null;
  try {
    final = await watchEvents(api, space, repo, svc.id, { deploymentId, showLogs: !globals.json });
  } catch (e) {
    console.error(dim(`(events stream unavailable: ${e.message}) — falling back to polling`));
    final = await pollDeployment(api, space, repo, svc.id, deploymentId);
  }
  if (!final) {
    console.error(red('Deploy did not finish in time (watch aborted).'));
    return 2;
  }
  if (final.status === 'live') {
    if (!globals.json) console.log(`${green('✓')} live ${dim(`#${deploymentId}`)}`);
    return 0;
  }
  if (!globals.json) {
    console.error(`${red('✗')} ${final.status} ${dim(`#${deploymentId}`)}${final.error ? ` — ${final.error}` : ''}`);
    await fetchFailureLog(api, space, repo, svc.id, deploymentId);
  }
  return 2;
}

async function pollDeployment(api, space, repo, svcId, deploymentId) {
  const terminal = new Set(['live', 'failed', 'cancelled', 'superseded']);
  for (let i = 0; i < 300; i++) {
    const d = await api.get(`${svcPath(space, repo, svcId)}/deployments/${deploymentId}`).catch(() => null);
    if (d && terminal.has(d.status)) return { type: 'status', status: d.status, deploymentId, error: d.error };
    await new Promise((r) => setTimeout(r, 2500));
  }
  return null;
}

async function cmdDeployRun({ api, globals, args, flags }) {
  const { space, repo, service } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy run <space>/<repo> <service> [--ref REF] [--no-follow]');
  const svc = await fetchService(api, space, repo, service);
  const code = await runDeployAndWatch(api, { space, repo, svc, follow: flags.follow !== false, ref: flags.ref, globals });
  if (code) process.exitCode = code;
}

async function cmdDeployLogs({ api, globals, args, flags }) {
  const { space, repo, service } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy logs <space>/<repo> <service> [--deployment ID|latest|failed] [--stream build|runtime|all] [--tail N] [--follow]');
  const svc = await fetchService(api, space, repo, service);
  const base = svcPath(space, repo, svc.id);
  if (flags.follow) {
    const ctrl = new AbortController();
    const stop = () => ctrl.abort();
    process.once('SIGINT', stop);
    try {
      for await (const evt of sseEvents(`${api.base}${base}/events`, api.headers(), ctrl.signal)) {
        if (evt?.type === 'log') printLogEvent(evt);
        if (evt?.type === 'status') console.log(dim(`— ${evt.status}${evt.deploymentId ? ` #${evt.deploymentId}` : ''} —`));
      }
    } catch (e) {
      if (!/abort/i.test(String(e?.name || e?.message))) throw e;
    }
    return;
  }
  const tail = flags.tail != null ? Number(flags.tail) : 200;
  if (flags.deployment) {
    const stream = flags.stream || 'all';
    try {
      const text = await api.get(`${base}/deployments/${encodeURIComponent(flags.deployment)}/log`, {
        query: { stream, tail, format: flags.format || 'text' }, expect: 'text',
      });
      process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        throw new CliError(e.message, { hint: `Try --deployment latest or --deployment failed.` });
      }
      throw e;
    }
    return;
  }
  try {
    const text = await api.get(`${base}/logs`, { query: { tail, format: flags.format || 'text' }, expect: 'text' });
    process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      throw new CliError(e.message, { hint: 'No running container — try `nixre deploy logs <repo> <service> --deployment latest --stream all`.' });
    }
    throw e;
  }
}

async function cmdDeployDepAction({ api, globals, args, flags }, action) {
  const { space, repo, service, rest } = parseRepoArgs(args);
  if (!service) throw new CliError(`Usage: nixre deploy ${action} <space>/<repo> <service> [deployment]`);
  const svc = await fetchService(api, space, repo, service);
  const depId = rest[0] || 'latest';
  const path = `${svcPath(space, repo, svc.id)}/deployments/${encodeURIComponent(depId)}/${action}`;
  const out = await api.post(path, {});
  if (globals.json) return printJson(out);
  const newId = out?.deploymentId ?? out?.deployment?.id ?? out?.id;
  console.log(`${green('✓')} ${action} → ${newId ? `deployment #${newId}` : 'ok'} ${dim(`(${depId})`)}`);
  if (flags.follow && (action === 'redeploy' || action === 'rollback') && newId) {
    const final = await watchEvents(api, space, repo, svc.id, { deploymentId: newId, showLogs: true }).catch(() => null);
    if (final) console.log(`${final.status === 'live' ? green('✓') : red('✗')} ${final.status} ${dim(`#${newId}`)}${final.error ? ` — ${final.error}` : ''}`);
    else console.error(red('Deploy did not finish (watch aborted).'));
  }
}

async function cmdDeployEnvLs({ api, globals, args }) {
  const { space, repo, service } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy env ls <space>/<repo> <service>');
  const svc = await fetchService(api, space, repo, service);
  const list = await api.get(`${svcPath(space, repo, svc.id)}/env`);
  if (globals.json) return printJson(list);
  const rows = Array.isArray(list) ? list : (list?.env || list?.vars || []);
  if (!rows.length) { console.log(dim('No environment variables set.')); return; }
  printTable(['KEY', 'UPDATED'], rows.map((e) => [
    e.key || e.name, e.updated ? ago(e.updated) : dim('—'),
  ]));
  console.log(dim('  values are hidden — use `nixre deploy env get <repo> <service> KEY --reveal`'));
}

async function cmdDeployEnvGet({ api, globals, args, flags }) {
  const { space, repo, service, rest } = parseRepoArgs(args);
  const key = rest[0];
  if (!service || !key) throw new CliError('Usage: nixre deploy env get <space>/<repo> <service> KEY [--reveal]');
  const svc = await fetchService(api, space, repo, service);
  if (!flags.reveal) throw new CliError('Refusing to print a secret without --reveal.', { hint: `nixre deploy env get ${space}/${repo} ${svc.name} ${key} --reveal` });
  const out = await api.get(`${svcPath(space, repo, svc.id)}/env/${encodeURIComponent(key)}/reveal`);
  if (globals.json) return printJson(out);
  console.log(out?.value ?? '');
}

async function cmdDeployEnvSet({ api, globals, args, flags }) {
  const { space, repo, service, rest } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy env set <space>/<repo> <service> KEY=VALUE ... [--from-file .env] [--rm-env KEY]');
  const svc = await fetchService(api, space, repo, service);
  const env = { ...(flags['from-file'] ? parseEnvText(await readFileOrStdin(flags['from-file'])) : {}), ...parseKeyValues(rest) };
  for (const k of flags['rm-env'] || []) env[k] = null;
  if (!Object.keys(env).length) throw new CliError('No variables given.');
  const out = await api.patch(svcPath(space, repo, svc.id), { env });
  if (globals.json) return printJson(out);
  const keys = Object.keys(env);
  console.log(`${green('✓')} Set ${keys.filter((k) => env[k] !== null).length} variable(s)${keys.some((k) => env[k] === null) ? `, removed ${keys.filter((k) => env[k] === null).length}` : ''} on ${bold(svc.name)} — applies on the next deploy`);
}

async function cmdDeployEnvRm({ api, globals, args }) {
  const { space, repo, service, rest } = parseRepoArgs(args);
  const key = rest[0];
  if (!service || !key) throw new CliError('Usage: nixre deploy env rm <space>/<repo> <service> KEY');
  const svc = await fetchService(api, space, repo, service);
  await api.del(`${svcPath(space, repo, svc.id)}/env/${encodeURIComponent(key)}`);
  if (globals.json) return printJson({ removed: key });
  console.log(`${green('✓')} Removed ${key} from ${bold(svc.name)}`);
}

async function findDomain(api, space, repo, svc, ref) {
  const list = await api.get(`${svcPath(space, repo, svc.id)}/domains`);
  const domains = Array.isArray(list) ? list : (list?.domains || []);
  const hit = domains.find((d) => String(d.id) === String(ref) || d.domain === ref);
  if (!hit) throw new CliError(`No domain "${ref}" on ${svc.name}.`, { hint: domains.length ? `Domains: ${domains.map((d) => d.domain).join(', ')}` : 'No domains attached.' });
  return hit;
}

async function cmdDeployDomain({ api, globals, args, flags, sub }) {
  const { space, repo, service, rest } = parseRepoArgs(args);
  if (!service) throw new CliError(`Usage: nixre deploy domain ${sub} <space>/<repo> <service> …`);
  const svc = await fetchService(api, space, repo, service);
  const base = svcPath(space, repo, svc.id);

  if (sub === 'ls') {
    const list = await api.get(`${base}/domains`);
    const domains = Array.isArray(list) ? list : (list?.domains || []);
    if (globals.json) return printJson(domains);
    if (!domains.length) { console.log(dim('No domains attached.')); return; }
    printTable(['ID', 'DOMAIN', 'KIND', 'VERIFIED', 'DNS', 'TARGET'], domains.map((d) => [
      String(d.id), bold(d.domain), d.kind || '', d.verified ? green('yes') : yellow('no'),
      d.dns?.status || (d.dns?.auto ? 'auto' : '—'), d.dns?.target || '',
    ]));
    return;
  }

  if (sub === 'add') {
    const host = rest[0];
    if (!host) throw new CliError('Usage: nixre deploy domain add <space>/<repo> <service> HOST [--kind tunnel|caddy]');
    const body = { domain: host, kind: flags.kind || 'tunnel', ...(flags['confirm-tls-depth'] ? { confirm: true } : {}) };
    let out;
    try {
      out = await api.post(`${base}/domains`, body);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === 'TLS_DEPTH_CONFIRMATION') {
        throw new CliError(e.message, { hint: 'Re-run with --confirm-tls-depth to attach it anyway (TLS will likely be broken).' });
      }
      throw e;
    }
    if (globals.json) return printJson(out);
    console.log(`${green('✓')} Attached ${bold(out.domain || host)} (${out.kind || body.kind}) — ${out.verified ? green('verified') : yellow('pending verification')}`);
    if (out.dns?.status === 'created') console.log(`  ${green('auto DNS')}: ${out.dns.target}`);
    const rows = out.guidance?.dns || [];
    if (rows.length && !out.verified) {
      console.log(dim('  publish these DNS records, then `nixre deploy domain verify ' + `${space}/${repo} ${svc.name} ${host}` + '`:'));
      printTable(['TYPE', 'NAME', 'VALUE'], rows.map((r) => [r.type || '', r.name || '', r.value || r.target || '']));
    }
    return;
  }

  if (sub === 'verify') {
    const host = rest[0];
    if (!host) throw new CliError('Usage: nixre deploy domain verify <space>/<repo> <service> HOST [--force]');
    const d = await findDomain(api, space, repo, svc, host);
    const out = await api.post(`${base}/domains/${d.id}/verify`, flags.force ? { force: true } : {});
    if (globals.json) return printJson(out);
    console.log(out?.verified ? `${green('✓')} ${d.domain} verified` : `${yellow('…')} ${d.domain} not verified yet${out?.message ? ` — ${out.message}` : ''}`);
    if (out?.guidance?.dns?.length && !out.verified) {
      printTable(['TYPE', 'NAME', 'VALUE'], out.guidance.dns.map((r) => [r.type || '', r.name || '', r.value || r.target || '']));
    }
    return;
  }

  if (sub === 'dns') {
    const host = rest[0];
    if (!host) throw new CliError('Usage: nixre deploy domain dns <space>/<repo> <service> HOST');
    const d = await findDomain(api, space, repo, svc, host);
    const out = await api.post(`${base}/domains/${d.id}/dns`, {});
    if (globals.json) return printJson(out);
    console.log(JSON.stringify(out));
    return;
  }

  if (sub === 'rm') {
    const host = rest[0];
    if (!host) throw new CliError('Usage: nixre deploy domain rm <space>/<repo> <service> HOST');
    const d = await findDomain(api, space, repo, svc, host);
    await api.del(`${base}/domains/${d.id}`);
    if (globals.json) return printJson({ removed: d.domain });
    console.log(`${green('✓')} Detached ${bold(d.domain)} from ${bold(svc.name)}`);
    return;
  }

  throw new CliError(`Unknown domain subcommand "${sub}".`);
}

async function cmdDeployEvents({ api, args }) {
  const { space, repo, service } = parseRepoArgs(args);
  if (!service) throw new CliError('Usage: nixre deploy events <space>/<repo> <service>');
  const svc = await fetchService(api, space, repo, service);
  const ctrl = new AbortController();
  process.once('SIGINT', () => ctrl.abort());
  try {
    for await (const evt of sseEvents(`${api.base}${svcPath(space, repo, svc.id)}/events`, api.headers(), ctrl.signal)) {
      if (evt?.type === 'log') printLogEvent(evt);
      else console.log(dim(JSON.stringify(evt)));
    }
  } catch (e) {
    if (!/abort/i.test(String(e?.name || e?.message))) throw e;
  }
}

// ---------------------------------------------------------------------------
// Command tree (also drives --help)
// ---------------------------------------------------------------------------

const O = (type, desc, extra = {}) => ({ type, desc, ...extra });

const TREE = {
  name: 'nixre',
  usage: 'nixre [--url URL] [--token TOKEN] [--json] <command> [subcommand] [options]',
  desc: 'CLI for a self-hosted Nixre instance (forge + deployments).',
  children: {
    login: {
      summary: 'Save a personal access token and verify it',
      options: {
        url: O('string', 'Nixre instance URL (else NIXRE_URL / config)'),
        token: O('string', 'Personal access token (else NIXRE_TOKEN / prompt)'),
      },
      run: cmdLogin,
    },
    logout: { summary: 'Remove the saved token', run: cmdLogout },
    whoami: { summary: 'Show the authenticated user', run: cmdWhoami },
    doctor: { summary: 'Check URL, token, and API reachability', run: cmdDoctor },
    config: { summary: 'Show the active configuration', run: cmdConfig },
    spaces: {
      summary: 'List spaces',
      children: { ls: { summary: 'List spaces', run: cmdSpacesLs, alias: ['list'] } },
    },
    repos: {
      summary: 'List repositories',
      children: { ls: { summary: 'List repositories [--space SPACE]', options: { space: O('string', 'Only this space') }, run: cmdReposLs, alias: ['list'] } },
    },
    repo: {
      summary: 'Repository actions',
      children: {
        create: {
          summary: 'Create a repository',
          args: '<space>/<name>',
          options: {
            description: O('string', 'Repository description'),
            private: O('boolean', '(default) private repository'),
            public: O('boolean', 'public repository'),
            readme: O('boolean', 'create an initial README (default: no, so you can push)'),
            branch: O('string', 'default branch (default main)'),
          },
          run: async (ctx) => {
            // --public flips the default; keep --private as the default behaviour
            const pub = ctx.flags.public === true;
            await cmdRepoCreate({ ...ctx, flags: { ...ctx.flags, private: !pub } });
          },
        },
      },
    },
    cat: {
      summary: 'Print a file from a repository',
      args: '<space>/<repo> <path>',
      options: { ref: O('string', 'git ref (default: repo default branch)') },
      run: cmdCat,
    },
    deploy: {
      summary: 'Deployment services',
      children: {
        ls: { summary: 'List deployment services [--space SPACE]', options: { space: O('string', 'Filter by space') }, run: cmdDeployLs, alias: ['list'] },
        show: { summary: 'Show one service (config, latest deploy, domains)', args: '<space>/<repo> <service>', run: cmdDeployShow },
        create: {
          summary: 'Create a deployment service',
          args: '<space>/<repo> <name>',
          options: {
            port: O('number', 'container port the app listens on (required)'),
            'root-dir': O('string', 'build context inside the repo (default .)'),
            dockerfile: O('string', 'Dockerfile path relative to root-dir (default Dockerfile)'),
            branch: O('string', 'branch to deploy (default repo default branch)'),
            cpu: O('number', 'CPU cores cap (default 1)'),
            memory: O('number', 'memory cap in MB (default 512)'),
            'auto-deploy': O('boolean', 'deploy on push (default true; use --no-auto-deploy to disable)'),
            'health-path': O('string', 'HTTP health probe path (default /)'),
            'health-timeout': O('number', 'health probe timeout ms'),
            env: O('list', 'KEY=VALUE (repeatable)'),
            'env-file': O('string', 'read env vars from a .env file'),
            deploy: O('boolean', 'trigger the first deployment right after creating'),
          },
          run: cmdDeployCreate,
        },
        set: {
          summary: 'Change a service (limits, port, auto-deploy, env, runtime options)',
          args: '<space>/<repo> <service>',
          options: {
            cpu: O('number', 'CPU cores cap'), memory: O('number', 'memory cap MB'),
            port: O('number', 'container port'), branch: O('string', 'branch'),
            'root-dir': O('string', 'build context'), dockerfile: O('string', 'Dockerfile path'),
            'auto-deploy': O('boolean', 'deploy on push (use --no-auto-deploy to disable)'),
            'desired-state': O('string', 'running | stopped'),
            'health-path': O('string', 'health probe path'), 'health-timeout': O('number', 'health probe timeout ms'),
            env: O('list', 'KEY=VALUE (repeatable)'), 'env-file': O('string', 'read env vars from a .env file'),
            'rm-env': O('list', 'remove an env var (repeatable)'),
          },
          run: cmdDeploySet,
        },
        rm: {
          summary: 'Delete a service and its deployment history',
          args: '<space>/<repo> <service>',
          options: { yes: O('boolean', 'skip the confirmation') },
          run: cmdDeployRm, alias: ['delete'],
        },
        dockerfiles: {
          summary: 'List Dockerfiles in a repository',
          args: '<space>/<repo>',
          options: { 'root-dir': O('string', 'search root'), ref: O('string', 'git ref') },
          run: cmdDeployDockerfiles,
        },
        history: {
          summary: 'Deployment history for a service',
          args: '<space>/<repo> <service>',
          options: { limit: O('number', 'number of deployments (default 15)') },
          run: cmdDeployHistory,
        },
        run: {
          summary: 'Trigger a deploy and follow it to live/failed',
          args: '<space>/<repo> <service>',
          options: { ref: O('string', 'branch/tag/sha to deploy (default service branch)'), follow: O('boolean', 'follow events (default true; --no-follow to return immediately)') },
          run: cmdDeployRun,
        },
        logs: {
          summary: 'Read build/runtime logs (or follow live events)',
          args: '<space>/<repo> <service>',
          options: {
            deployment: O('string', 'latest | failed | <id> — omit for the running container'),
            stream: O('string', 'build | runtime | all (with --deployment)'),
            tail: O('number', 'lines (default 200)'),
            follow: O('boolean', 'stream live build events (SSE)'),
            format: O('string', 'text | json'),
          },
          run: cmdDeployLogs,
        },
        redeploy: { summary: 'Rebuild and redeploy a past deployment', args: '<space>/<repo> <service> [deployment]', options: { follow: O('boolean', 'follow the new deployment') }, run: (ctx) => cmdDeployDepAction(ctx, 'redeploy') },
        rollback: { summary: 'Re-release a past deployment image (no rebuild)', args: '<space>/<repo> <service> [deployment]', options: { follow: O('boolean', 'follow the new deployment') }, run: (ctx) => cmdDeployDepAction(ctx, 'rollback') },
        cancel: { summary: 'Cancel the running deployment', args: '<space>/<repo> <service> [deployment]', run: (ctx) => cmdDeployDepAction(ctx, 'cancel') },
        events: { summary: 'Stream raw deployment events (SSE)', args: '<space>/<repo> <service>', run: cmdDeployEvents },
        env: {
          summary: 'Environment variables (values are encrypted at rest)',
          children: {
            ls: { summary: 'List variable names (values hidden)', args: '<space>/<repo> <service>', run: cmdDeployEnvLs, alias: ['list'] },
            get: { summary: 'Print one variable value', args: '<space>/<repo> <service> KEY', options: { reveal: O('boolean', 'required to print the value') }, run: cmdDeployEnvGet },
            set: {
              summary: 'Set/remove variables (partial merge — other vars untouched)',
              args: '<space>/<repo> <service> KEY=VALUE…',
              options: { 'from-file': O('string', '.env file (or - for stdin)'), 'rm-env': O('list', 'remove variable (repeatable)') },
              run: cmdDeployEnvSet,
            },
            rm: { summary: 'Remove one variable', args: '<space>/<repo> <service> KEY', run: cmdDeployEnvRm, alias: ['delete'] },
          },
        },
        domain: {
          summary: 'Custom domains',
          children: {
            ls: { summary: 'List domains', args: '<space>/<repo> <service>', run: (ctx) => cmdDeployDomain({ ...ctx, sub: 'ls' }), alias: ['list'] },
            add: { summary: 'Attach a domain', args: '<space>/<repo> <service> HOST', options: { kind: O('string', 'tunnel | caddy (default tunnel)'), 'confirm-tls-depth': O('boolean', 'accept the TLS depth risk (multi-level host)') }, run: (ctx) => cmdDeployDomain({ ...ctx, sub: 'add' }) },
            verify: { summary: 'Verify a domain even if DNS was not auto-provisioned', args: '<space>/<repo> <service> HOST', options: { force: O('boolean', 'force verification (admin)') }, run: (ctx) => cmdDeployDomain({ ...ctx, sub: 'verify' }) },
            dns: { summary: 'Retry Cloudflare DNS provisioning for a domain', args: '<space>/<repo> <service> HOST', run: (ctx) => cmdDeployDomain({ ...ctx, sub: 'dns' }) },
            rm: { summary: 'Detach a domain', args: '<space>/<repo> <service> HOST', run: (ctx) => cmdDeployDomain({ ...ctx, sub: 'rm' }), alias: ['delete'] },
          },
        },
      },
    },
  },
};

// ---------------------------------------------------------------------------
// Help rendering
// ---------------------------------------------------------------------------

function nodePath(nodes) {
  return nodes.map((n) => n.name).join(' ');
}

function printHelp(node, chain) {
  const names = chain.map((n) => n.name || 'nixre');
  const full = names.join(' ');
  const head = chain.length === 1 ? 'nixre' : names[names.length - 1];
  const blurb = node.desc || node.summary || '';
  console.log(`${bold(italic(head))}${blurb ? ` — ${blurb}` : ''}`);
  const usage = node.usage || `${full}${node.children ? ' <subcommand>' : ''}${node.args ? ` ${node.args}` : ''}`;
  console.log(dim(usage));
  if (node.children) {
    const entries = Object.entries(node.children).filter(([, c]) => c && !c.hidden);
    console.log('\n' + bold('COMMANDS'));
    const width = Math.max(...entries.map(([k]) => k.length)) + 2;
    for (const [k, c] of entries) {
      const tail = c.children ? dim(` (${Object.keys(c.children).join(', ')})`) : '';
      console.log(`  ${padEnd(bold(k), width)} ${c.summary || ''}${tail}`);
    }
  }
  if (node.options) {
    const entries = Object.entries(node.options);
    console.log('\n' + bold('OPTIONS'));
    for (const [k, o] of entries) {
      const flag = o.type === 'boolean' ? `--${k}` : `--${k} <${o.type === 'number' ? 'n' : o.type === 'list' ? 'value' : 'value'}>`;
      console.log(`  ${padEnd(cyan(flag), 30)} ${o.desc || ''}`);
    }
  }
  console.log('\n' + bold('GLOBAL OPTIONS'));
  console.log(`  ${padEnd(cyan('--url <url>'), 18)} Nixre instance URL (else NIXRE_URL)`);
  console.log(`  ${padEnd(cyan('--token <pat>'), 18)} Personal access token (else NIXRE_TOKEN)`);
  console.log(`  ${padEnd(cyan('--json'), 18)} Machine-readable output`);
  console.log(`  ${padEnd(cyan('--no-color'), 18)} Disable colors`);
  console.log(`  ${padEnd(cyan('--help, -h'), 18)} Show this help`);
  console.log(`  ${padEnd(cyan('--version, -V'), 18)} Print the version`);
  if (chain.length > 1) console.log(`\nRun ${cyan(`${full} <subcommand> --help`)} for details.`);
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

export function extractGlobals(argv) {
  const globals = { json: false, help: false, version: false, url: undefined, token: undefined, noColor: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { rest.push(...argv.slice(i)); break; }
    if (a === '--json') { globals.json = true; continue; }
    if (a === '--help' || a === '-h') { globals.help = true; continue; }
    if (a === '--version' || a === '-V') { globals.version = true; continue; }
    if (a === '--no-color') { globals.noColor = true; continue; }
    if (a === '--url' || a.startsWith('--url=')) {
      globals.url = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i]; continue;
    }
    if (a === '--token' || a.startsWith('--token=')) {
      globals.token = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i]; continue;
    }
    rest.push(a);
  }
  return { globals, rest };
}

function parseNodeArgs(argv, options) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith('--')) { positional.push(a); continue; }
    let name = a.slice(2);
    let inline;
    const eq = name.indexOf('=');
    if (eq >= 0) { inline = name.slice(eq + 1); name = name.slice(0, eq); }
    const opt = options?.[name];
    if (opt?.type === 'boolean') {
      flags[name] = inline === undefined ? true : !(inline === 'false' || inline === '0' || inline === 'no');
      continue;
    }
    if (inline === undefined && name.startsWith('no-')) {
      const base = name.slice(3);
      if (!options?.[name] && (options?.[base]?.type === 'boolean' || options?.[base] === undefined)) { flags[base] = false; continue; }
    }
    if (opt?.type === 'list') {
      const v = inline !== undefined ? inline : argv[++i];
      if (v === undefined) throw new CliError(`--${name} needs a value`);
      (flags[name] ||= []).push(v); continue;
    }
    if (opt && opt.type !== 'boolean') {
      const v = inline !== undefined ? inline : argv[++i];
      if (v === undefined) throw new CliError(`--${name} needs a value`);
      flags[name] = opt.type === 'number' ? Number(v) : v;
      if (opt.type === 'number' && Number.isNaN(flags[name])) throw new CliError(`--${name} must be a number`);
      continue;
    }
    if (inline !== undefined) { flags[name] = inline; continue; }
    // unknown flag on a command that has no option list: still accept booleans
    flags[name] = true;
  }
  return { flags, positional };
}

function resolveNode(pathTokens) {
  let node = TREE;
  const chain = [TREE];
  for (const tok of pathTokens) {
    const kids = node.children || {};
    let key = Object.keys(kids).find((k) => k === tok || (kids[k].alias || []).includes(tok));
    if (!key) return { node, chain, unknown: tok };
    node = kids[key];
    chain.push({ ...node, name: key });
  }
  return { node, chain };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(argv = process.argv.slice(2)) {
  const { globals, rest } = extractGlobals(argv);

  if (globals.version) { console.log(`nixre ${VERSION}`); return 0; }

  // Walk leading tokens down the command tree until a leaf (or unknown token).
  const pathTokens = [];
  const chain = [TREE];
  let node = TREE;
  let unknown = null;
  for (const tok of rest) {
    if (tok.startsWith('-')) break;
    const kids = node.children || {};
    const key = Object.keys(kids).find((k) => k === tok || (kids[k].alias || []).includes(tok));
    if (key) {
      pathTokens.push(key);
      node = kids[key];
      chain.push({ ...node, name: key });
      continue;
    }
    if (node.run) break; // leaf reached; the rest are positional args
    unknown = tok;
    break;
  }

  if (globals.help) { printHelp(node, chain); return 0; }

  if (unknown !== null) {
    throw new CliError(`Unknown command "${unknown}".`, { hint: 'Run `nixre --help`.' });
  }

  if (!node || !node.run) {
    printHelp(node || TREE, chain);
    return 0;
  }

  // Strip the command path tokens from rest to get the command's own argv.
  const consumes = pathTokens.length;
  const cmdArgv = [];
  let consumed = 0;
  for (const tok of rest) {
    if (consumed < consumes && !tok.startsWith('-')) { consumed++; continue; }
    cmdArgv.push(tok);
  }
  const { flags, positional } = parseNodeArgs(cmdArgv, node.options || {});
  const target = resolveTarget(globals);

  const cmdName = pathTokens[0];
  const needsApi = !['login', 'logout', 'config'].includes(cmdName);
  let api = null;
  if (needsApi) {
    if (!target.url) {
      throw new CliError('No Nixre URL configured.', { hint: 'Run `nixre login --url https://your.nixre.host` or set NIXRE_URL.' });
    }
    if (cmdName !== 'doctor' || target.token) api = makeApi({ url: target.url, token: target.token, requireAuth: true });
  }

  const ctx = { globals, flags, args: positional, target, api, cmdName };
  await node.run(ctx);
  return 0;
}

function isCliEntry() {
  try {
    return process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
  } catch { return false; }
}

if (isCliEntry()) {
  main().then((code) => { if (code) process.exitCode = code; }).catch((err) => {
    if (err instanceof CliError) {
      console.error(`${red('error:')} ${err.message}`);
      if (err.hint) console.error(dim(`  ${err.hint}`));
      process.exitCode = err.exitCode || 1;
    } else if (err instanceof ApiError) {
      console.error(`${red('error:')} ${err.message}${err.status ? dim(` (HTTP ${err.status}${err.code ? `, ${err.code}` : ''})`) : ''}`);
      process.exitCode = 1;
    } else {
      console.error(`${red('error:')} ${err?.stack || err}`);
      process.exitCode = 1;
    }
  });
}
