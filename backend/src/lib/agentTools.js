// Agent tools — repo operations the assistant can invoke.
//
// Read-only tools (list_files, read_file, search_code, show_images) work
// against the bare repo on disk via git plumbing and are safe to expose to
// any authenticated user with repo access. run_command uses a Docker sandbox
// (persistent shell + volume per conversation), never the core shell,
// gated behind the caller's per-repo access profile
// (canRunBash / canRunTests; both default on), with
// hard timeouts and output caps. web_search queries the web and is gated
// behind canSearchWeb. The issue tools (list/read/create/comment/update_issue,
// see agentIssueTools.js) work on the hosted repo's tracker with the user's own
// read/write access.
// allowedPaths / blockedPaths restrict which repo files the read tools may
// touch.
//
// Every tool returns { output } or throws; the route maps errors to text.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import { repoDir } from '../git/repo.js';
import { webSearch } from './webSearch.js';
import { isSandboxEnabled, runCommandInSandbox, writeFileInSandbox, readFileInSandbox, agentWorkspaceOperation } from './agentSandbox.js';
import { getDecryptedSecret } from './userSecrets.js';
import { READ_SKILL_SCHEMA, readSkill } from './agentSkills.js';
import { ISSUE_TOOL_SCHEMAS, executeIssueTool } from './agentIssueTools.js';

const exec = promisify(execFile);

async function configureGithubGit(workdir, uid) {
  const token = uid ? await getDecryptedSecret(uid, 'github') : null;
  if (!token || !workdir) return;
  const creds = path.join(workdir, '..', '.github-creds');
  await fs.writeFile(creds, `username=x-access-token\npassword=${token}\n`, { mode: 0o600 });
  await exec('git', [
    '-C', workdir, 'config', 'credential.https://github.com.helper',
    `!f() { cat ${creds} 2>/dev/null; }; f`,
  ]).catch(() => {});
}

const MAX_LIST = 500;
const MAX_FILE_BYTES = 48 * 1024;
const MAX_GREP_MATCHES = 60;

// --- workspace targets ---------------------------------------------------------
//
// Tools run against a pre-resolved workspace passed on `context.workspace`
// ({ kind, dir, ... } from lib/workspaces.js). When absent, legacy behaviour
// applies: git plumbing straight on the hosted bare repo space/repo.

/** Git dir for read tools. Throws a model-actionable error when unrestricted. */
function readGitDir(context, space, repo) {
  if (context?.workspace) {
    if (!context.workspace.dir) {
      throw new Error(
        'No repository is attached in Unrestricted mode — list_files/read_file/search_code need one. Inspect /workspace via run_command instead.',
      );
    }
    return context.workspace.dir;
  }
  return repoDir(space, repo);
}

/** Git dir for clone sources; null when unrestricted (nothing to clone). */
function sourceGitDir(context, space, repo) {
  if (context?.workspace) return context.workspace.dir;
  return repoDir(space, repo);
}

// Unrestricted conversations have no valid segment pair; a resolved workspace
// upstream is authority enough to skip the guard.
function assertTarget(space, repo, context = {}) {
  if (context?.workspace) return;
  assertRepo(space, repo);
}

export const TOOL_SCHEMAS = [
  {
    name: 'list_files',
    description: 'List all file paths in the repository (default branch).',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'read_file',
    description: 'Read a file from the repository (default branch). Returns its text content.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Repo-relative file path' } },
      required: ['path'],
    },
  },
  {
    name: 'search_code',
    description: 'Regex search across all tracked files. Returns matching lines as path:line: text.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Regular expression to search for' } },
      required: ['query'],
    },
  },
  {
    name: 'run_command',
    description:
      'Run a shell command in the Docker agent sandbox (requires a conversation). No local-shell fallback is available. Use for tests, builds and inspection. The workspace persists between calls with the user\'s git identity configured — commit and `git push` to publish changes. Use write_file to create or overwrite files. Output is truncated.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run inside the repo workspace' },
        label: {
          type: 'string',
          description:
            'Mandatory. One short line telling the user what this command does for them, shown instead of the command itself, e.g. "Seeing if remote has changes which I don\'t have" or "Discarding all my local edits".',
        },
      },
      required: ['command', 'label'],
    },
  },
  {
    name: 'write_file',
    description:
      'Create or overwrite a text file in the agent workspace (sandbox or temp clone). Use this instead of cat > / heredocs. Parent directories are created as needed. Not committed to git until the user commits.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repo-relative file path' },
        content: { type: 'string', description: 'Full file contents to write' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'show_images',
    description:
      'Display one or more images in the chat so the user can see them. Pass repo-relative paths (png/jpg/gif/webp). Reads the live sandbox workspace first — screenshots and other files you wrote but have not committed work — then falls back to the hosted repository HEAD. Use it to review UI screenshots you captured and to present visual results.',
    parameters: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Repo-relative image paths to display',
        },
      },
      required: ['paths'],
    },
  },
  {
    name: 'web_search',
    description:
      'Search the web for up-to-date documentation, APIs and fixes. Returns a list of results with title, url and a short snippet. Use when the answer is not in the repository.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The search query' },
        max_results: { type: 'number', description: 'Maximum results (default 8, max 20)' },
      },
      required: ['query'],
    },
  },
  READ_SKILL_SCHEMA,
  ...ISSUE_TOOL_SCHEMAS,
];

