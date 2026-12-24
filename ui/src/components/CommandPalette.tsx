import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  CircleDot,
  Clock,
  Code2,
  Copy,
  CornerDownLeft,
  FileCode2,
  FolderGit2,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Globe,
  History,
  Home,
  Layers,
  Lock,
  LogIn,
  Moon,
  PlayCircle,
  Plus,
  Rocket,
  Search,
  Settings,
  Settings2,
  Shield,
  Sparkles,
  Star,
  Sun,
  Terminal,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import {
  api,
  GlobalSearchResponse,
  SearchDeploymentHit,
  SearchIssueHit,
  SearchPullHit,
  SearchRepoHit,
  SearchSpaceHit,
  SearchUserHit,
  User,
} from '../lib/api';
import { isPluginLive } from '../lib/pluginPreferences';
import { withThemeWave } from '../lib/themeTransition';
import {
  clearRecents,
  currentRepoFromPathname,
  formatRelativeTime,
  fuzzyMatch,
  isMacPlatform,
  loadRecents,
  PaletteScope,
  parsePaletteQuery,
  RecentPaletteItem,
  recordRecent,
} from '../lib/commandPalette';
import { Avatar } from './Avatar';

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentUser: User | null;
}

type ItemKind =
  | 'repo'
  | 'space'
  | 'issue'
  | 'pull'
  | 'deployment'
  | 'user'
  | 'file'
  | 'command'
  | 'recent';

interface PaletteItem {
  id: string;
  group: string;
  kind: ItemKind;
  title: string;
  subtitle?: string;
  hits: number[];
  score: number;
  to?: string;
  shortcut?: string;
  keywords?: string;
  recentKind?: RecentPaletteItem['kind'];
  repo?: SearchRepoHit;
  space?: SearchSpaceHit;
  issue?: SearchIssueHit;
  pull?: SearchPullHit;
  deployment?: SearchDeploymentHit;
  user?: SearchUserHit;
  filePath?: string;
  commandDescription?: string;
  icon?: React.ReactNode;
  run?: () => void;
}

const EMPTY_SEARCH: GlobalSearchResponse = {
  query: '',
  repos: [],
  spaces: [],
  issues: [],
  pulls: [],
  deployments: [],
  users: [],
};

function HighlightedText({ text, hits }: { text: string; hits: number[] }) {
  if (!hits.length) return <>{text}</>;
  const set = new Set(hits);
  return (
    <>
      {[...text].map((ch, i) =>
        set.has(i) ? (
          <mark
            key={i}
            className="bg-brand/20 text-txt-brand font-semibold rounded-[2px] px-[0.5px]"
          >
            {ch}
          </mark>
        ) : (
          <React.Fragment key={i}>{ch}</React.Fragment>
        ),
      )}
    </>
  );
}

