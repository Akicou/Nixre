// Agent tools for repository issues.
//
// These let the assistant triage the issue tracker of the repo it is working
// on: list/read (needs read access, same as the issues page) and
// create/comment/update (needs write access, same as the HTTP routes — space
// membership or admin). The agent acts as the user who owns the conversation;
// rows it writes are tagged source = 'agent' so the UI can badge them.
//
// Only repos hosted on this instance have issues. GitHub mirrors and the
// unrestricted workspace get a clear error instead of a silent no-op.
//
// Write tools are refused in Plan mode and the read-only preset (see
// ISSUE_WRITE_TOOLS, used by agentJobs / agentControl).

import { pool as defaultPool } from '../db/pool.js';
import { canReadRepo, canWriteRepo } from './repoAccess.js';
import {
  addComment, cleanLabels, commentsPublic, createIssue, issuesPublic, setIssueState, validateIssueInput,
} from './issues.js';

export const ISSUE_READ_TOOLS = ['list_issues', 'read_issue'];
export const ISSUE_WRITE_TOOLS = ['create_issue', 'comment_issue', 'update_issue'];

const MAX_LIST = 50;
const MAX_COMMENT = 60_000;
const MAX_LIST_BODY = 300;

const numberParam = { type: 'number', description: 'Issue number in this repository (e.g. 12)' };

export const ISSUE_TOOL_SCHEMAS = [
  {
    name: 'list_issues',
    description:
      'List issues of the current repository (newest first). Filter by state and optionally by a text query (matched against title and body) or a label. Returns number, state, title, labels, author and comment count.',
    parameters: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: "Default 'open'" },
        query: { type: 'string', description: 'Case-insensitive text to match in title or body' },
        label: { type: 'string', description: 'Only issues carrying this label' },
        limit: { type: 'number', description: `Maximum issues (default 20, max ${MAX_LIST})` },
      },
      required: [],
    },
  },
  {
    name: 'read_issue',
    description: 'Read one issue of the current repository, with its full body and all comments.',
    parameters: { type: 'object', properties: { number: numberParam }, required: ['number'] },
  },
  {
    name: 'create_issue',
    description:
      'Open a new issue in the current repository. Visible to everyone who can read the repo — only file issues the user asked for or that clearly track real work. Search with list_issues first to avoid duplicates.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short summary (max 200 chars)' },
        body: { type: 'string', description: 'Markdown description' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Up to 10 labels' },
      },
      required: ['title'],
    },
  },
  {
    name: 'comment_issue',
    description: 'Add a markdown comment to an issue of the current repository.',
    parameters: {
      type: 'object',
      properties: { number: numberParam, body: { type: 'string', description: 'Markdown comment' } },
      required: ['number', 'body'],
    },
  },
  {
    name: 'update_issue',
    description:
      'Change an issue of the current repository: close or reopen it, retitle it, replace its body or set its labels. Omitted fields are left unchanged. Add a comment_issue explaining why before closing.',
    parameters: {
      type: 'object',
      properties: {
        number: numberParam,
        state: { type: 'string', enum: ['open', 'closed'] },
        title: { type: 'string' },
        body: { type: 'string' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Replaces the full label list' },
      },
      required: ['number'],
    },
  },
];

function fail(message) {
  return new Error(message);
}

/** Resolve the hosted repo row and enforce access for the conversation's user. */
async function loadRepo(pool, context, { write }) {
  const ws = context?.workspace;
  if (ws && ws.kind !== 'nixre') {
    throw fail(
      ws.kind === 'github'
        ? 'Issue tools only work for repositories hosted on this Nixre instance, not GitHub mirrors.'
        : 'Issue tools need a repository workspace. This conversation is not bound to a repository.',
    );
  }
  const space = ws?.space ?? context?.space;
  const repoUid = ws?.repo ?? context?.repo;
  const user = context?.user;
  if (!space || !repoUid) throw fail('Issue tools need a repository workspace.');
  if (!user?.uid) throw fail('Issue tools need a signed-in user.');
  const { rows } = await pool.query('SELECT * FROM repos WHERE space_uid = $1 AND uid = $2', [space, repoUid]);
  const repo = rows[0];
  // Same 404-not-403 rule as the routes: do not confirm private repos exist.
  if (!repo || !(await canReadRepo(pool, repo, user))) throw fail('Repository not found');
  if (write && !(await canWriteRepo(pool, repo, user))) {
    throw fail('You do not have write access to this repository, so the agent cannot change its issues.');
  }
  return repo;
}

function issueNumber(args) {
  const n = Number(args?.number);
  if (!Number.isSafeInteger(n) || n < 1) throw fail('number must be a positive issue number');
  return n;
}

async function loadIssue(pool, repo, n) {
  const { rows } = await pool.query('SELECT * FROM issues WHERE repo_id = $1 AND number = $2', [repo.id, n]);
  if (!rows[0]) throw fail(`Issue #${n} not found`);
  return rows[0];
}

function labelsOf(i) {
  return i.labels.length ? ` [${i.labels.join(', ')}]` : '';
}

function who(a) {
  return a.display_name || a.uid;
}