// --- safety -----------------------------------------------------------------

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9-_.]{0,62}$/i;

function assertRepo(space, repo) {
  if (!SAFE_SEGMENT.test(space || '') || !SAFE_SEGMENT.test(repo || '')) {
    throw new Error('Invalid repo ref');
  }
}

// Repo-relative paths must be relative, forward-slash, and contain no
// traversal or drive tricks before they ever touch git.
function assertSafePath(p) {
  const s = String(p || '');
  if (!s || s.length > 512 || /[\x00-\x1f\x7f\\]/.test(s)) throw new Error('Invalid path');
  if (s.startsWith('/') || /^[a-zA-Z]:/.test(s)) throw new Error('Invalid path');
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.' || seg === '..' || seg.toLowerCase() === '.git') throw new Error('Invalid path');
  }
  return s;
}

async function git(dir, args, opts = {}) {
  const { stdout } = await exec('git', ['-C', dir, ...args], {
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000,
    ...opts,
  });
  return stdout;
}

// --- path allow/block rules ---------------------------------------------------

// One glob per line (from the repo access profile). `*` matches within a
// segment, `**` crosses `/`, `?` matches a single non-slash char.
function globToRegex(rawGlob) {
  const glob = String(rawGlob || '').slice(0, 256).replace(/\*{3,}/g, '**').replace(/(?:\*\*\/){2,}/g, '**/');
  let re = '';
  let wildcards = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (++wildcards > 16) break;
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++; // '**/' matches zero or more dirs
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

function pathRules(permissions) {
  const lines = key =>
    String(permissions?.[key] || '')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);
  return {
    allowed: lines('allowedPaths').map(globToRegex),
    blocked: lines('blockedPaths').map(globToRegex),
  };
}

function pathAllowed(p, rules) {
  if (rules.blocked.some(re => re.test(p))) return false;
  if (rules.allowed.length > 0 && !rules.allowed.some(re => re.test(p))) return false;
  return true;
}

// --- read-only tools ----------------------------------------------------------

export async function listFiles(space, repo, args, permissions = {}, context = {}) {
  assertTarget(space, repo, context);
  let out;
  const live = context.liveReads ? await agentWorkspaceOperation({ ...context, space, repo }, { op: 'list' }, false) : null;
  try {
    out = live ? live.files.join('\n') : await git(readGitDir(context, space, repo), ['ls-tree', '-r', '--name-only', 'HEAD']);
  } catch (err) {
    return { output: `0 files\n(empty or missing repository: ${err.message || 'no HEAD'})` };
  }
  const rules = pathRules(permissions);
  const files = out.split('\n').filter(Boolean).filter(p => pathAllowed(p, rules));
  const head = files.slice(0, MAX_LIST);
  const suffix = files.length > MAX_LIST ? `\n… ${files.length - MAX_LIST} more (truncated)` : '';
  return { output: `${files.length} files\n${head.join('\n')}${suffix}` };
}

