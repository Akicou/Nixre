// Pure helpers for the Ctrl+K Command Palette: query prefix parsing, fuzzy
// scoring with highlight indices, repo URL context extraction, and recents.

import { currentSpaceFromPathname } from './repoPath';

export type PaletteScope =
  | 'all'
  | 'repos'
  | 'issues'
  | 'pulls'
  | 'files'
  | 'spaces'
  | 'deployments'
  | 'commands';

export interface ParsedQuery {
  /** Scope forced by a leading prefix (`>`, `/`, `#`, `@`, `!`), or null. */
  prefixScope: PaletteScope | null;
  /** Leading prefix token when active. */
  prefixChar: string | null;
  /** The trimmed query string after stripping any recognized prefix. */
  term: string;
}

const PREFIX_MAP: Record<string, PaletteScope> = {
  '>': 'commands',
  '/': 'files',
  '#': 'issues',
  '@': 'spaces',
  '!': 'deployments',
};

export function parsePaletteQuery(raw: string, hasRepoContext: boolean): ParsedQuery {
  const trimmedStart = raw.trimStart();
  const first = trimmedStart[0];
  if (first && first in PREFIX_MAP) {
    // Only treat `/` as file-search prefix when viewing a repo.
    if (first === '/' && !hasRepoContext) {
      return { prefixScope: null, prefixChar: null, term: trimmedStart.trim() };
    }
    return {
      prefixScope: PREFIX_MAP[first],
      prefixChar: first,
      term: trimmedStart.slice(1).trim(),
    };
  }
  return { prefixScope: null, prefixChar: null, term: trimmedStart.trim() };
}

export interface FuzzyResult {
  score: number;
  hits: number[];
}

/**
 * Fast subsequence fuzzy matcher. Rewards exact prefix matches, consecutive
 * runs, and word-boundary matches (`/`, `-`, `_`, `.`, space).
 */
export function fuzzyMatch(query: string, target: string): FuzzyResult | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, hits: [] };
  const t = target.toLowerCase();

  // Fast-path: direct substring match scores higher than scattered subsequences.
  const subIdx = t.indexOf(q);
  if (subIdx >= 0) {
    const hits = Array.from({ length: q.length }, (_, i) => subIdx + i);
    let bonus = 24;
    if (subIdx === 0) bonus += 16;
    else {
      const before = t[subIdx - 1];
      if (before === '/' || before === '-' || before === '_' || before === ' ' || before === '.') {
        bonus += 10;
      }
    }
    return { score: bonus + q.length * 4 - target.length * 0.04, hits };
  }

  const compact = q.replace(/\s+/g, '');
  if (!compact) return { score: 0, hits: [] };

  const hits: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  const lastSlash = t.lastIndexOf('/');

  for (const ch of compact) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    let s = 1;
    if (found === prev + 1) s += 5;
    const before = t[found - 1];
    if (
      found === 0 ||
      before === '/' ||
      before === '-' ||
      before === '_' ||
      before === '.' ||
      before === ' '
    ) {
      s += 4;
    }
    if (lastSlash >= 0 && found > lastSlash) s += 2;
    score += s;
    hits.push(found);
    prev = found;
    ti = found + 1;
  }

  return { score: score - target.length * 0.05, hits };
}

export interface RepoContext {
  space: string;
  repo: string;
  repoPath: string;
}

/** Extract `{ space, repo, repoPath }` when the current route is `/:space/:repo`. */
export function currentRepoFromPathname(pathname: string): RepoContext | null {
  const space = currentSpaceFromPathname(pathname);
  if (!space) return null;
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  let repo = parts[1];
  try {
    repo = decodeURIComponent(repo);
  } catch {
    /* keep raw */
  }
  if (!repo || repo === 'assistant') return null;
  return { space, repo, repoPath: `${space}/${repo}` };
}

export interface RecentPaletteItem {
  id: string;
  kind: 'repo' | 'space' | 'issue' | 'pull' | 'file' | 'deployment' | 'user' | 'page';
  title: string;
  subtitle?: string;
  to: string;
  visitedAt: number;
}

const RECENTS_KEY = 'nixre_palette_recents_v1';
const MAX_RECENTS = 6;

export function loadRecents(): RecentPaletteItem[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is RecentPaletteItem =>
          x &&
          typeof x.id === 'string' &&
          typeof x.title === 'string' &&
          typeof x.to === 'string' &&
          typeof x.kind === 'string',
      )
      .slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}

export function recordRecent(item: Omit<RecentPaletteItem, 'visitedAt'>): RecentPaletteItem[] {
  const existing = loadRecents().filter(r => r.to !== item.to);
  const next: RecentPaletteItem[] = [{ ...item, visitedAt: Date.now() }, ...existing].slice(
    0,
    MAX_RECENTS,
  );
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota errors */
  }
  return next;
}

export function clearRecents(): void {
  try {
    localStorage.removeItem(RECENTS_KEY);
  } catch {
    /* ignore */
  }
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const plat = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(plat);
}

export function formatRelativeTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}