function day(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function escapeLike(s) {
  return s.replace(/[\\%_]/g, m => `\\${m}`);
}

async function listIssues(pool, args, context) {
  const repo = await loadRepo(pool, context, { write: false });
  const state = ['open', 'closed', 'all'].includes(args?.state) ? args.state : 'open';
  const limit = Math.min(MAX_LIST, Math.max(1, Math.floor(Number(args?.limit)) || 20));
  const query = String(args?.query ?? '').trim().slice(0, 200);
  const label = String(args?.label ?? '').trim().slice(0, 40);
  const { rows } = await pool.query(
    `SELECT * FROM issues
      WHERE repo_id = $1 AND ($2 = 'all' OR state = $2)
        AND ($3 = '' OR title ILIKE $4 OR body ILIKE $4)
        AND ($5 = '' OR labels ? $5)
      ORDER BY created DESC LIMIT $6`,
    [repo.id, state, query, `%${escapeLike(query)}%`, label, limit],
  );
  if (!rows.length) return { output: `No ${state === 'all' ? '' : `${state} `}issues${query || label ? ' match' : ''}.` };
  const issues = await issuesPublic(pool, rows);
  const lines = issues.map(i => {
    const snippet = i.body.trim().replace(/\s+/g, ' ').slice(0, MAX_LIST_BODY);
    return `#${i.number} [${i.state}] ${i.title}${labelsOf(i)} — ${who(i.author)}, ${day(i.created)}, ${i.comment_count} comment(s)${snippet ? `\n   ${snippet}` : ''}`;
  });
  return { output: `${issues.length} issue(s)\n\n${lines.join('\n')}` };
}

async function readIssue(pool, args, context) {
  const repo = await loadRepo(pool, context, { write: false });
  const row = await loadIssue(pool, repo, issueNumber(args));
  const [issue] = await issuesPublic(pool, [row]);
  const { rows } = await pool.query('SELECT * FROM issue_comments WHERE issue_id = $1 ORDER BY id', [row.id]);
  const comments = await commentsPublic(pool, rows);
  const head = `#${issue.number} [${issue.state}] ${issue.title}${labelsOf(issue)}\nby ${who(issue.author)} on ${day(issue.created)}${issue.source !== 'user' ? ` (${issue.source})` : ''}`;
  const body = issue.body.trim() || '(no description)';
  const thread = comments.map(c => `--- ${who(c.author)} on ${day(c.created)}${c.source !== 'user' ? ` (${c.source})` : ''}\n${c.body}`);
  return { output: [head, '', body, '', `${comments.length} comment(s)`, ...thread].join('\n') };
}

async function createIssueTool(pool, args, context) {
  const repo = await loadRepo(pool, context, { write: true });
  const v = validateIssueInput(args ?? {});
  if (v.error) throw fail(v.error);
  const row = await createIssue(pool, {
    repoId: repo.id, title: v.title, body: v.body, labels: args?.labels, authorUid: context.user.uid, source: 'agent',
  });
  return { output: `Created issue #${row.number}: ${row.title}` };
}

async function commentIssue(pool, args, context) {
  const repo = await loadRepo(pool, context, { write: true });
  const row = await loadIssue(pool, repo, issueNumber(args));
  const body = String(args?.body ?? '').trim();
  if (!body) throw fail('comment body is required');
  if (body.length > MAX_COMMENT) throw fail(`comment body is limited to ${MAX_COMMENT} characters`);
  await addComment(pool, { issueId: row.id, authorUid: context.user.uid, body, source: 'agent' });
  return { output: `Commented on issue #${row.number}` };
}

async function updateIssue(pool, args, context) {
  const repo = await loadRepo(pool, context, { write: true });
  const row = await loadIssue(pool, repo, issueNumber(args));
  const a = args ?? {};
  if (a.state !== undefined && !['open', 'closed'].includes(a.state)) throw fail("state must be 'open' or 'closed'");
  if (a.labels !== undefined && !Array.isArray(a.labels)) throw fail('labels must be an array of strings');
  const v = validateIssueInput({ title: a.title ?? row.title, body: a.body ?? row.body });
  if (v.error) throw fail(v.error);
  const changed = [];
  if (v.title !== row.title) changed.push('title');
  if (v.body !== row.body) changed.push('body');
  const labels = a.labels === undefined ? row.labels : cleanLabels(a.labels);
  if (JSON.stringify(labels) !== JSON.stringify(row.labels)) changed.push('labels');
  if (changed.length) {
    await pool.query(
      'UPDATE issues SET title = $2, body = $3, labels = $4::jsonb, updated = $5 WHERE id = $1',
      [row.id, v.title, v.body, JSON.stringify(labels), Date.now()],
    );
  }
  if (a.state && a.state !== row.state) {
    await setIssueState(pool, row.id, a.state);
    changed.push(a.state === 'closed' ? 'closed' : 'reopened');
  }
  return { output: changed.length ? `Updated issue #${row.number}: ${changed.join(', ')}` : `Issue #${row.number} unchanged` };
}

const EXECUTORS = {
  list_issues: listIssues,
  read_issue: readIssue,
  create_issue: createIssueTool,
  comment_issue: commentIssue,
  update_issue: updateIssue,
};

export function isIssueTool(name) {
  return Object.hasOwn(EXECUTORS, name);
}

/** context.pool overrides the shared pool (tests). */
export async function executeIssueTool(name, args, context = {}) {
  const fn = EXECUTORS[name];
  if (!fn) throw fail(`Unknown tool '${name}'`);
  if (context.mode === 'plan' && ISSUE_WRITE_TOOLS.includes(name)) {
    throw fail(`Plan mode is strictly read-only. ${name} is blocked in Plan mode.`);
  }
  return fn(context.pool ?? defaultPool, args, context);
}