export async function readFile(space, repo, args, permissions = {}, context = {}) {
  assertTarget(space, repo, context);
  const p = assertSafePath(args?.path);
  const rules = pathRules(permissions);
  if (!pathAllowed(p, rules)) throw new Error(`Path '${p}' is outside the allowed paths for this repo`);
  if (context.liveReads) {
    const live = await agentWorkspaceOperation({ ...context, space, repo }, { op: 'read', path: p }, false);
    if (live) {
      if (live.content === null) throw new Error('File not found in the current workspace');
      return { output: live.content };
    }
  }
  const dir = readGitDir(context, space, repo);
  // Reject symlinks / submodules cheaply by checking the tracked mode.
  const ls = await git(dir, ['ls-tree', 'HEAD', '--', p]);
  if (/^160000 /.test(ls)) throw new Error('Refusing to read submodule');
  const { stdout } = await exec('git', ['-C', dir, 'show', `HEAD:${p}`], {
    maxBuffer: MAX_FILE_BYTES + 1024,
    timeout: 15_000,
  });
  const buf = Buffer.from(stdout, 'binary');
  const text = buf.length > MAX_FILE_BYTES
    ? `${buf.subarray(0, MAX_FILE_BYTES).toString('utf8')}\n… (truncated at ${MAX_FILE_BYTES} bytes)`
    : buf.toString('utf8');
  return { output: text };
}

export async function searchCode(space, repo, args, permissions = {}, context = {}) {
  assertTarget(space, repo, context);
  const query = String(args?.query || '');
  if (!query || query.length > 256) throw new Error('Invalid search query');
  if (context.liveReads) {
    const live = await agentWorkspaceOperation({ ...context, space, repo }, { op: 'search', query }, false);
    if (live) {
      const rules = pathRules(permissions);
      const matches = live.matches.filter(line => pathAllowed(line.slice(0, line.indexOf(':')), rules));
      return { output: `${matches.length} matches\n${matches.slice(0, MAX_GREP_MATCHES).join('\n')}` };
    }
  }
  const dir = readGitDir(context, space, repo);
  let out;
  try {
    out = await git(dir, ['grep', '-n', '-I', '-E', '-e', query, 'HEAD']);
  } catch (err) {
    if (err.code === 1) return { output: 'No matches.' }; // git grep: 1 = no matches
    if (err.code === 2) {
      // Bad regex — fall back to a literal search so the model still gets data.
      try {
        out = await git(dir, ['grep', '-n', '-I', '-F', '-e', query, 'HEAD']);
      } catch (err2) {
        if (err2.code === 1) return { output: 'No matches.' };
        throw err2;
      }
    } else {
      throw err;
    }
  }
  const rules = pathRules(permissions);
  const lines = out
    .split('\n')
    .filter(Boolean)
    .filter(line => pathAllowed(line.slice(0, line.indexOf(':')), rules));
  const head = lines.slice(0, MAX_GREP_MATCHES);
  const suffix = lines.length > MAX_GREP_MATCHES ? `\n… ${lines.length - MAX_GREP_MATCHES} more matches (truncated)` : '';
  return { output: `${lines.length} matches\n${head.join('\n')}${suffix}` };
}

// --- run_command (permission-gated) ---------------------------------------------

const BLOCKED = /\brm\s+-rf\s+[/~]|\bmkfs\b|:\(\)\{.*\};:|dd\s+if=\/dev\/[\w]+\s+of=\/dev\/|shutdown|reboot/i;

/** In Plan mode, shell commands must be strictly read-only / research. */
// The `nixre` CLI's mutating verbs (deploy run/create/set/rollback, env set,
// domain add/verify/dns, ...) change live forge state, so Plan mode blocks
// them too; `rm` is already caught above. Read verbs (ls/show/logs/...) pass.
const PLAN_MODE_WRITE_BLOCK = /(?:>|>>|\|\|\s*touch|\btee\b|\bsed\s+-i|\bcp\b|\bmv\b|\brm\b|\bmkdir\b|\brmdir\b|\bchmod\b|\bchown\b|\bgit\s+(?:commit|push|checkout\s+-b|merge|rebase|reset|apply|stash|cherry-pick|clean|branch\s+-[dDmM]|tag)\b|\bnpm\s+(?:install|i|ci|add|remove|uninstall|update)\b|\byarn\s+(?:add|remove|install)\b|\bpnpm\s+(?:add|remove|install|i)\b|\bpip\s+(?:install|uninstall)\b|\bnixre\b[^;&|\n]*\b(?:create|set|run|redeploy|rollback|cancel|add|verify|dns|login|logout)\b)/i;

/** cat > with no heredoc/pipe waits for stdin and hangs across separate tool calls. */
const INTERACTIVE_CAT = /^\s*cat\s+>\s*(\S+)?\s*$/;

// --- no-sandbox fallback workspace ------------------------------------------
//
// Without Docker there is no persistent sandbox volume — but a fresh temp
// clone per call loses every write and commit between tool calls. Keep one
// clone per (user, conversation, repo) instead, reaped after a day idle.