function statusPillClasses(state: string): string {
  switch (state) {
    case 'open':
    case 'running':
      return 'bg-surface-open text-txt-open border-border-subtle';
    case 'merged':
      return 'bg-surface-merged text-txt-merged border-border-subtle';
    case 'deploying':
      return 'bg-feedback-warning-bg text-feedback-warning-text border-feedback-warning-border';
    case 'failed':
      return 'bg-feedback-error-bg text-feedback-error-text border-feedback-error-border';
    default:
      return 'bg-surface-subtle text-txt-tertiary border-border-subtle';
  }
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onOpenChange,
  currentUser,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const repoContext = useMemo(
    () => currentRepoFromPathname(location.pathname),
    [location.pathname],
  );

  const [rawQuery, setRawQuery] = useState('');
  const [manualScope, setManualScope] = useState<PaletteScope>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchData, setSearchData] = useState<GlobalSearchResponse>(EMPTY_SEARCH);
  const [loading, setLoading] = useState(false);
  const [repoFiles, setRepoFiles] = useState<string[] | null>(null);
  const [repoBranch, setRepoBranch] = useState('main');
  const [filesLoading, setFilesLoading] = useState(false);
  const [recents, setRecents] = useState<RecentPaletteItem[]>(() => loadRecents());
  const [assistantLive, setAssistantLive] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const parsed = useMemo(
    () => parsePaletteQuery(rawQuery, Boolean(repoContext)),
    [rawQuery, repoContext],
  );
  const effectiveScope: PaletteScope = parsed.prefixScope ?? manualScope;
  const isMac = useMemo(() => isMacPlatform(), []);

  // Global Ctrl+K / Cmd+K toggle shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!openRef.current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpenChange]);

  // Reset state & focus input when opening
  useEffect(() => {
    if (!open) return;
    setRawQuery('');
    setManualScope('all');
    setActiveIndex(0);
    setRecents(loadRecents());
    setCopiedKey(null);
    if (currentUser) {
      isPluginLive('nixre-assistant').then(setAssistantLive).catch(() => {});
    } else {
      setAssistantLive(false);
    }
    // Focus after portal mounts
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, currentUser]);

  // Track body scroll lock while open
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Fetch global search results (debounced for typing, immediate on open)
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let active = true;

    const run = async () => {
      setLoading(true);
      try {
        if (typeof api.search === 'function') {
          const res = await api.search(parsed.term, {
            repo: repoContext?.repoPath,
            limit: 8,
            signal: controller.signal,
          });
          if (active) setSearchData(res);
          return;
        }
        throw new Error('search endpoint unavailable');
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === 'AbortError' || !active) return;
        // Graceful fallback to listRepos + listSpaces (older servers or partial test mocks)
        const [repos, spaces] = await Promise.all([
          typeof api.listRepos === 'function' ? api.listRepos().catch(() => []) : Promise.resolve([]),
          typeof api.listSpaces === 'function' ? api.listSpaces().catch(() => []) : Promise.resolve([]),
        ]);
        if (!active) return;
        const termLower = parsed.term.toLowerCase();
        setSearchData({
          query: parsed.term,
          repos: repos
            .filter(
              r =>
                !termLower ||
                r.path.toLowerCase().includes(termLower) ||
                r.uid.toLowerCase().includes(termLower) ||
                (r.description || '').toLowerCase().includes(termLower),
            )
            .slice(0, 8)
            .map(r => ({
              id: r.id,
              space_uid: r.path.split('/')[0] || '',
              uid: r.uid,
              path: r.path,
              description: r.description || '',
              is_public: r.is_public,
              default_branch: r.default_branch || 'main',
              stars: r.stars ?? 0,
              num_open_pulls: r.num_open_pulls ?? 0,
              updated: r.updated || 0,
            })),
          spaces: spaces
            .filter(
              s =>
                !termLower ||
                s.uid.toLowerCase().includes(termLower) ||
                (s.description || '').toLowerCase().includes(termLower),
            )
            .slice(0, 8)
            .map(s => ({
              uid: s.uid,
              description: s.description || '',
              is_public: s.is_public,
              is_personal: Boolean(s.is_personal),
              avatar_url: s.avatar_url || '',
              updated: s.updated || 0,
            })),
          issues: [],
          pulls: [],
          deployments: [],
          users: [],
        });
      } finally {
        if (active) setLoading(false);
      }
    };

    const delay = parsed.term ? 110 : 0;
    const timer = window.setTimeout(run, delay);
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, parsed.term, repoContext?.repoPath]);

  // Fetch file list for the current repository when in a repo context
  useEffect(() => {
    if (!open || !repoContext) {
      setRepoFiles(null);
      return;
    }
    const needFiles = effectiveScope === 'files' || parsed.term.length >= 2;
    if (!needFiles || repoFiles !== null) return;
    if (typeof api.listFiles !== 'function') return;

    let alive = true;
    const urlBranch = new URLSearchParams(location.search).get('branch');
    setFilesLoading(true);
    const resolveBranch = async () => {
      if (urlBranch) return urlBranch;
      if (typeof api.getRepo === 'function') {
        try {
          const info = await api.getRepo(repoContext.repoPath);
          if (info?.default_branch) return info.default_branch;
        } catch {
          /* default to main */
        }
      }
      return 'main';
    };

    resolveBranch()
      .then(async branch => {
        if (!alive) return;
        setRepoBranch(branch);
        const res = await api.listFiles(repoContext.repoPath, branch);
        if (alive) setRepoFiles(Array.isArray(res?.files) ? res.files : []);
      })
      .catch(() => {
        if (alive) setRepoFiles([]);
      })
      .finally(() => {
        if (alive) setFilesLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [open, repoContext, effectiveScope, parsed.term, repoFiles, location.search]);

  // Reset cached repo files whenever route changes to another repo
  useEffect(() => {
    setRepoFiles(null);
  }, [repoContext?.repoPath]);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  const copyText = useCallback((key: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey(curr => (curr === key ? null : curr));
    }, 1800);
  }, []);

  const toggleThemeFromPalette = useCallback(() => {
    const current = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = current === 'dark' ? 'light' : 'dark';
    const origin = panelRef.current;
    close();
    withThemeWave(origin, () => {
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('nixre_theme', next);
      window.dispatchEvent(new CustomEvent('nixre:theme-change', { detail: next }));
    });
  }, [close]);

  const navigateAndRecord = useCallback(
    (item: PaletteItem) => {
      if (item.run) {
        item.run();
        return;
      }
      if (!item.to) return;
      if (item.kind !== 'command') {
        const nextRecents = recordRecent({
          id: item.id,
          kind: item.recentKind || (item.kind === 'recent' ? 'page' : item.kind),
          title: item.title,
          subtitle: item.subtitle,
          to: item.to,
        });
        setRecents(nextRecents);
      }
      close();
      navigate(item.to);
    },
    [close, navigate],
  );

  // Build commands list (context-aware + global actions)
  const commands = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];
    const currentTheme =
      typeof document !== 'undefined'
        ? document.documentElement.getAttribute('data-theme') || 'dark'
        : 'dark';

    if (repoContext) {
      const rp = repoContext.repoPath;
      const cloneUrl = `${window.location.origin}/git/${rp}.git`;
      list.push(
        {
          id: `cmd:repo-code:${rp}`,
          group: `In ${rp}`,
          kind: 'command',
          title: 'Open Code & Deployments',
          subtitle: rp,
          keywords: 'code tree files deployments workspace',
          commandDescription: `Jump to the main code workspace for ${rp}.`,
          to: `/${rp}?tab=code`,
          hits: [],
          score: 0,
          icon: <Code2 className="w-4 h-4 text-txt-brand" />,
        },
        {
          id: `cmd:repo-prs:${rp}`,
          group: `In ${rp}`,
          kind: 'command',
          title: 'Open Pull Requests',
          subtitle: rp,
          keywords: 'pr pull requests reviews merge',
          commandDescription: `Browse open and merged pull requests in ${rp}.`,
          to: `/${rp}?tab=pulls`,
          hits: [],
          score: 0,
          icon: <GitPullRequest className="w-4 h-4 text-txt-open" />,
        },
        {
          id: `cmd:repo-issues:${rp}`,
          group: `In ${rp}`,
          kind: 'command',
          title: 'Open Issues',
          subtitle: rp,
          keywords: 'issues bugs tracker tasks',
          commandDescription: `View and triage issues filed in ${rp}.`,
          to: `/${rp}?tab=issues`,
          hits: [],
          score: 0,
          icon: <CircleDot className="w-4 h-4 text-txt-open" />,
        },
        {
          id: `cmd:repo-actions:${rp}`,
          group: `In ${rp}`,
          kind: 'command',
          title: 'Open Actions & CI Runs',
          subtitle: rp,
          keywords: 'actions ci workflows pipelines builds',
          commandDescription: `Inspect workflow runs and logs for ${rp}.`,
          to: `/${rp}?tab=actions`,
          hits: [],
          score: 0,
          icon: <PlayCircle className="w-4 h-4 text-txt-brand" />,
        },
        {
          id: `cmd:repo-commits:${rp}`,
          group: `In ${rp}`,
          kind: 'command',
          title: 'View Commit History',
          subtitle: rp,
          keywords: 'commits git log history',
          commandDescription: `Browse recent git commits on ${rp}.`,
          to: `/${rp}?tab=commits`,
          hits: [],
          score: 0,
          icon: <History className="w-4 h-4 text-txt-secondary" />,
        },
        {
          id: `cmd:repo-clone:${rp}`,
          group: `In ${rp}`,
          kind: 'command',
          title: 'Copy Git Clone URL',
          subtitle: cloneUrl,
          keywords: 'git clone copy url https',
          commandDescription: `Copies "${cloneUrl}" straight to your clipboard.`,
          hits: [],
          score: 0,
          icon: <Copy className="w-4 h-4 text-txt-secondary" />,
          run: () => {
            copyText('clone-cmd', cloneUrl);
          },
        },
      );
      if (currentUser && assistantLive) {
        list.push({
          id: `cmd:repo-agent:${rp}`,
          group: `In ${rp}`,
          kind: 'command',
          title: 'Open Repo in Agent Workspace',
          subtitle: rp,
          keywords: 'ai agent assistant chat workspace',
          commandDescription: `Launch the Nixre engineering agent scoped to ${rp}.`,
          to: `/agent?repo=${encodeURIComponent(rp)}`,
          hits: [],
          score: 0,
          icon: <Sparkles className="w-4 h-4 text-txt-brand" />,
        });
      }
      if (currentUser) {
        list.push({
          id: `cmd:repo-settings:${rp}`,
          group: `In ${rp}`,
          kind: 'command',
          title: 'Repository Settings',
          subtitle: rp,
          keywords: 'settings webhooks visibility danger transfer',
          commandDescription: `Configure repository visibility, webhooks, and branch protection for ${rp}.`,
          to: `/${rp}?tab=settings`,
          hits: [],
          score: 0,
          icon: <Settings className="w-4 h-4 text-txt-tertiary" />,
        });
      }
    }

    // Global commands
    list.push({
      id: 'cmd:home',
      group: 'Commands',
      kind: 'command',
      title: 'Go to Dashboard',
      subtitle: 'Activity feed & repositories',
      keywords: 'home dashboard activity explore',
      commandDescription: 'Return to the Nixre home dashboard and activity stream.',
      to: '/',
      hits: [],
      score: 0,
      icon: <Home className="w-4 h-4 text-txt-secondary" />,
    });

    if (currentUser) {
      list.push(
        {
          id: 'cmd:new-repo',
          group: 'Commands',
          kind: 'command',
          title: 'Create New Repository',
          subtitle: 'Initialize a bare git repository',
          keywords: 'new create repository git init',
          commandDescription: 'Create a new public or private repository inside any space.',
          to: '/new-repo',
          hits: [],
          score: 0,
          icon: <Plus className="w-4 h-4 text-txt-brand" />,
        },
        {
          id: 'cmd:new-space',
          group: 'Commands',
          kind: 'command',
          title: 'Create New Space',
          subtitle: 'Create an organization or namespace',
          keywords: 'new create space org organization namespace',
          commandDescription: 'Provision a new namespace to organize repositories and team members.',
          to: '/new-space',
          hits: [],
          score: 0,
          icon: <Layers className="w-4 h-4 text-txt-brand" />,
        },
      );
      if (assistantLive) {
        list.push({
          id: 'cmd:agent',
          group: 'Commands',
          kind: 'command',
          title: 'Open Agent Workspace',
          subtitle: 'AI engineering cockpit',
          keywords: 'ai agent assistant chat code',
          commandDescription: 'Jump into the full-viewport Nixre Agent Workspace.',
          to: '/agent',
          hits: [],
          score: 0,
          icon: <Sparkles className="w-4 h-4 text-txt-brand" />,
        });
      }
      list.push(
        {
          id: 'cmd:profile',
          group: 'Commands',
          kind: 'command',
          title: 'View My Profile',
          subtitle: `@${currentUser.uid}`,
          keywords: 'profile account me',
          commandDescription: `Open your personal profile and repositories at /${currentUser.uid}.`,
          to: `/${currentUser.uid}`,
          hits: [],
          score: 0,
          icon: <UserIcon className="w-4 h-4 text-txt-brand" />,
        },
        {
          id: 'cmd:settings',
          group: 'Commands',
          kind: 'command',
          title: 'Account Settings & Passkeys',
          subtitle: 'SSH keys, tokens, FIDO2 passkeys',
          keywords: 'settings ssh keys tokens passkeys fido2 profile',
          commandDescription: 'Manage your display name, SSH keys, PATs, passkeys, and secrets.',
          to: '/settings',
          hits: [],
          score: 0,
          icon: <Settings className="w-4 h-4 text-txt-tertiary" />,
        },
        {
          id: 'cmd:plugins',
          group: 'Commands',
          kind: 'command',
          title: 'Manage Plugins',
          subtitle: 'Assistant & extensions',
          keywords: 'plugins extensions assistant',
          commandDescription: 'Enable or configure Nixre platform plugins.',
          to: '/plugins',
          hits: [],
          score: 0,
          icon: <Settings2 className="w-4 h-4 text-txt-tertiary" />,
        },
      );
      if (currentUser.admin) {
        list.push({
          id: 'cmd:admin',
          group: 'Commands',
          kind: 'command',
          title: 'Open Admin Console',
          subtitle: 'Users, registration, security scan, updates',
          keywords: 'admin console users security updates',
          commandDescription: 'Instance administration, user management, and security scanner.',
          to: '/admin',
          hits: [],
          score: 0,
          icon: <Shield className="w-4 h-4 text-txt-brand" />,
        });
      }
    } else {
      list.push({
        id: 'cmd:login',
        group: 'Commands',
        kind: 'command',
        title: 'Sign In to Nixre',
        subtitle: 'Access private repos & settings',
        keywords: 'login sign in auth passkey',
        commandDescription: 'Sign in with your credentials or FIDO2 passkey.',
        to: '/login',
        hits: [],
        score: 0,
        icon: <LogIn className="w-4 h-4 text-txt-brand" />,
      });
    }

    list.push({
      id: 'cmd:theme',
      group: 'Commands',
      kind: 'command',
      title: currentTheme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
      subtitle: 'Toggle Nixre appearance with wave reveal',
      keywords: 'theme dark light mode appearance color',
      commandDescription: 'Smoothly transitions the entire interface between dark and light themes.',
      hits: [],
      score: 0,
      icon:
        currentTheme === 'dark' ? (
          <Sun className="w-4 h-4 text-feedback-warning-text" />
        ) : (
          <Moon className="w-4 h-4 text-txt-brand" />
        ),
      run: toggleThemeFromPalette,
    });

    return list;
  }, [repoContext, currentUser, assistantLive, toggleThemeFromPalette, copyText]);

  // Assemble & rank all display items
  const { items, counts } = useMemo(() => {
    const q = parsed.term;
    const scope = effectiveScope;
    const include = (s: PaletteScope) => scope === 'all' || scope === s;

    const repoItems: PaletteItem[] = searchData.repos.map(r => {
      const m = fuzzyMatch(q, r.path);
      return {
        id: `repo:${r.path}`,
        group: 'Repositories',
        kind: 'repo',
        recentKind: 'repo',
        title: r.path,
        subtitle: r.description || `${r.default_branch} · ${r.is_public ? 'Public' : 'Private'}`,
        hits: m?.hits ?? [],
        score: (m?.score ?? 0) + (r.stars || 0) * 0.5,
        to: `/${r.path}`,
        repo: r,
      };
    });

    const issueItems: PaletteItem[] = searchData.issues.map(i => {
      const label = `#${i.number} ${i.title}`;
      const m = fuzzyMatch(q, label);
      return {
        id: `issue:${i.repo_path}#${i.number}`,
        group: 'Issues',
        kind: 'issue',
        recentKind: 'issue',
        title: i.title,
        subtitle: `${i.repo_path} #${i.number}`,
        hits: fuzzyMatch(q, i.title)?.hits ?? [],
        score: (m?.score ?? 0) + (i.state === 'open' ? 8 : 0),
        to: `/${i.repo_path}?tab=issues&issue=${i.number}`,
        issue: i,
      };
    });

    const pullItems: PaletteItem[] = searchData.pulls.map(p => {
      const label = `#${p.number} ${p.title}`;
      const m = fuzzyMatch(q, label);
      return {
        id: `pull:${p.repo_path}#${p.number}`,
        group: 'Pull Requests',
        kind: 'pull',
        recentKind: 'pull',
        title: p.title,
        subtitle: `${p.repo_path} #${p.number} · ${p.source_branch} → ${p.target_branch}`,
        hits: fuzzyMatch(q, p.title)?.hits ?? [],
        score: (m?.score ?? 0) + (p.state === 'open' ? 8 : 0),
        to: `/${p.repo_path}?tab=pulls&pr=${p.number}`,
        pull: p,
      };
    });

    const spaceItems: PaletteItem[] = searchData.spaces.map(s => {
      const m = fuzzyMatch(q, s.uid);
      return {
        id: `space:${s.uid}`,
        group: 'Spaces',
        kind: 'space',
        recentKind: 'space',
        title: s.uid,
        subtitle: s.description || (s.is_personal ? 'Personal namespace' : 'Organization'),
        hits: m?.hits ?? [],
        score: m?.score ?? 0,
        to: `/${s.uid}`,
        space: s,
      };
    });

    const userItems: PaletteItem[] = searchData.users
      .filter(u => !searchData.spaces.some(s => s.uid === u.uid))
      .map(u => {
        const m = fuzzyMatch(q, `${u.display_name} ${u.uid}`);
        return {
          id: `user:${u.uid}`,
          group: 'People',
          kind: 'user',
          recentKind: 'user',
          title: u.display_name || u.uid,
          subtitle: `@${u.uid}`,
          hits: fuzzyMatch(q, u.display_name || u.uid)?.hits ?? [],
          score: m?.score ?? 0,
          to: `/${u.uid}`,
          user: u,
        };
      });

    const deploymentItems: PaletteItem[] = searchData.deployments.map(d => {
      const m = fuzzyMatch(q, `${d.name} ${d.repo_path} ${d.domains.join(' ')}`);
      return {
        id: `deploy:${d.id}`,
        group: 'Deployments',
        kind: 'deployment',
        recentKind: 'deployment',
        title: d.name,
        subtitle: `${d.repo_path} · ${d.domains[0] || `:${d.container_port}`}`,
        hits: fuzzyMatch(q, d.name)?.hits ?? [],
        score: (m?.score ?? 0) + (d.status === 'running' ? 6 : 0),
        to: `/${d.repo_path}?tab=code`,
        deployment: d,
      };
    });

    const fileItems: PaletteItem[] = [];
    if (repoContext && repoFiles) {
      const scoredFiles: PaletteItem[] = [];
      for (const filePath of repoFiles) {
        const m = fuzzyMatch(q, filePath);
        if (!m) continue;
        scoredFiles.push({
          id: `file:${repoContext.repoPath}:${filePath}`,
          group: `Files in ${repoContext.repo}`,
          kind: 'file',
          recentKind: 'file',
          title: filePath,
          subtitle: `${repoContext.repoPath} @ ${repoBranch}`,
          hits: m.hits,
          score: m.score,
          to: `/${repoContext.repoPath}?tab=code&branch=${encodeURIComponent(repoBranch)}&type=blob&path=${encodeURIComponent(filePath)}`,
          filePath,
        });
      }
      if (q) scoredFiles.sort((a, b) => b.score - a.score);
      fileItems.push(...scoredFiles.slice(0, scope === 'files' ? 30 : 5));
    }

    const matchedCommands: PaletteItem[] = [];
    for (const cmd of commands) {
      if (!q) {
        matchedCommands.push(cmd);
        continue;
      }
      const titleHit = fuzzyMatch(q, cmd.title);
      const fullHit = fuzzyMatch(q, `${cmd.title} ${cmd.subtitle || ''} ${cmd.keywords || ''}`);
      if (titleHit || fullHit) {
        matchedCommands.push({
          ...cmd,
          hits: titleHit?.hits ?? [],
          score: (titleHit?.score ?? 0) + (fullHit?.score ?? 0) * 0.5,
        });
      }
    }
    if (q) matchedCommands.sort((a, b) => b.score - a.score);

    const recentItems: PaletteItem[] =
      !q && scope === 'all'
        ? recents.map(r => ({
            id: `recent:${r.to}`,
            group: 'Recent',
            kind: 'recent',
            recentKind: r.kind,
            title: r.title,
            subtitle: r.subtitle,
            hits: [],
            score: 0,
            to: r.to,
          }))
        : [];

    const computedCounts: Record<PaletteScope, number> = {
      all:
        repoItems.length +
        issueItems.length +
        pullItems.length +
        spaceItems.length +
        userItems.length +
        deploymentItems.length +
        fileItems.length +
        matchedCommands.length,
      repos: repoItems.length,
      issues: issueItems.length + (parsed.prefixChar === '#' ? pullItems.length : 0),
      pulls: pullItems.length,
      files: fileItems.length,
      spaces: spaceItems.length + userItems.length,
      deployments: deploymentItems.length,
      commands: matchedCommands.length,
    };

    const finalList: PaletteItem[] = [];

    if (scope === 'commands') {
      finalList.push(...matchedCommands);
    } else if (scope === 'files') {
      finalList.push(...fileItems);
    } else if (scope === 'issues') {
      // `#` prefix shows both issues and PRs so `#42` finds whichever it is.
      finalList.push(...issueItems);
      if (parsed.prefixChar === '#') finalList.push(...pullItems);
    } else if (scope === 'pulls') {
      finalList.push(...pullItems);
    } else if (scope === 'repos') {
      finalList.push(...repoItems);
    } else if (scope === 'spaces') {
      finalList.push(...spaceItems, ...userItems);
    } else if (scope === 'deployments') {
      finalList.push(...deploymentItems);
    } else {
      // 'all' scope: crisp curated order
      if (!q) {
        const repoScopedCmds = matchedCommands.filter(c => c.group.startsWith('In '));
        const globalCmds = matchedCommands.filter(c => !c.group.startsWith('In '));
        finalList.push(
          ...repoScopedCmds.slice(0, 5),
          ...recentItems.slice(0, 4),
          ...repoItems.slice(0, 5),
          ...pullItems.slice(0, 3),
          ...issueItems.slice(0, 3),
          ...deploymentItems.slice(0, 3),
          ...spaceItems.slice(0, 3),
          ...globalCmds.slice(0, 6),
        );
      } else {
        if (include('repos')) finalList.push(...repoItems);
        if (repoContext && fileItems.length > 0) finalList.push(...fileItems);
        if (include('pulls')) finalList.push(...pullItems);
        if (include('issues')) finalList.push(...issueItems);
        if (include('deployments')) finalList.push(...deploymentItems);
        if (include('spaces')) finalList.push(...spaceItems, ...userItems);
        if (include('commands')) finalList.push(...matchedCommands.slice(0, 6));
      }
    }

    return { items: finalList, counts: computedCounts };
  }, [
    parsed.term,
    parsed.prefixChar,
    effectiveScope,
    searchData,
    repoContext,
    repoFiles,
    repoBranch,
    commands,
    recents,
  ]);

  // Keep active index in bounds when results change
  useEffect(() => {
    setActiveIndex(prev => (items.length === 0 ? 0 : Math.min(prev, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    setActiveIndex(0);
  }, [rawQuery, effectiveScope]);

  // Scroll active item smoothly into view
  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open]);

  const availableScopes = useMemo<{ id: PaletteScope; label: string; prefix?: string }[]>(() => {
    const base: { id: PaletteScope; label: string; prefix?: string }[] = [
      { id: 'all', label: 'All' },
      { id: 'repos', label: 'Repos' },
      { id: 'issues', label: 'Issues', prefix: '#' },
      { id: 'pulls', label: 'PRs' },
    ];
    if (repoContext) {
      base.push({ id: 'files', label: 'Files', prefix: '/' });
    }
    base.push(
      { id: 'spaces', label: 'Spaces', prefix: '@' },
      { id: 'deployments', label: 'Deploys', prefix: '!' },
      { id: 'commands', label: 'Commands', prefix: '>' },
    );
    return base;
  }, [repoContext]);

  const cycleScope = (dir: 1 | -1) => {
    // If a prefix forced the scope, clear the prefix and switch scope cleanly
    if (parsed.prefixChar) {
      setRawQuery(parsed.term);
    }
    const idx = availableScopes.findIndex(s => s.id === effectiveScope);
    const nextIdx = (idx + dir + availableScopes.length) % availableScopes.length;
    setManualScope(availableScopes[nextIdx].id);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key.toLowerCase() === 'n')) {
      e.preventDefault();
      setActiveIndex(i => (items.length ? (i + 1) % items.length : 0));
      return;
    }
    if (e.key === 'ArrowUp' || (e.ctrlKey && e.key.toLowerCase() === 'p')) {
      e.preventDefault();
      setActiveIndex(i => (items.length ? (i - 1 + items.length) % items.length : 0));
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      cycleScope(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === 'Backspace' && rawQuery === '' && manualScope !== 'all') {
      e.preventDefault();
      setManualScope('all');
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = items[activeIndex];
      if (chosen) navigateAndRecord(chosen);
    }
  };

  // Group items preserving order for clean section headers
  const grouped = useMemo(() => {
    const groups: { name: string; entries: { item: PaletteItem; index: number }[] }[] = [];
    const byName = new Map<string, { item: PaletteItem; index: number }[]>();
    items.forEach((item, index) => {
      let bucket = byName.get(item.group);
      if (!bucket) {
        bucket = [];
        byName.set(item.group, bucket);
        groups.push({ name: item.group, entries: bucket });
      }
      bucket.push({ item, index });
    });
    return groups;
  }, [items]);

  const activeItem = items[activeIndex] ?? null;

  if (!open) return null;

  const leadingIcon = (() => {
    switch (effectiveScope) {
      case 'commands':
        return <Terminal className="w-4 h-4 text-txt-brand shrink-0" />;
      case 'files':
        return <FileCode2 className="w-4 h-4 text-txt-brand shrink-0" />;
      case 'issues':
        return <CircleDot className="w-4 h-4 text-txt-open shrink-0" />;
      case 'pulls':
        return <GitPullRequest className="w-4 h-4 text-txt-open shrink-0" />;
      case 'spaces':
        return <Layers className="w-4 h-4 text-txt-brand shrink-0" />;
      case 'deployments':
        return <Rocket className="w-4 h-4 text-txt-brand shrink-0" />;
      default:
        return <Search className="w-4 h-4 text-txt-brand shrink-0" />;
    }
  })();

  const renderItemIcon = (item: PaletteItem) => {
    if (item.icon) return item.icon;
    switch (item.kind) {
      case 'repo':
        return <FolderGit2 className="w-4 h-4 text-brand shrink-0" />;
      case 'space':
        return (
          <Avatar
            name={item.space?.uid || item.title}
            url={item.space?.avatar_url}
            size={18}
          />
        );
      case 'user':
        return (
          <Avatar
            name={item.user?.uid || item.title}
            url={item.user?.avatar_url}
            size={18}
          />
        );
      case 'issue':
        return (
          <CircleDot
            className={`w-4 h-4 shrink-0 ${
              item.issue?.state === 'open' ? 'text-txt-open' : 'text-txt-closed'
            }`}
          />
        );
      case 'pull':
        return item.pull?.state === 'merged' ? (
          <GitMerge className="w-4 h-4 shrink-0 text-txt-merged" />
        ) : (
          <GitPullRequest
            className={`w-4 h-4 shrink-0 ${
              item.pull?.state === 'open' ? 'text-txt-open' : 'text-txt-tertiary'
            }`}
          />
        );
      case 'deployment':
        return (
          <span className="relative flex items-center justify-center w-4 h-4 shrink-0">
            <Rocket className="w-3.5 h-3.5 text-txt-brand" />
            {item.deployment?.status === 'running' && (
              <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-txt-open" />
            )}
          </span>
        );
      case 'file':
        return <FileCode2 className="w-4 h-4 text-txt-tertiary shrink-0" />;
      case 'recent':
        return <Clock className="w-3.5 h-3.5 text-txt-tertiary shrink-0" />;
      default:
        return <Terminal className="w-4 h-4 text-txt-tertiary shrink-0" />;
    }
  };

  const renderInspector = (item: PaletteItem | null) => {
    if (!item) {
      return (
        <div className="h-full flex flex-col items-center justify-center text-center px-6 py-8 text-txt-tertiary">
          <Search className="w-7 h-7 mb-2.5 opacity-40" />
          <p className="text-xs font-medium text-txt-secondary">Command & Search Cockpit</p>
          <p className="text-[11px] mt-1 leading-relaxed">
            Try <span className="font-mono text-txt-primary">&gt;</span> for commands,{' '}
            <span className="font-mono text-txt-primary">#</span> for issues &amp; PRs,{' '}
            <span className="font-mono text-txt-primary">@</span> for spaces, or{' '}
            <span className="font-mono text-txt-primary">!</span> for deployments.
          </p>
        </div>
      );
    }

    if (item.kind === 'repo' && item.repo) {
      const r = item.repo;
      const cloneUrl = `${window.location.origin}/git/${r.path}.git`;
      return (
        <div className="p-4 flex flex-col gap-3.5 h-full">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-txt-tertiary">
                <FolderGit2 className="w-3 h-3 text-brand" />
                <span>Repository</span>
              </div>
              <p className="font-mono text-sm font-semibold text-txt-primary break-all mt-1">
                {r.path}
              </p>
            </div>
            <span className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded border border-border-subtle bg-surface-subtle text-txt-secondary shrink-0">
              {r.is_public ? <Globe className="w-2.5 h-2.5" /> : <Lock className="w-2.5 h-2.5" />}
              {r.is_public ? 'Public' : 'Private'}
            </span>
          </div>

          <p className="text-xs text-txt-secondary leading-relaxed">
            {r.description || 'No repository description yet.'}
          </p>

          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-txt-tertiary">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-subtle border border-border-subtle">
              <GitBranch className="w-3 h-3" />
              {r.default_branch}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-subtle border border-border-subtle">
              <Star className="w-3 h-3" />
              {r.stars}
            </span>
            {r.num_open_pulls > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-open text-txt-open">
                <GitPullRequest className="w-3 h-3" />
                {r.num_open_pulls} open
              </span>
            )}
            {r.updated > 0 && <span>updated {formatRelativeTime(r.updated)}</span>}
          </div>

          <div className="space-y-1.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-txt-tertiary">
              Quick Jump
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { label: 'Code', tab: 'code', icon: <Code2 className="w-3 h-3" /> },
                { label: 'Pull Requests', tab: 'pulls', icon: <GitPullRequest className="w-3 h-3" /> },
                { label: 'Issues', tab: 'issues', icon: <CircleDot className="w-3 h-3" /> },
                { label: 'Actions', tab: 'actions', icon: <PlayCircle className="w-3 h-3" /> },
              ].map(btn => (
                <button
                  key={btn.tab}
                  type="button"
                  onClick={() => {
                    close();
                    navigate(`/${r.path}?tab=${btn.tab}`);
                  }}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-txt-secondary hover:text-txt-primary bg-surface-base border border-border-subtle hover:border-border-mid transition text-left"
                >
                  {btn.icon}
                  <span>{btn.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-auto pt-2 border-t border-border-subtle">
            <button
              type="button"
              onClick={() => copyText(`clone:${r.path}`, `git clone ${cloneUrl}`)}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-surface-base border border-border-subtle hover:border-brand/50 text-[11px] font-mono text-txt-secondary hover:text-txt-primary transition"
            >
              <span className="truncate">git clone {cloneUrl}</span>
              {copiedKey === `clone:${r.path}` ? (
                <Check className="w-3.5 h-3.5 text-txt-open shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-txt-tertiary shrink-0" />
              )}
            </button>
          </div>
        </div>
      );
    }

    if (item.kind === 'issue' && item.issue) {
      const i = item.issue;
      return (
        <div className="p-4 flex flex-col gap-3 h-full">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-txt-tertiary truncate">
              {i.repo_path} #{i.number}
            </span>
            <span
              className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${statusPillClasses(
                i.state,
              )}`}
            >
              {i.state}
            </span>
          </div>
          <p className="text-sm font-semibold text-txt-primary leading-snug">{i.title}</p>
          {i.snippet && (
            <p className="text-xs text-txt-secondary leading-relaxed line-clamp-5 whitespace-pre-wrap">
              {i.snippet}
            </p>
          )}
          {i.labels.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {i.labels.map(lbl => (
                <span
                  key={lbl}
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle border border-border-subtle text-txt-secondary"
                >
                  {lbl}
                </span>
              ))}
            </div>
          )}
          <div className="mt-auto pt-2 border-t border-border-subtle flex items-center justify-between text-[11px] font-mono text-txt-tertiary">
            <span>by @{i.author_uid}</span>
            {i.updated > 0 && <span>{formatRelativeTime(i.updated)}</span>}
          </div>
        </div>
      );
    }

    if (item.kind === 'pull' && item.pull) {
      const p = item.pull;
      return (
        <div className="p-4 flex flex-col gap-3 h-full">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-txt-tertiary truncate">
              {p.repo_path} #{p.number}
            </span>
            <span
              className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${statusPillClasses(
                p.is_draft ? 'draft' : p.state,
              )}`}
            >
              {p.is_draft ? 'draft' : p.state}
            </span>
          </div>
          <p className="text-sm font-semibold text-txt-primary leading-snug">{p.title}</p>
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-txt-secondary bg-surface-base border border-border-subtle rounded-md px-2.5 py-1.5 overflow-x-auto">
            <GitBranch className="w-3 h-3 text-txt-brand shrink-0" />
            <span className="truncate">{p.source_branch}</span>
            <ArrowRight className="w-3 h-3 text-txt-tertiary shrink-0" />
            <span className="truncate text-txt-primary">{p.target_branch}</span>
          </div>
          {p.snippet && (
            <p className="text-xs text-txt-secondary leading-relaxed line-clamp-5 whitespace-pre-wrap">
              {p.snippet}
            </p>
          )}
          <div className="mt-auto pt-2 border-t border-border-subtle flex items-center justify-between text-[11px] font-mono text-txt-tertiary">
            <span>by @{p.author_uid}</span>
            {p.updated > 0 && <span>{formatRelativeTime(p.updated)}</span>}
          </div>
        </div>
      );
    }

    if (item.kind === 'deployment' && item.deployment) {
      const d = item.deployment;
      return (
        <div className="p-4 flex flex-col gap-3 h-full">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-mono uppercase tracking-wider text-txt-tertiary">
              Deployment Service
            </span>
            <span
              className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${statusPillClasses(
                d.status,
              )}`}
            >
              {d.status}
            </span>
          </div>
          <div>
            <p className="font-mono text-sm font-semibold text-txt-primary">{d.name}</p>
            <p className="font-mono text-xs text-txt-tertiary mt-0.5">{d.repo_path}</p>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px] font-mono text-txt-secondary">
            <span className="px-2 py-0.5 rounded bg-surface-subtle border border-border-subtle">
              branch: {d.branch}
            </span>
            <span className="px-2 py-0.5 rounded bg-surface-subtle border border-border-subtle">
              port: {d.container_port}
            </span>
          </div>
          {d.domains.length > 0 && (
            <div className="space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-txt-tertiary">
                Routed Domains
              </span>
              {d.domains.map(dom => (
                <div
                  key={dom}
                  className="font-mono text-xs text-txt-brand truncate px-2 py-1 rounded bg-surface-base border border-border-subtle"
                >
                  {dom}
                </div>
              ))}
            </div>
          )}
          <div className="mt-auto pt-2 border-t border-border-subtle text-[11px] font-mono text-txt-tertiary">
            Press Enter to open deployment controls
          </div>
        </div>
      );
    }

    if (item.kind === 'space' && item.space) {
      const s = item.space;
      return (
        <div className="p-4 flex flex-col gap-3 h-full">
          <div className="flex items-center gap-3">
            <Avatar name={s.uid} url={s.avatar_url} size={36} />
            <div className="min-w-0">
              <p className="font-mono text-sm font-semibold text-txt-primary truncate">{s.uid}</p>
              <p className="text-[11px] text-txt-tertiary">
                {s.is_personal ? 'Personal Profile' : 'Organization'} ·{' '}
                {s.is_public ? 'Public' : 'Private'}
              </p>
            </div>
          </div>
          <p className="text-xs text-txt-secondary leading-relaxed">
            {s.description || 'No description provided for this space.'}
          </p>
          <div className="mt-auto pt-2 border-t border-border-subtle text-[11px] font-mono text-txt-tertiary">
            /{s.uid}
          </div>
        </div>
      );
    }

    if (item.kind === 'user' && item.user) {
      const u = item.user;
      return (
        <div className="p-4 flex flex-col gap-3 h-full">
          <div className="flex items-center gap-3">
            <Avatar name={u.uid} url={u.avatar_url} size={36} />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-txt-primary truncate">{u.display_name}</p>
              <p className="font-mono text-xs text-txt-tertiary truncate">@{u.uid}</p>
            </div>
          </div>
          <div className="mt-auto pt-2 border-t border-border-subtle text-[11px] font-mono text-txt-tertiary">
            Open profile at /{u.uid}
          </div>
        </div>
      );
    }

    if (item.kind === 'file' && item.filePath && repoContext) {
      const parts = item.filePath.split('/');
      const filename = parts[parts.length - 1];
      const ext = filename.includes('.') ? filename.split('.').pop()?.toUpperCase() : 'FILE';
      return (
        <div className="p-4 flex flex-col gap-3 h-full">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-mono uppercase tracking-wider text-txt-tertiary">
              Source File
            </span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle border border-border-subtle text-txt-brand">
              {ext}
            </span>
          </div>
          <p className="font-mono text-sm font-semibold text-txt-primary break-all">{filename}</p>
          <p className="font-mono text-xs text-txt-secondary break-all bg-surface-base border border-border-subtle rounded-md px-2.5 py-2">
            {item.filePath}
          </p>
          <div className="mt-auto pt-2 border-t border-border-subtle flex items-center justify-between text-[11px] font-mono text-txt-tertiary">
            <span>{repoContext.repoPath}</span>
            <span>@ {repoBranch}</span>
          </div>
        </div>
      );
    }

    return (
      <div className="p-4 flex flex-col gap-3 h-full">
        <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-txt-tertiary">
          {renderItemIcon(item)}
          <span>{item.kind === 'recent' ? 'Recent Visit' : 'Quick Action'}</span>
        </div>
        <p className="text-sm font-semibold text-txt-primary">{item.title}</p>
        {(item.commandDescription || item.subtitle) && (
          <p className="text-xs text-txt-secondary leading-relaxed">
            {item.commandDescription || item.subtitle}
          </p>
        )}
        {copiedKey === 'clone-cmd' && item.id.startsWith('cmd:repo-clone:') && (
          <div className="inline-flex items-center gap-1.5 text-xs text-txt-open font-mono">
            <Check className="w-3.5 h-3.5" />
            <span>Copied to clipboard!</span>
          </div>
        )}
        <div className="mt-auto pt-2 border-t border-border-subtle flex items-center justify-between text-[11px] font-mono text-txt-tertiary">
          <span>{item.to || 'Runs immediately'}</span>
          <span className="inline-flex items-center gap-1">
            <kbd className="cmdk-kbd">↵</kbd>
          </span>
        </div>
      </div>
    );
  };

  const activeDescendantId = activeItem ? `cmdk-opt-${activeIndex}` : undefined;

  const content = (
    <div
      className="cmdk-backdrop fixed inset-0 z-[120] flex items-start justify-center pt-[8vh] sm:pt-[11vh] px-3 sm:px-4"
      onMouseDown={e => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="cmdk-panel w-full max-w-3xl rounded-xl bg-surface-canvas border border-border-mid overflow-hidden flex flex-col max-h-[78vh]"
      >
        {/* Top luminous telemetry beam */}
        <div className="cmdk-beam" data-loading={loading || filesLoading ? 'true' : 'false'} />

        {/* Search input header */}
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-border-subtle">
          {leadingIcon}

          {repoContext && (
            <span
              className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded-md bg-brand/10 text-txt-brand border border-brand/25 shrink-0 max-w-[180px] truncate"
              title={`Current repository context: ${repoContext.repoPath}`}
            >
              <FolderGit2 className="w-3 h-3 shrink-0" />
              <span className="truncate">{repoContext.repoPath}</span>
            </span>
          )}

          {parsed.prefixChar && (
            <span className="inline-flex items-center text-[11px] font-mono font-semibold px-1.5 py-0.5 rounded bg-brand text-white shrink-0">
              {parsed.prefixChar} {effectiveScope}
            </span>
          )}

          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmdk-listbox"
            aria-activedescendant={activeDescendantId}
            aria-label="Search Nixre repositories, issues, files, and commands"
            placeholder={
              repoContext
                ? `Search ${repoContext.repoPath}, /files, #issues, or >commands…`
                : 'Search repositories, #issues, @spaces, !deploys, or >commands…'
            }
            value={rawQuery}
            onChange={e => setRawQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            autoComplete="off"
            spellCheck={false}
            className="flex-1 min-w-0 bg-transparent text-sm text-txt-primary placeholder:text-txt-tertiary outline-none"
          />

          {rawQuery && (
            <button
              type="button"
              onClick={() => {
                setRawQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="p-1 rounded text-txt-tertiary hover:text-txt-primary hover:bg-surface-subtle transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={close}
            aria-label="Close command palette"
            className="cmdk-kbd hover:text-txt-primary transition cursor-pointer"
          >
            Esc
          </button>
        </div>

        {/* Scope filter ribbon */}
        <div
          className="flex items-center gap-1 px-3 py-2 border-b border-border-subtle bg-surface-base overflow-x-auto"
          role="tablist"
          aria-label="Search scope"
        >
          {availableScopes.map(s => {
            const active = effectiveScope === s.id;
            const count = counts[s.id];
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  if (parsed.prefixChar) setRawQuery(parsed.term);
                  setManualScope(s.id);
                  inputRef.current?.focus();
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition ${
                  active
                    ? 'bg-brand text-white shadow-sm'
                    : 'text-txt-secondary hover:text-txt-primary hover:bg-surface-subtle'
                }`}
              >
                {s.prefix && (
                  <span
                    className={`font-mono text-[10px] ${
                      active ? 'text-white/80' : 'text-txt-tertiary'
                    }`}
                  >
                    {s.prefix}
                  </span>
                )}
                <span>{s.label}</span>
                {count > 0 && s.id !== 'all' && (
                  <span
                    className={`font-mono text-[10px] px-1 rounded ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-surface-subtle text-txt-tertiary'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Main split cockpit: Results + Inspector */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <ul
            ref={listRef}
            id="cmdk-listbox"
            role="listbox"
            aria-label="Search results"
            className="flex-1 md:w-[58%] md:flex-none overflow-y-auto py-2 px-1.5 space-y-2.5 min-h-[260px] max-h-[52vh]"
          >
            {items.length === 0 ? (
              <li className="px-4 py-12 text-center space-y-2">
                <p className="text-sm font-medium text-txt-secondary">
                  {loading || filesLoading
                    ? 'Searching Nixre…'
                    : parsed.term
                    ? `No matches for "${parsed.term}"`
                    : 'Nothing here yet'}
                </p>
                {!loading && !filesLoading && parsed.term && (
                  <p className="text-xs text-txt-tertiary">
                    Press <kbd className="cmdk-kbd">Tab</kbd> to switch scopes or try a shorter
                    keyword.
                  </p>
                )}
              </li>
            ) : (
              grouped.map(group => (
                <li key={group.name} role="presentation" className="space-y-0.5">
                  <div className="px-3 py-1 flex items-center justify-between">
                    <span className="text-[10px] font-mono font-semibold uppercase tracking-wider text-txt-tertiary">
                      {group.name}
                    </span>
                    {group.name === 'Recent' && (
                      <button
                        type="button"
                        onClick={() => {
                          clearRecents();
                          setRecents([]);
                        }}
                        className="inline-flex items-center gap-1 text-[10px] font-mono text-txt-tertiary hover:text-txt-primary transition"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                        <span>Clear</span>
                      </button>
                    )}
                  </div>
                  <div className="space-y-0.5">
                    {group.entries.map(({ item, index }) => {
                      const isActive = index === activeIndex;
                      return (
                        <div
                          key={item.id}
                          id={`cmdk-opt-${index}`}
                          role="option"
                          aria-selected={isActive}
                          data-active={isActive ? 'true' : 'false'}
                          onMouseEnter={() => setActiveIndex(index)}
                          onClick={() => navigateAndRecord(item)}
                          className="cmdk-row group flex items-center gap-2.5 pl-3.5 pr-2.5 py-2 rounded-lg cursor-pointer transition-colors"
                        >
                          {renderItemIcon(item)}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`text-sm truncate ${
                                  item.kind === 'repo' || item.kind === 'file' || item.kind === 'space'
                                    ? 'font-mono'
                                    : 'font-medium'
                                } ${isActive ? 'text-txt-primary' : 'text-txt-secondary'}`}
                              >
                                <HighlightedText text={item.title} hits={item.hits} />
                              </span>
                              {item.kind === 'issue' && item.issue && (
                                <span
                                  className={`text-[10px] font-mono px-1.5 py-0.2 rounded border shrink-0 ${statusPillClasses(
                                    item.issue.state,
                                  )}`}
                                >
                                  #{item.issue.number}
                                </span>
                              )}
                              {item.kind === 'pull' && item.pull && (
                                <span
                                  className={`text-[10px] font-mono px-1.5 py-0.2 rounded border shrink-0 ${statusPillClasses(
                                    item.pull.is_draft ? 'draft' : item.pull.state,
                                  )}`}
                                >
                                  #{item.pull.number}
                                </span>
                              )}
                              {item.kind === 'deployment' && item.deployment && (
                                <span
                                  className={`text-[10px] font-mono px-1.5 py-0.2 rounded border shrink-0 ${statusPillClasses(
                                    item.deployment.status,
                                  )}`}
                                >
                                  {item.deployment.status}
                                </span>
                              )}
                            </div>
                            {item.subtitle && (
                              <p className="text-[11px] text-txt-tertiary truncate mt-0.5 font-mono">
                                {item.subtitle}
                              </p>
                            )}
                          </div>
                          {isActive && (
                            <CornerDownLeft className="w-3.5 h-3.5 text-txt-brand shrink-0" />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </li>
              ))
            )}
          </ul>

          {/* Right live preview inspector (desktop) */}
          <aside
            aria-label="Selection preview"
            className="hidden md:flex md:w-[42%] flex-col border-l border-border-subtle bg-surface-base overflow-y-auto"
          >
            {renderInspector(activeItem)}
          </aside>
        </div>

        {/* Footer keycap legend */}
        <div className="px-4 py-2 border-t border-border-subtle bg-surface-base flex items-center justify-between gap-2 text-[11px] text-txt-tertiary">
          <div className="flex items-center flex-wrap gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <kbd className="cmdk-kbd">↑</kbd>
              <kbd className="cmdk-kbd">↓</kbd>
              <span>move</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="cmdk-kbd">↵</kbd>
              <span>open</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="cmdk-kbd">Tab</kbd>
              <span>scope</span>
            </span>
            <span className="hidden sm:inline-flex items-center gap-1">
              <kbd className="cmdk-kbd">&gt;</kbd>
              <span>cmds</span>
            </span>
            <span className="hidden sm:inline-flex items-center gap-1">
              <kbd className="cmdk-kbd">#</kbd>
              <span>issues</span>
            </span>
            {repoContext && (
              <span className="hidden sm:inline-flex items-center gap-1">
                <kbd className="cmdk-kbd">/</kbd>
                <span>files</span>
              </span>
            )}
          </div>
          <span className="font-mono text-[10px] shrink-0">
            {isMac ? '⌘K' : 'Ctrl+K'} · {items.length} {items.length === 1 ? 'hit' : 'hits'}
          </span>
        </div>
      </div>
    </div>
  );

  return createPortal(content, document.body);
};
