// Workspace target helpers — the frontend mirror of backend
// src/lib/workspaces.js. A conversation's repoPath identifies one of:
//   "space/repo"        → Nixre hosted repository
//   "github/owner/repo" → github.com repository
//   "unrestricted"      → free-form scratch workspace (no repo)

export type WorkspaceKind = 'nixre' | 'github' | 'unrestricted';

export const UNRESTRICTED_PATH = 'unrestricted';

export function classifyWorkspacePath(path: string): WorkspaceKind {
  const p = String(path || '').trim();
  if (!p || p === UNRESTRICTED_PATH) return 'unrestricted';
  const parts = p.split('/').filter(Boolean);
  if (parts.length === 2) return 'nixre';
  if (parts.length === 3 && parts[0] === 'github') return 'github';
  return 'nixre';
}

/** repoPath for a github.com repository, given its "owner/repo" full name. */
export function githubWorkspacePath(fullName: string): string {
  return `github/${String(fullName || '').trim()}`;
}

/** Compact display label: owner/repo for GitHub targets, path otherwise. */
export function workspaceLabel(path: string): string {
  const p = String(path || '').trim();
  if (classifyWorkspacePath(p) === 'unrestricted') return 'Unrestricted';
  return p.startsWith('github/') ? p.slice('github/'.length) : p;
}