const FALLBACK_WS_TTL_MS = 24 * 60 * 60 * 1000;

/** @type {Map<string, {dir: string, expires: number}>} */
const fallbackWorkspaces = new Map();

function sweepFallbackWorkspaces() {
  const now = Date.now();
  for (const [key, ws] of fallbackWorkspaces) {
    if (ws.expires > now) continue;
    fallbackWorkspaces.delete(key);
    fs.rm(ws.dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function ensureFallbackWorkspace(context, space, repo) {
  const { userId, conversationId } = context;
  if (!userId || !conversationId) return null;
  sweepFallbackWorkspaces();
  const key = `${userId}:${conversationId}:${context.repoPath || `${space}/${repo}`}`;
  let ws = fallbackWorkspaces.get(key);
  if (ws) {
    ws.expires = Date.now() + FALLBACK_WS_TTL_MS;
    return ws.dir;
  }
  const parent = path.join(os.tmpdir(), 'nixre-agent-ws', crypto.createHash('sha256').update(key).digest('hex').slice(0, 20));
  const workdir = path.join(parent, 'repo');
  await fs.mkdir(parent, { recursive: true });
  const src = sourceGitDir(context, space, repo);
  if (src) {
    try {
      await exec('git', ['clone', '--depth', '1', '--quiet', src, workdir], { timeout: 60_000 });
    } catch {
      await exec('git', ['clone', '--quiet', src, workdir], { timeout: 60_000 });
    }
  } else {
    // Unrestricted: empty scratch repo instead of a clone.
    await fs.mkdir(workdir, { recursive: true });
    await exec('git', ['init', '--quiet', workdir]).catch(() => {});
  }
  const name = context.user?.name || 'Nixre Agent';
  const email = context.user?.email || 'agent@nixre.local';
  await exec('git', ['-C', workdir, 'config', 'user.name', name]).catch(() => {});
  await exec('git', ['-C', workdir, 'config', 'user.email', email]).catch(() => {});
  await configureGithubGit(workdir, userId);
  ws = { dir: workdir, expires: Date.now() + FALLBACK_WS_TTL_MS };
  fallbackWorkspaces.set(key, ws);
  return ws.dir;
}

/** Existing no-sandbox workspace dir for this conversation, or null. Read-only peek — never provisions. */
function peekFallbackWorkspace(context = {}, space, repo) {
  const { userId, conversationId } = context;
  if (!userId || !conversationId) return null;
  const key = `${userId}:${conversationId}:${context.repoPath || `${space}/${repo}`}`;
  const ws = fallbackWorkspaces.get(key);
  return ws ? ws.dir : null;
}

export async function writeFile(space, repo, args, permissions = {}, context = {}) {
  assertTarget(space, repo, context);
  const p = assertSafePath(args?.path);
  const rules = pathRules(permissions);
  if (!pathAllowed(p, rules)) {
    throw new Error(`Path '${p}' is outside the allowed paths for this repo`);
  }
  const content = String(args?.content ?? '');
  if (content.length > MAX_FILE_BYTES) {
    throw new Error(`Content too large (max ${MAX_FILE_BYTES} bytes)`);
  }

  const { userId, conversationId, repoPath } = context;
  if (userId) {
    if (!conversationId || !repoPath) throw new Error('write_file requires a conversation and workspace. Start an assistant conversation first.');
    if (!(await isSandboxEnabled())) throw new Error('Agent sandbox unavailable. Docker is required; files will not be written on the core host.');
    return writeFileInSandbox({
      userId,
      conversationId,
      repoPath,
      user: context.user,
      space,
      repo,
      filePath: p,
      content,
    });
  }

  // Persistent per-conversation workspace when possible; without conversation
  // context there is nothing to key persistence on, so a throwaway clone is
  // the best available (the write will not survive).
  const workdir = await ensureFallbackWorkspace(context, space, repo);
  if (workdir) {
    const dest = path.join(workdir, p.split('/').join(path.sep));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, content, 'utf8');
    return { output: `Wrote ${content.length} bytes to ${p}` };
  }

  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'nixre-agent-'));
  const throwaway = path.join(parent, 'repo');
  try {
    const src = sourceGitDir(context, space, repo);
    if (src) {
      try {
        await exec('git', ['clone', '--depth', '1', '--quiet', src, throwaway], { timeout: 60_000 });
      } catch {
        await exec('git', ['clone', '--quiet', src, throwaway], { timeout: 60_000 });
      }
    } else {
      await fs.mkdir(throwaway, { recursive: true });
      await exec('git', ['init', '--quiet', throwaway]).catch(() => {});
    }
    const dest = path.join(throwaway, p.split('/').join(path.sep));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, content, 'utf8');
    return { output: `Wrote ${content.length} bytes to ${p} (no conversation workspace — file is temporary)` };
  } finally {
    await fs.rm(parent, { recursive: true, force: true }).catch(() => {});
  }
}

export async function runCommand(space, repo, args, _permissions = {}, context = {}) {
  assertTarget(space, repo, context);
  const command = String(args?.command || '').trim();
  if (!command || command.length > 2000) throw new Error('Invalid command');
  if (BLOCKED.test(command)) throw new Error('Command blocked by safety policy');
  if (context?.mode === 'plan' && PLAN_MODE_WRITE_BLOCK.test(command)) {
    throw new Error('Plan mode is strictly read-only for research. Writing to files, redirects (>), filesystem mutations, and install commands are blocked.');
  }
  if (INTERACTIVE_CAT.test(command)) {
    throw new Error(
      'cat > waits for interactive stdin and does not work across tool calls. Use write_file to create or overwrite a file instead.',
    );
  }

  const { userId, conversationId, repoPath } = context;
  if (!userId || !conversationId || !repoPath) {
    throw new Error('run_command requires an authenticated conversation and workspace. Start an assistant conversation first.');
  }
  if (!(await isSandboxEnabled())) {
    throw new Error('Agent sandbox unavailable. Docker is required; commands will not run on the core host.');
  }
  return runCommandInSandbox({
    userId,
    conversationId,
    repoPath,
    user: context.user,
    space,
    repo,
    command,
  });
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const MAX_SHOW_IMAGES = 4;
const MAX_SHOW_BYTES = 2 * 1024 * 1024;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

export async function showImages(space, repo, args, permissions = {}, context = {}) {
  assertTarget(space, repo, context);
  const raw = Array.isArray(args?.paths) ? args.paths : [];
  const rules = pathRules(permissions);
  const paths = raw
    .map(p => String(p || ''))
    .filter(Boolean)
    .filter(p => pathAllowed(p, rules))
    .slice(0, MAX_SHOW_IMAGES);
  if (paths.length === 0) throw new Error('paths required');
  const dir = readGitDir(context, space, repo);
  const images = [];
  const notes = [];

  // Read order per path: the live sandbox workspace first (screenshots and
  // other uncommitted agent output live there), then the no-sandbox fallback
  // clone, then the hosted repository HEAD.
  const { userId, conversationId, repoPath } = context;
  let sandboxReady = null; // lazily resolved: true/false — avoid repeated docker probes
  const readSandbox = async safe => {
    if (!userId || !conversationId || !repoPath) return null;
    if (sandboxReady === false) return null;
    if (sandboxReady === null) {
      sandboxReady = (async () => {
        try {
          return await isSandboxEnabled();
        } catch {
          return false;
        }
      })();
    }
    if (!(await sandboxReady)) return null;
    return readFileInSandbox({
      userId,
      conversationId,
      repoPath,
      space,
      repo,
      user: context.user,
      filePath: safe,
      maxBytes: MAX_SHOW_BYTES,
    });
  };

  for (const p of paths) {
    try {
      const safe = assertSafePath(p);
      if (!IMAGE_EXT.test(safe)) {
        notes.push(`${safe}: not an image`);
        continue;
      }
      const ext = safe.split('.').pop().toLowerCase();
      let buf = await readSandbox(safe);
      let where = 'sandbox';
      if (!buf) {
        const fb = peekFallbackWorkspace(context, space, repo);
        if (fb) {
          buf = await fs.readFile(path.join(fb, safe.split('/').join(path.sep))).catch(() => null);
          where = 'workspace';
        }
      }
      if (!buf) {
        const { stdout } = await exec('git', ['-C', dir, 'show', `HEAD:${safe}`], {
          encoding: 'buffer',
          maxBuffer: MAX_SHOW_BYTES + 1024,
          timeout: 15_000,
        });
        buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || '', 'binary');
        where = 'HEAD';
      }
      if (buf.length === 0) {
        notes.push(`${safe}: not found`);
        continue;
      }
      if (buf.length > MAX_SHOW_BYTES) {
        notes.push(`${safe}: too large (max ${MAX_SHOW_BYTES / 1024 / 1024}MB)`);
        continue;
      }
      const mime = MIME[ext] || 'image/png';
      images.push({
        path: safe,
        mime,
        ...(where !== 'HEAD' ? { source: where } : {}),
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
      });
    } catch {
      notes.push(`${p}: not found`);
    }
  }
  return {
    output: JSON.stringify({
      images,
      note: notes.length ? notes.join('; ') : undefined,
    }),
  };
}

const EXECUTORS = {
  list_files: (space, repo, args, permissions, context) => listFiles(space, repo, args, permissions, context),
  read_file: (space, repo, args, permissions, context) => readFile(space, repo, args, permissions, context),
  search_code: (space, repo, args, permissions, context) => searchCode(space, repo, args, permissions, context),
  run_command: (space, repo, args, permissions, context) =>
    runCommand(space, repo, args, permissions, context),
  write_file: (space, repo, args, permissions, context) =>
    writeFile(space, repo, args, permissions, context),
  show_images: (space, repo, args, permissions, context) => showImages(space, repo, args, permissions, context),
  web_search: (space, repo, args) => webSearchTool(args),
  read_skill: (space, repo, args, _permissions, context) =>
    readSkill(space, repo, args?.name, undefined, context?.workspace?.dir).then(output => ({ output })),
  ...Object.fromEntries(ISSUE_TOOL_SCHEMAS.map(t => [
    t.name,
    (_space, _repo, args, _permissions, context) => executeIssueTool(t.name, args, context),
  ])),
};

// --- web_search (permission-gated) ---------------------------------------------

async function webSearchTool(args) {
  const query = String(args?.query || '').trim();
  if (!query || query.length > 500) throw new Error('Invalid search query');
  const { results } = await webSearch(query, { maxResults: Number(args?.max_results) || undefined });
  if (results.length === 0) return { output: 'No results.' };
  const lines = results.map((r, i) => {
    const snippet = r.content ? `\n   ${r.content.slice(0, 300)}` : '';
    return `${i + 1}. ${r.title}\n   ${r.url}${snippet}`;
  });
  return { output: `${results.length} results\n\n${lines.join('\n\n')}` };
}

/**
 * Execute a tool for a user. `permissions` comes from the caller's repo
 * access profile: { canRunBash, canRunTests, canSearchWeb, allowedPaths,
 * blockedPaths } — missing run_command flags default on.
 */
export async function executeTool(tool, space, repo, args, permissions = {}, context = {}) {
  const fn = EXECUTORS[tool];
  if (!fn) throw new Error(`Unknown tool '${tool}'`);
  if (context?.mode === 'plan' && tool === 'write_file') {
    throw new Error('Plan mode is strictly read-only. write_file is blocked in Plan mode.');
  }
  if (tool === 'run_command') {
    // Missing keys (no saved repo profile) default on — same as the UI toggles.
    // Disabling 'Run shell commands' must strictly block arbitrary run_command
    // even when 'Run tests' (verify_project) remains enabled.
    const bash = permissions.canRunBash !== false;
    if (!bash) {
      throw new Error(
        "run_command requires the 'Run shell commands' permission for this repo (Assistant → repo settings).",
      );
    }
  }
  if (tool === 'write_file') {
    const bash = permissions.canRunBash !== false;
    if (!bash) {
      throw new Error(
        "write_file requires the 'Run shell commands' permission for this repo (Assistant → repo settings).",
      );
    }
  }
  if (tool === 'web_search') {
    // Unrestricted mode implies broad capability; the per-repo opt-in applies
    // only to repo-bound conversations.
    if (context.workspace?.kind !== 'unrestricted' && permissions.canSearchWeb !== true) {
      throw new Error(
        "web_search requires the 'Search the web' permission for this repo (Assistant → repo settings).",
      );
    }
  }
  return fn(space, repo, args, permissions, context);
}

/** Apply the existing repository path policy before staging a reviewed write. */
export function assertWritableAgentPath(filePath, permissions = {}) {
  const safe = assertSafePath(filePath);
  if (safe.includes('\\') || safe.split('/').includes('.git')) throw new Error('Invalid path');
  if (permissions.canRunBash === false) throw new Error('File editing is disabled by the repository profile');
  if (!pathAllowed(safe, pathRules(permissions))) throw new Error('Path is outside the allowed repository paths');
  return safe;
}
