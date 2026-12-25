// Nixre Core REST API Client — 100% sovereign (nixre-core backend).

export interface User {
  id: number;
  uid: string;
  email: string;
  display_name: string;
  admin: boolean;
  blocked?: boolean;
  avatar_url?: string;
  socials?: SocialLink[];
  created?: number;
  updated?: number;
}

export interface ProfileReadme {
  exists: boolean;
  hasReadme: boolean;
  repo: { path: string; default_branch: string; readme: string } | null;
}

export interface ProfileOrg {
  uid: string;
  avatar_url?: string;
}

export interface SpaceMember {
  uid: string;
  display_name: string;
  role: string;
  avatar_url?: string;
}

export interface ContributionDay {
  date: string;
  count: number;
}

export interface Contributions {
  year: number;
  total: number;
  days: ContributionDay[];
}

export interface Space {
  id: number;
  uid: string;
  path: string;
  description: string;
  is_public: boolean;
  is_personal?: boolean;
  avatar_url?: string;
  socials?: SocialLink[];
  is_member?: boolean;
  role?: string | null;
  can_manage?: boolean;
  can_transfer?: boolean;
  profile_readme?: ProfileReadme;
  created: number;
  created_by: number;
  updated: number;
}

export interface Repository {
  id: number;
  uid: string;
  path: string;
  description: string;
  is_public: boolean;
  default_branch: string;
  git_url: string;
  git_ssh_url: string;
  size: number;
  num_forks: number;
  num_pulls: number;
  num_open_pulls: number;
  num_closed_pulls: number;
  num_merged_pulls: number;
  created: number;
  updated: number;
  can_write?: boolean;
  stars?: number;
  starred?: boolean;
  require_checks?: boolean;
}

export interface CommitIdentity {
  name: string;
  email: string;
}

export interface CommitActor {
  identity: CommitIdentity;
  when: string;
  uid?: string | null;
  display_name?: string;
  avatar?: string;
  avatar_url?: string;
  linked?: boolean;
}

export interface Commit {
  sha: string;
  title: string;
  message: string;
  author: CommitActor;
  committer: CommitActor;
  parents?: string[];
}

export interface CommitDetail {
  commit: Commit;
  stats: { additions: number; deletions: number; changes: number };
  files: FileDiff[];
}

export interface SocialLink {
  platform: string;
  url: string;
}

export interface UserGoal {
  id: string;
  label: string;
  current: number;
  target: number;
  done: boolean;
  count?: number;
  repo?: { space_uid: string; uid: string; path: string; default_branch: string; readme: string } | null;
}

export interface ActivityActor {
  uid: string | null;
  display_name: string;
  avatar_url: string;
}

interface ActivityBase {
  id: string;
  at: number;
  actor: ActivityActor | null;
  repo?: string;
}

export type ActivityEvent =
  | (ActivityBase & { kind: 'push'; repo: string; count: number; commits: { sha: string; short_sha: string; title: string }[] })
  | (ActivityBase & { kind: 'pr_opened' | 'pr_merged' | 'pr_closed'; repo: string; number: number; title: string; draft: boolean })
  | (ActivityBase & { kind: 'star' | 'repo_created'; repo: string })
  | (ActivityBase & { kind: 'deploy_live' | 'deploy_failed'; repo: string; service: string; ref: string; short_sha: string; trigger: string; duration_ms: number | null })
  | (ActivityBase & { kind: 'run_success' | 'run_failure'; repo: string; workflow: string; run_number: number; ref: string; short_sha: string })
  | (ActivityBase & { kind: 'user_joined' });

export type ActivityKind = ActivityEvent['kind'];

export interface ActivityDay {
  date: string;
  commits: number;
  prs: number;
  other: number;
}

export interface ActivityContributor extends ActivityActor {
  count: number;
  commits: number;
  prs: number;
}

export interface ActivityFeed {
  window_days: number;
  events: ActivityEvent[];
  daily: ActivityDay[];
  contributors: ActivityContributor[];
  stats: {
    repos: number;
    open_prs: number;
    commits_7d: number;
    contributors_7d: number;
    /** Commit authors in the last 7 days with no matching Nixre account. */
    external_contributors_7d?: number;
    live_services: number;
    members: number | null;
  };
}

export interface UserGoals {
  goals: UserGoal[];
}

export interface EnvFeedbackReport {
  missing_binaries: string[];
  missing_packages: string[];
  missing_nixre_tools: string[];
  permission_gaps: string[];
  dockerfile_suggestions: string[];
  notes: string;
}

export interface EnvFeedback {
  id: string;
  user_id: string;
  conversation_id: string | null;
  repo_path: string;
  report: EnvFeedbackReport;
  created_at: string;
}

export interface UserProfile {
  uid: string;
  display_name: string;
  email: string;
  is_self: boolean;
  is_member?: boolean;
  is_admin: boolean;
  bio: string;
  is_public: boolean;
  avatar: string;
  avatar_url?: string;
  socials?: SocialLink[];
  profile_readme?: ProfileReadme;
  created: number;
  orgs?: ProfileOrg[];
  repos: Repository[];
}

export interface Branch {
  name: string;
  sha: string;
  commit?: Commit;
  /** Commits on this branch the default branch lacks. */
  ahead?: number;
  /** Commits on the default branch this branch lacks. */
  behind?: number;
}

export interface TreeEntry {
  path: string;
  name: string;
  type: 'blob' | 'tree';
  mode: number;
  sha: string;
  size?: number;
}

export interface IssueAuthor { uid: string; display_name: string }
export interface Issue {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];
  source: 'user' | 'security-scan' | 'agent';
  author: IssueAuthor;
  created: number;
  updated: number;
  closed?: number;
  comment_count: number;
}
export interface IssueComment {
  id: number;
  body: string;
  author: IssueAuthor;
  source: 'user' | 'security-scan' | 'agent';
  created: number;
}

export interface SecurityScanSettings {
  enabled: boolean;
  intervalHours: number;
  providerId: number | null;
  model: string;
  coreRepo: string;
}
export interface SecurityScanProvider {
  id: number;
  label: string;
  provider: string;
  models: string[];
  defaultModel: string;
}
export interface SecurityScanRun {
  id: number;
  started: number;
  finished: number | null;
  status: 'running' | 'ok' | 'error' | 'skipped';
  trigger: 'schedule' | 'manual';
  summary: string;
  error: string | null;
  findings: number;
  issues_created: number;
  report: { markdown: string } | null;
}
export interface SecurityScanState {
  settings: SecurityScanSettings;
  providers: SecurityScanProvider[];
  running: boolean;
  nextRunAt: number | null;
  runs: SecurityScanRun[];
}

export interface PullRequest {
  number: number;
  title: string;
  description: string;
  state: 'open' | 'merged' | 'closed';
  is_draft: boolean;
  source_branch: string;
  target_branch: string;
  author: {
    uid: string;
    display_name: string;
    email: string;
  };
  created: number;
  updated: number;
  merged?: number;
  merged_by?: {
    uid: string;
    display_name: string;
  };
  /** Commits on the source branch the target lacks (detail route only). */
  ahead?: number;
  /** Commits on the target branch the source lacks — how stale the branch is. */
  behind?: number;
}

export interface FileDiff {
  sha: string;
  old_sha?: string;
  path: string;
  old_path?: string;
  status: 'UNDEFINED' | 'ADDED' | 'MODIFIED' | 'DELETED' | 'RENAMED' | 'COPIED';
  additions: number;
  deletions: number;
  changes: number;
  patch?: string; // base64-encoded unified diff, see lib/diff.ts
  is_binary: boolean;
  is_submodule: boolean;
}

export interface PublicKey {
  id: number;
  identifier: string;
  fingerprint: string;
  content: string;
  created: number;
}

export interface Token {
  identifier: string;
  type: string;
  issued_at: number;
  expires_at: number;
}

export interface UserSecret {
  kind: string;
  configured: boolean;
  key_mask?: string | null;
}

export interface GithubRepoInfo {
  full_name: string;
  private: boolean;
  description: string;
  updated_at: string;
}

export interface GithubReposResult {
  configured: boolean;
  valid: boolean;
  repos: GithubRepoInfo[];
  message?: string;
}

export interface UserStt {
  configured: boolean;
  base_url: string | null;
  model: string | null;
  key_mask?: string | null;
}

class ApiClient {
  async getInstanceUpdates() {
    return this.request<import('./instanceUpdates').UpdateState>('/admin/updates');
  }
  async checkInstanceUpdate(requestId: string) {
    return this.request<import('./instanceUpdates').UpdateState>('/admin/updates/check', { method: 'POST', body: JSON.stringify({ requestId }) });
  }
  async applyInstanceUpdate(input: { requestId: string; planId: string; target: string; expectedBase: string }) {
    return this.request<import('./instanceUpdates').UpdateState>('/admin/updates/apply', { method: 'POST', body: JSON.stringify(input) });
  }
  // nixre-core owns every route (sovereignty complete, phase 4). The session
  // token is a core session (`nxs_...`) or a personal access token
  // (`nxp_...`); both resolve through the same backend middleware.
  private getHeaders(): HeadersInit {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const token = localStorage.getItem('nixre_token');
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const hadToken = Boolean(localStorage.getItem('nixre_token'));
    const res = await fetch(`/api/v1${path}`, {
      ...options,
      headers: {
        ...this.getHeaders(),
        ...(options.headers as Record<string, string> | undefined),
      },
      credentials: 'include',
    });

    if (res.status === 401) {
      localStorage.removeItem('nixre_token');
      localStorage.removeItem('nixre_user');
      // Guests browse public repos and profiles without an account, so a 401
      // only sends someone to /login when their session expired mid-use. The
      // startup `/user` probe never redirects: a stale token just means guest.
      if (
        hadToken &&
        path !== '/user' &&
        window.location.pathname !== '/login' &&
        window.location.pathname !== '/register'
      ) {
        window.location.href = '/login';
      }
      const err = new Error('Unauthorized') as Error & { status?: number };
      err.status = 401;
      throw err;
    }

    if (!res.ok) {
      let msg = `HTTP error ${res.status}`;
      let body: Record<string, unknown> | undefined;
      try {
        body = (await res.json()) as Record<string, unknown> | undefined;
        if (body && typeof body.message === "string") msg = body.message;
      } catch {}
      const err = new Error(msg) as Error & { status?: number; body?: Record<string, unknown> };
      err.status = res.status;
      err.body = body;
      throw err;
    }

    const contentType = res.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      return res.json();
    }
    return {} as T;
  }

  // Auth endpoints
  async login(login_identifier: string, password: string):Promise<{ access_token: string; user: User }> {
    const data = await this.request<{ access_token: string }>('/login', {
      method: 'POST',
      body: JSON.stringify({ login_identifier, password }),
    });
    localStorage.setItem('nixre_token', data.access_token);
    const user = await this.currentUser();
    localStorage.setItem('nixre_user', JSON.stringify(user));
    return { access_token: data.access_token, user };
  }

  async register(uid: string, email: string, display_name: string, password: string): Promise<{ access_token: string; user: User }> {
    const data = await this.request<{ access_token: string }>('/register', {
      method: 'POST',
      body: JSON.stringify({ uid, email, display_name, password }),
    });
    localStorage.setItem('nixre_token', data.access_token);
    const user = await this.currentUser();
    localStorage.setItem('nixre_user', JSON.stringify(user));
    return { access_token: data.access_token, user };
  }

  async currentUser(): Promise<User> {
    return this.request<User>('/user');
  }

  async logout(): Promise<void> {
    try {
      await this.request('/logout', { method: 'POST' });
    } catch {}
    localStorage.removeItem('nixre_token');
    localStorage.removeItem('nixre_user');
  }

  // Spaces (Organizations)
  async listSpaces(): Promise<Space[]> {
    try {
      const memberships = await this.request<any[]>('/user/memberships');
      if (Array.isArray(memberships) && memberships.length > 0) {
        return memberships.map(m => this.normalizeSpace(m.space));
      }
    } catch {}
    try {
      const direct = await this.request<Space[]>('/spaces');
      if (Array.isArray(direct)) return direct;
    } catch {}
    return [];
  }

  async getSpace(spaceRef: string): Promise<Space> {
    const res = await this.request<any>(`/spaces/${spaceRef}`);
    return this.normalizeSpace(res);
  }

  async updateSpace(
    spaceUid: string,
    update: { description?: string; is_public?: boolean; socials?: SocialLink[] },
  ): Promise<Space> {
    const res = await this.request<any>(`/spaces/${spaceUid}`, {
      method: 'PATCH',
      body: JSON.stringify(update),
    });
    return this.normalizeSpace(res);
  }

  private normalizeSpace(res: any): Space {
    return {
      id: res.id,
      uid: res.identifier || res.path || res.uid,
      path: res.path || res.identifier,
      description: res.description || '',
      is_public: res.is_public ?? false,
      is_personal: res.is_personal ?? false,
      is_member: res.is_member ?? false,
      role: res.role ?? null,
      can_manage: res.can_manage ?? false,
      can_transfer: res.can_transfer ?? false,
      avatar_url: res.avatar_url || '',
      socials: Array.isArray(res.socials) ? res.socials : [],
      profile_readme: res.profile_readme,
      created: res.created || 0,
      created_by: res.created_by || 0,
      updated: res.updated || 0,
    };
  }

  async createSpace(uid: string, description: string, is_public = false): Promise<Space> {
    const res = await this.request<any>('/spaces', {
      method: 'POST',
      body: JSON.stringify({ uid, description, is_public }),
    });
    return {
      id: res.id,
      uid: res.identifier || res.path || res.uid,
      path: res.path || res.identifier,
      description: res.description || '',
      is_public: res.is_public ?? false,
      is_personal: res.is_personal ?? false,
      avatar_url: res.avatar_url || '',
      created: res.created || 0,
      created_by: res.created_by || 0,
      updated: res.updated || 0,
    };
  }

  // Repositories
  async listRepos(spaceRef?: string): Promise<Repository[]> {
    if (spaceRef) {
      const res = await this.request<any[]>(`/spaces/${spaceRef}/repos`);
      return Array.isArray(res) ? res : [];
    }
    // Fetch spaces first, then fetch all repos across spaces
    const spaces = await this.listSpaces();
    if (spaces.length === 0) {
      try {
        const direct = await this.request<any[]>('/repos');
        return Array.isArray(direct) ? direct : [];
      } catch {
        return [];
      }
    }
    const repoPromises = spaces.map(s => this.request<any[]>(`/spaces/${s.uid}/repos`).catch(() => []));
    const results = await Promise.all(repoPromises);
    const allRepos: Repository[] = [];
    for (const rList of results) {
      if (Array.isArray(rList)) {
        allRepos.push(...rList);
      }
    }
    return allRepos;
  }

  async getRepo(repoRef: string): Promise<Repository> {
    return this.request<Repository>(`/repos/${repoRef}/+`);
  }

  async createRepo(parent_ref: string, uid: string, description: string, is_public = true, readme = true, default_branch = 'main', readmeContent?: string): Promise<Repository> {
    try {
      return await this.request<Repository>('/repos', {
        method: 'POST',
        body: JSON.stringify({
          parent_ref,
          uid,
          description,
          is_public,
          readme,
          default_branch,
          ...(readmeContent !== undefined ? { readmeContent } : {}),
        }),
      });
    } catch (err) {
      // A timed-out first create still writes the row. Retry then looks like
      // "already exists" (or a 502). Open the existing repo instead of failing.
      const msg = err instanceof Error ? err.message : String(err);
      if (/already exists|502/i.test(msg)) {
        try {
          return await this.getRepo(`${parent_ref}/${uid}`);
        } catch {
          /* fall through */
        }
      }
      throw err;
    }
  }

  async updateRepo(repoRef: string, update: { description?: string; is_public?: boolean; require_checks?: boolean }): Promise<Repository> {
    return this.request<Repository>(`/repos/${repoRef}/+`, {
      method: 'PATCH',
      body: JSON.stringify(update),
    });
  }

  async deleteRepo(repoRef: string): Promise<void> {
    await this.request(`/repos/${repoRef}/+`, { method: 'DELETE' });
  }

  async transferRepo(repoRef: string, dest: { space: string; uid?: string }): Promise<Repository> {
    return this.request<Repository>(`/repos/${repoRef}/+/transfer`, {
      method: 'POST',
      body: JSON.stringify(dest),
    });
  }

  // Git / Code Explorer
  // nixre-core serves repo content at /repos/{ref}/+/content/{path}?git_ref={ref}
  // and nests the listing under `content.entries` with `file`/`dir` types. The
  // shape is inherited from the Gitness API this client was written against,
  // which is why `entries` is nested one level deep.
  async getTree(repoRef: string, gitRef = 'main', path = ''): Promise<{ entries: TreeEntry[] }> {
    const pathSegment = path ? `/${path.split('/').map(encodeURIComponent).join('/')}` : '';
    const res = await this.request<any>(`/repos/${repoRef}/+/content${pathSegment}?git_ref=${encodeURIComponent(gitRef)}`);
    const rawEntries: any[] = res.content?.entries || [];
    const entries: TreeEntry[] = rawEntries.map(e => ({
      path: e.path,
      name: e.name,
      type: e.type === 'dir' ? 'tree' : 'blob',
      mode: e.mode ?? 0,
      sha: e.sha,
      size: e.size,
    }));
    return { entries };
  }

  async getRawBlob(repoRef: string, gitRef = 'main', path = ''): Promise<{ content: string; name: string; size: number }> {
    const pathSegment = path ? `/${path.split('/').map(encodeURIComponent).join('/')}` : '';
    const res = await fetch(`/api/v1/repos/${repoRef}/+/raw${pathSegment}?git_ref=${encodeURIComponent(gitRef)}`, {
      headers: this.getHeaders(),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = `HTTP error ${res.status}`;
      try {
        const body = JSON.parse(text);
        if (typeof body.message === "string") msg = body.message;
      } catch {}
      throw new Error(msg);
    }
    return { content: text, name: path.split('/').pop() || '', size: text.length };
  }

  async getCommits(repoRef: string, gitRef = 'main', page = 1, limit = 25, path?: string, follow = false): Promise<{ commits: Commit[] }> {
    const params = new URLSearchParams();
    params.set('git_ref', gitRef);
    params.set('page', String(page));
    params.set('limit', String(limit));
    if (path) params.set('path', path);
    if (follow) params.set('follow', 'true');
    const res = await this.request<any>(`/repos/${repoRef}/+/commits?${params.toString()}`);
    return { commits: res.commits || [] };
  }

  async getCommit(repoRef: string, sha: string): Promise<CommitDetail> {
    return this.request<CommitDetail>(`/repos/${repoRef}/+/commits/${sha}`);
  }

  async commitFiles(
    repoRef: string,
    body: {
      branch: string;
      new_branch?: string;
      message: string;
      files: { path: string; content: string; action: 'create' | 'update' }[];
      base_sha?: string;
    },
  ): Promise<{ sha: string; branch: string }> {
    return this.request(`/repos/${repoRef}/+/commits`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async getUserProfile(uid: string): Promise<UserProfile> {
    return this.request<UserProfile>(`/users/${uid}`);
  }

  async getActivity(limit = 60): Promise<ActivityFeed> {
    return this.request<ActivityFeed>(`/activity?limit=${limit}`);
  }

  async getUserGoals(uid: string): Promise<UserGoals> {
    return this.request<UserGoals>(`/users/${uid}/goals`);
  }

  async getContributions(kind: 'user' | 'space', uid: string, year: number): Promise<Contributions> {
    const path = kind === 'user' ? `/users/${uid}/contributions` : `/spaces/${uid}/contributions`;
    return this.request<Contributions>(`${path}?year=${year}`);
  }

  async listSpaceMembers(spaceUid: string): Promise<SpaceMember[]> {
    const res = await this.request<SpaceMember[]>(`/spaces/${spaceUid}/members`);
    return Array.isArray(res) ? res : [];
  }

  async addSpaceMember(spaceUid: string, uid: string, role: 'admin' | 'member' = 'member'): Promise<SpaceMember[]> {
    const res = await this.request<SpaceMember[]>(`/spaces/${spaceUid}/members`, {
      method: 'POST',
      body: JSON.stringify({ uid, role }),
    });
    return Array.isArray(res) ? res : [];
  }

  async updateSpaceMember(spaceUid: string, userUid: string, role: 'admin' | 'member'): Promise<SpaceMember[]> {
    const res = await this.request<SpaceMember[]>(`/spaces/${spaceUid}/members/${userUid}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
    return Array.isArray(res) ? res : [];
  }

  async removeSpaceMember(spaceUid: string, userUid: string): Promise<SpaceMember[]> {
    const res = await this.request<SpaceMember[]>(`/spaces/${spaceUid}/members/${userUid}`, {
      method: 'DELETE',
    });
    return Array.isArray(res) ? res : [];
  }

  async transferSpace(spaceUid: string, uid: string): Promise<{ space: Space; members: SpaceMember[] }> {
    const res = await this.request<any>(`/spaces/${spaceUid}/transfer`, {
      method: 'POST',
      body: JSON.stringify({ uid }),
    });
    return {
      space: this.normalizeSpace(res),
      members: Array.isArray(res.members) ? res.members : [],
    };
  }

  async updateUserProfile(update: { display_name?: string; socials?: SocialLink[] }): Promise<User> {
    return this.request<User>('/user/profile', {
      method: 'PUT',
      body: JSON.stringify(update),
    });
  }

  async getBranches(repoRef: string): Promise<Branch[]> {
    const res = await this.request<any>(`/repos/${repoRef}/+/branches`);
    return res.branches || res || [];
  }

  // Issues
  async listIssues(repoRef: string, state: 'open' | 'closed' | 'all' = 'open'): Promise<Issue[]> {
    return this.request<Issue[]>(`/repos/${repoRef}/+/issues?state=${state}`);
  }

  async getIssue(repoRef: string, n: number): Promise<{ issue: Issue; comments: IssueComment[] }> {
    return this.request(`/repos/${repoRef}/+/issues/${n}`);
  }

  async createIssue(repoRef: string, title: string, body: string, labels: string[] = []): Promise<Issue> {
    return this.request<Issue>(`/repos/${repoRef}/+/issues`, {
      method: 'POST',
      body: JSON.stringify({ title, body, labels }),
    });
  }

  async updateIssue(
    repoRef: string,
    n: number,
    patch: { title?: string; body?: string; state?: 'open' | 'closed'; labels?: string[] },
  ): Promise<Issue> {
    return this.request<Issue>(`/repos/${repoRef}/+/issues/${n}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async commentOnIssue(repoRef: string, n: number, body: string): Promise<IssueComment> {
    return this.request<IssueComment>(`/repos/${repoRef}/+/issues/${n}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
  }

  // Security scan (admin)
  async getSecurityScan(): Promise<SecurityScanState> {
    return this.request<SecurityScanState>('/admin/security-scan');
  }

  async saveSecurityScan(settings: SecurityScanSettings): Promise<SecurityScanState> {
    return this.request<SecurityScanState>('/admin/security-scan', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  }

  async runSecurityScan(): Promise<{ started: boolean }> {
    return this.request('/admin/security-scan/run', { method: 'POST' });
  }

  async getSecurityScanRun(id: number): Promise<SecurityScanRun> {
    return this.request<SecurityScanRun>(`/admin/security-scan/runs/${id}`);
  }

  // Pull Requests
  async listPullRequests(repoRef: string, state = 'open', page = 1): Promise<PullRequest[]> {
    const res = await this.request<any>(`/repos/${repoRef}/+/pullreq?state=${state}&page=${page}`);
    return res.pullrequests || res || [];
  }

  async getPullRequest(repoRef: string, prNumber: number): Promise<PullRequest> {
    return this.request<PullRequest>(`/repos/${repoRef}/+/pullreq/${prNumber}`);
  }

  async createPullRequest(repoRef: string, title: string, description: string, source_branch: string, target_branch: string): Promise<PullRequest> {
    return this.request<PullRequest>(`/repos/${repoRef}/+/pullreq`, {
      method: 'POST',
      body: JSON.stringify({
        title,
        description,
        source_branch,
        target_branch,
      }),
    });
  }

  async mergePullRequest(repoRef: string, prNumber: number, method = 'merge'): Promise<void> {
    return this.request(`/repos/${repoRef}/+/pullreq/${prNumber}/merge`, {
      method: 'POST',
      body: JSON.stringify({ method }),
    });
  }

  async getPullRequestDiff(repoRef: string, prNumber: number): Promise<FileDiff[]> {
    const res = await this.request<FileDiff[]>(`/repos/${repoRef}/+/pullreq/${prNumber}/diff?include_patch=true`);
    return Array.isArray(res) ? res : [];
  }

  /**
   * Branch-to-branch diff without a PR (assistant description drafting).
   * `base` is the branch being merged INTO (the target); `head` carries the new
   * work (the source). Three-dot semantics against base's current head, so
   * anything already merged is excluded. Getting these the wrong way round
   * describes the target instead of the change.
   */
  async compareBranches(repoRef: string, base: string, head: string): Promise<FileDiff[]> {
    const res = await this.request<FileDiff[]>(
      `/repos/${repoRef}/+/compare?base=${encodeURIComponent(base)}&head=${encodeURIComponent(head)}`,
    );
    return Array.isArray(res) ? res : [];
  }

  /** Commits in `head` that `base` does not have yet, newest first. */
  async compareCommits(repoRef: string, base: string, head: string): Promise<Commit[]> {
    const res = await this.request<Commit[]>(
      `/repos/${repoRef}/+/compare/commits?base=${encodeURIComponent(base)}&head=${encodeURIComponent(head)}`,
    );
    return Array.isArray(res) ? res : [];
  }

  /** Commits a PR has still to land, recomputed against the target's head. */
  async getPullRequestCommits(repoRef: string, prNumber: number): Promise<Commit[]> {
    const res = await this.request<Commit[]>(`/repos/${repoRef}/+/pullreq/${prNumber}/commits`);
    return Array.isArray(res) ? res : [];
  }

  // Keys & Tokens
  async listPublicKeys(): Promise<PublicKey[]> {
    const res = await this.request<any>('/user/publickeys');
    return res.keys || res || [];
  }

  async addPublicKey(identifier: string, content: string): Promise<PublicKey> {
    return this.request<PublicKey>('/user/publickeys', {
      method: 'POST',
      body: JSON.stringify({ identifier, content }),
    });
  }

  async deletePublicKey(identifier: string): Promise<void> {
    return this.request(`/user/publickeys/${encodeURIComponent(identifier)}`, { method: 'DELETE' });
  }

  // Extra emails whose commits count as this account's.
  async listGitEmails(): Promise<{ primary: string; emails: { email: string; created: number }[] }> {
    return this.request('/user/emails');
  }

  async addGitEmail(email: string): Promise<{ primary: string; emails: { email: string; created: number }[] }> {
    return this.request('/user/emails', { method: 'POST', body: JSON.stringify({ email }) });
  }

  async deleteGitEmail(email: string): Promise<void> {
    return this.request(`/user/emails/${encodeURIComponent(email)}`, { method: 'DELETE' });
  }

  async listTokens(): Promise<Token[]> {
    const res = await this.request<any>('/user/tokens');
    return res.tokens || res || [];
  }

  async createToken(identifier: string, lifetime: number): Promise<{ access_token: string; token: Token }> {
    return this.request('/user/tokens', {
      method: 'POST',
      body: JSON.stringify({ identifier, lifetime }),
    });
  }

  async deleteToken(identifier: string): Promise<void> {
    return this.request(`/user/tokens/${encodeURIComponent(identifier)}`, { method: 'DELETE' });
  }

  async listSecrets(): Promise<UserSecret[]> {
    const res = await this.request<UserSecret[]>('/user/secrets');
    return Array.isArray(res) ? res : [];
  }

  async setGithubSecret(token: string): Promise<UserSecret> {
    return this.request<UserSecret>('/user/secrets/github', {
      method: 'PUT',
      body: JSON.stringify({ token }),
    });
  }

  async deleteGithubSecret(): Promise<void> {
    await this.request('/user/secrets/github', { method: 'DELETE' });
  }

  // The user's github.com repositories, via their stored PAT. The backend
  // answers 200 with an envelope so an invalid PAT never trips the global
  // 401 handler in request().
  async listGithubRepos(): Promise<GithubReposResult> {
    return this.request<GithubReposResult>('/ai/github/repos');
  }

  async getStt(): Promise<UserStt> {
    return this.request<UserStt>('/user/stt');
  }

  async setStt(body: { base_url: string; model: string; api_key?: string }): Promise<UserStt> {
    return this.request<UserStt>('/user/stt', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  async deleteStt(): Promise<void> {
    await this.request('/user/stt', { method: 'DELETE' });
  }

  async transcribeAudio(audio: string, format: string): Promise<{ text: string }> {
    return this.request<{ text: string }>('/ai/transcribe', {
      method: 'POST',
      body: JSON.stringify({ audio, format }),
    });
  }

  async listEnvFeedback(): Promise<EnvFeedback[]> {
    const res = await this.request<{ reports?: EnvFeedback[] }>('/ai/env-feedback');
    return Array.isArray(res.reports) ? res.reports : [];
  }

  // Avatar uploads
  async setUserAvatar(data: string, mime: string): Promise<{ ok: boolean; avatar_url: string }> {
    return this.request('/user/avatar', {
      method: 'POST',
      body: JSON.stringify({ data, mime }),
    });
  }

  async removeUserAvatar(): Promise<void> {
    await this.request('/user/avatar', { method: 'DELETE' });
  }

  async setSpaceAvatar(spaceUid: string, data: string, mime: string): Promise<{ ok: boolean; avatar_url: string }> {
    return this.request(`/spaces/${spaceUid}/avatar`, {
      method: 'POST',
      body: JSON.stringify({ data, mime }),
    });
  }

  async removeSpaceAvatar(spaceUid: string): Promise<void> {
    await this.request(`/spaces/${spaceUid}/avatar`, { method: 'DELETE' });
  }

  // Admin Controls
  async listUsers(): Promise<User[]> {
    const res = await this.request<any>('/users');
    return res.users || res || [];
  }

  async getRegistrationStatus(): Promise<{ closed: boolean }> {
    return this.request<{ closed: boolean }>('/admin/registration');
  }

  async setRegistrationClosed(closed: boolean): Promise<{ closed: boolean }> {
    return this.request<{ closed: boolean }>('/admin/registration', {
      method: 'PUT',
      body: JSON.stringify({ closed }),
    });
  }

  // -----------------------------------------------------------------------
  // Deployments — Docker app services attached to repos.
  // -----------------------------------------------------------------------

  listDeployServices(space: string, repo: string): Promise<DeployService[]> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services`);
  }

  detectDockerfiles(
    space: string,
    repo: string,
    rootDir: string,
    ref?: string,
  ): Promise<{ ref: string; root_dir: string; dockerfiles: DockerfileCandidate[] }> {
    const params = new URLSearchParams({ root_dir: rootDir });
    if (ref) params.set('ref', ref);
    return this.request(`/repos/${space}/${repo}/+/deployments/dockerfiles?${params}`);
  }

  createDeployService(
    space: string,
    repo: string,
    input: {
      name: string;
      root_dir: string;
      dockerfile_path: string;
      branch?: string;
      ref?: string;
      container_port: number;
      cpu_cores?: number;
      memory_mb?: number;
      auto_deploy?: boolean;
      env?: Record<string, string>;
      /** Optional Docker runtime options (binds, caps, health path, …). */
      runtime_options?: Record<string, unknown> | null;
    },
  ): Promise<DeployService> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  patchDeployService(
    space: string,
    repo: string,
    serviceId: number,
    patch: Partial<{
      name: string;
      root_dir: string;
      dockerfile_path: string;
      branch: string;
      auto_deploy: boolean;
      container_port: number;
      cpu_nano_cpus: number;
      memory_bytes: number;
      preserve_status_min: number;
      success_retention_hours: number;
      failure_retention_hours: number;
      desired_state: 'running' | 'stopped';
      /** Partial secret merge: KEY -> value upserts, KEY -> null deletes. */
      env: Record<string, string | null>;
      /** Full replace with an object; explicit null clears back to legacy. */
      runtime_options?: Record<string, unknown> | null;
    }>,
  ): Promise<DeployService> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services/${serviceId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  deleteDeployService(space: string, repo: string, serviceId: number): Promise<void> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services/${serviceId}`, {
      method: 'DELETE',
    });
  }

  listEnvVars(space: string, repo: string, serviceId: number): Promise<EnvVarInfo[]> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services/${serviceId}/env`);
  }

  setEnvVars(
    space: string,
    repo: string,
    serviceId: number,
    vars: Record<string, string>,
  ): Promise<{ ok: boolean; keys: string[] }> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services/${serviceId}/env`, {
      method: 'PUT',
      body: JSON.stringify({ vars }),
    });
  }

  removeEnvVar(space: string, repo: string, serviceId: number, key: string): Promise<void> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/env/${encodeURIComponent(key)}`,
      { method: 'DELETE' },
    );
  }

  revealEnvVar(
    space: string,
    repo: string,
    serviceId: number,
    key: string,
  ): Promise<{ key: string; value: string }> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/env/${encodeURIComponent(key)}/reveal`,
    );
  }

  deployService(
    space: string,
    repo: string,
    serviceId: number,
    ref?: string,
  ): Promise<{ deploymentId: number | null; deployment?: DeploymentRecord }> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services/${serviceId}/deploy`, {
      method: 'POST',
      body: JSON.stringify(ref ? { ref } : {}),
    });
  }

  cancelDeploymentRun(space: string, repo: string, serviceId: number): Promise<{ ok: boolean }> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/deployments/latest/cancel`,
      { method: 'POST' },
    );
  }

  listDeployments(space: string, repo: string, serviceId: number, limit = 30): Promise<DeploymentRecord[]> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/deployments?limit=${limit}`,
    );
  }

  getDeployment(
    space: string,
    repo: string,
    serviceId: number,
    deploymentId: number,
  ): Promise<DeploymentDetail> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/deployments/${deploymentId}`,
    );
  }

  redeployDeployment(
    space: string,
    repo: string,
    serviceId: number,
    deploymentId: number,
  ): Promise<unknown> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/deployments/${deploymentId}/redeploy`,
      { method: 'POST', body: '{}' },
    );
  }

  rollbackDeployment(
    space: string,
    repo: string,
    serviceId: number,
    deploymentId: number,
  ): Promise<unknown> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/deployments/${deploymentId}/rollback`,
      { method: 'POST', body: '{}' },
    );
  }

  deleteDeploymentRecord(
    space: string,
    repo: string,
    serviceId: number,
    deploymentId: number,
  ): Promise<void> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/deployments/${deploymentId}`,
      { method: 'DELETE' },
    );
  }

  httpLogs(
    space: string,
    repo: string,
    serviceId: number,
    opts: { min_status?: number; class?: string; q?: string; limit?: number } = {},
  ): Promise<HttpLogsResponse> {
    const params = new URLSearchParams();
    if (opts.min_status != null) params.set('min_status', String(opts.min_status));
    if (opts.class) params.set('class', opts.class);
    if (opts.q) params.set('q', opts.q);
    if (opts.limit != null) params.set('limit', String(opts.limit));
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/http-logs?${params}`,
    );
  }

  serviceStats(space: string, repo: string, serviceId: number): Promise<StatsSnapshot> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services/${serviceId}/stats`);
  }

  serviceUptime(
    space: string,
    repo: string,
    serviceId: number,
    range: '24h' | '7d' | '30d' = '24h',
  ): Promise<UptimeResponse> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/uptime?range=${range}`,
    );
  }

  listDomains(space: string, repo: string, serviceId: number): Promise<DomainEntry[]> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services/${serviceId}/domains`);
  }

  addDomain(
    space: string,
    repo: string,
    serviceId: number,
    domain: string,
    kind: 'caddy' | 'tunnel' = 'caddy',
    confirm = false,
  ): Promise<DomainEntry> {
    return this.request(`/repos/${space}/${repo}/+/deployments/services/${serviceId}/domains`, {
      method: 'POST',
      body: JSON.stringify({ domain, kind, confirm }),
    });
  }

  removeDomain(
    space: string,
    repo: string,
    serviceId: number,
    domainId: number,
  ): Promise<{ ok: boolean; dns?: { removed: boolean; error?: string } }> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/domains/${domainId}`,
      { method: 'DELETE' },
    );
  }

  retryDomainDns(space: string, repo: string, serviceId: number, domainId: number): Promise<DomainEntry> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/domains/${domainId}/dns`,
      { method: 'POST' },
    );
  }

  /** Prove ownership of an attached domain (DNS TXT challenge). */
  verifyDomain(
    space: string,
    repo: string,
    serviceId: number,
    domainId: number,
    force = false,
  ): Promise<{ id: number; domain: string; verified: boolean; method?: string; message?: string }> {
    return this.request(
      `/repos/${space}/${repo}/+/deployments/services/${serviceId}/domains/${domainId}/verify`,
      { method: 'POST', body: JSON.stringify({ force }) },
    );
  }

  deploymentsOverview(): Promise<DeployService[]> {
    return this.request('/deployments/overview');
  }

  spaceDeployments(space: string): Promise<SpaceDeploymentsBoard> {
    return this.request(`/spaces/${encodeURIComponent(space)}/deployments`);
  }

  // --- Actions (CI/CD) ---------------------------------------------------------
  listWorkflows(repoRef: string, ref?: string): Promise<{ ref: string; sha?: string; workflows: WorkflowInfo[] }> {
    return this.request(`/repos/${repoRef}/+/actions/workflows${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
  }

  listRuns(repoRef: string, filter: { workflow?: string; branch?: string; event?: string; page?: number } = {}): Promise<{ runs: WorkflowRun[] }> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== '') q.set(k, String(v));
    const qs = q.toString();
    return this.request(`/repos/${repoRef}/+/actions/runs${qs ? `?${qs}` : ''}`);
  }

  getRun(repoRef: string, number: number): Promise<{ run: WorkflowRun; jobs: WorkflowJob[]; can_write: boolean }> {
    return this.request(`/repos/${repoRef}/+/actions/runs/${number}`);
  }

  async getJobLog(repoRef: string, number: number, jobId: number): Promise<string> {
    const res = await fetch(`/api/v1/repos/${repoRef}/+/actions/runs/${number}/jobs/${jobId}/log`, { headers: this.getHeaders() });
    if (!res.ok) throw new Error(`HTTP error ${res.status}`);
    return res.text();
  }

  cancelRun(repoRef: string, number: number): Promise<{ ok: boolean }> {
    return this.request(`/repos/${repoRef}/+/actions/runs/${number}/cancel`, { method: 'POST' });
  }

  rerunRun(repoRef: string, number: number): Promise<WorkflowRun> {
    return this.request(`/repos/${repoRef}/+/actions/runs/${number}/rerun`, { method: 'POST' });
  }

  dispatchWorkflow(repoRef: string, workflow: string, ref: string, inputs: Record<string, string>): Promise<WorkflowRun> {
    return this.request(`/repos/${repoRef}/+/actions/dispatch`, {
      method: 'POST',
      body: JSON.stringify({ workflow, ref, inputs }),
    });
  }

  listRepoSecrets(repoRef: string): Promise<{ key: string; updated: number }[]> {
    return this.request(`/repos/${repoRef}/+/actions/secrets`);
  }

  setRepoSecret(repoRef: string, key: string, value: string): Promise<{ key: string }> {
    return this.request(`/repos/${repoRef}/+/actions/secrets/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    });
  }

  deleteRepoSecret(repoRef: string, key: string): Promise<{ ok: boolean }> {
    return this.request(`/repos/${repoRef}/+/actions/secrets/${encodeURIComponent(key)}`, { method: 'DELETE' });
  }

  getPullRequestChecks(repoRef: string, prNumber: number): Promise<PullRequestChecks> {
    return this.request(`/repos/${repoRef}/+/pullreq/${prNumber}/checks`);
  }

  // --- stars, archives, file list ------------------------------------------------
  starRepo(repoRef: string, starred: boolean): Promise<{ starred: boolean; stars: number }> {
    return this.request(`/repos/${repoRef}/+/star`, { method: starred ? 'PUT' : 'DELETE' });
  }

  /** Download {ref}.zip|.tar.gz with the session token (works for private repos). */
  async downloadArchive(repoRef: string, ref: string, format: 'zip' | 'tar.gz'): Promise<void> {
    const res = await fetch(`/api/v1/repos/${repoRef}/+/archive/${ref.split('/').map(encodeURIComponent).join('/')}.${format}`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || `archive.${format}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  listFiles(repoRef: string, ref: string): Promise<{ ref: string; truncated: boolean; files: string[] }> {
    return this.request(`/repos/${repoRef}/+/files?git_ref=${encodeURIComponent(ref)}`);
  }

  search(
    q: string,
    opts: { repo?: string; limit?: number; signal?: AbortSignal } = {},
  ): Promise<GlobalSearchResponse> {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (opts.repo) params.set('repo', opts.repo);
    if (opts.limit != null) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return this.request<GlobalSearchResponse>(`/search${qs ? `?${qs}` : ''}`, {
      signal: opts.signal,
    });
  }
}

export interface SearchRepoHit {
  id: number;
  space_uid: string;
  uid: string;
  path: string;
  description: string;
  is_public: boolean;
  default_branch: string;
  stars: number;
  num_open_pulls: number;
  updated: number;
}

export interface SearchSpaceHit {
  uid: string;
  description: string;
  is_public: boolean;
  is_personal: boolean;
  avatar_url: string;
  updated: number;
}

export interface SearchIssueHit {
  number: number;
  repo_path: string;
  title: string;
  snippet: string;
  state: 'open' | 'closed';
  labels: string[];
  source: 'user' | 'security-scan' | 'agent';
  author_uid: string;
  updated: number;
}

export interface SearchPullHit {
  number: number;
  repo_path: string;
  title: string;
  snippet: string;
  state: 'open' | 'merged' | 'closed';
  is_draft: boolean;
  source_branch: string;
  target_branch: string;
  author_uid: string;
  updated: number;
}

export interface SearchDeploymentHit {
  id: number;
  name: string;
  repo_path: string;
  branch: string;
  status: 'idle' | 'deploying' | 'running' | 'stopped' | 'failed';
  desired_state: 'running' | 'stopped';
  container_port: number;
  domains: string[];
  updated: number;
}

export interface SearchUserHit {
  uid: string;
  display_name: string;
  avatar_url: string;
}

export interface GlobalSearchResponse {
  query: string;
  repos: SearchRepoHit[];
  spaces: SearchSpaceHit[];
  issues: SearchIssueHit[];
  pulls: SearchPullHit[];
  deployments: SearchDeploymentHit[];
  users: SearchUserHit[];
}

export interface WorkflowInput {
  description: string;
  required: boolean;
  default: string;
  type: 'string' | 'boolean' | 'choice' | 'number' | 'environment';
  options: string[];
}

export interface WorkflowInfo {
  path: string;
  name: string;
  error: string | null;
  events: string[];
  schedule: string[];
  inputs: Record<string, WorkflowInput> | null;
  jobs: { id: string; name: string }[];
}

export type RunConclusion = 'success' | 'failure' | 'cancelled' | 'skipped' | null;

export interface WorkflowRun {
  id: number;
  number: number;
  workflow_path: string;
  workflow_name: string;
  event: 'push' | 'pull_request' | 'schedule' | 'workflow_dispatch';
  ref: string;
  branch: string | null;
  tag: string | null;
  sha: string;
  pr_number: number | null;
  actor: string;
  inputs: Record<string, string>;
  status: 'queued' | 'running' | 'completed';
  conclusion: RunConclusion;
  error: string | null;
  created: number;
  started: number | null;
  finished: number | null;
}

export interface WorkflowStep {
  name: string;
  status: 'queued' | 'running' | 'completed';
  conclusion: RunConclusion;
  started?: number | null;
  finished?: number | null;
}

export interface WorkflowJob {
  id: number;
  key: string;
  name: string;
  matrix: Record<string, unknown>;
  needs: string[];
  image: string;
  status: 'queued' | 'running' | 'completed';
  conclusion: RunConclusion;
  steps: WorkflowStep[];
  started: number | null;
  finished: number | null;
}

export interface CommitStatus {
  context: string;
  state: 'pending' | 'success' | 'failure' | 'error';
  description: string;
  target_url: string;
  created: number;
  updated: number;
}

export interface PullRequestChecks {
  sha: string | null;
  state: 'none' | 'pending' | 'success' | 'failure';
  required: boolean;
  statuses: CommitStatus[];
}

export const api = new ApiClient();

// ---------------------------------------------------------------------------
// Deployments — Docker app services attached to repos.
// ---------------------------------------------------------------------------

export interface DeploymentSummary {
  id: number;
  ref: string;
  sha: string;
  short_sha: string;
  message: string;
  status: string;
  trigger: string;
  started: number;
  finished: number | null;
}

export interface DeployActivityEntry {
  id: number;
  service_id: number;
  service_name: string;
  ref: string;
  short_sha: string;
  status: string;
  trigger: string;
  started: number;
  finished: number | null;
}

export interface SpaceDeploymentsBoard {
  services: DeployService[];
  activity: DeployActivityEntry[];
}

export interface RuntimeOptions {
  version: number;
  health_path: string;
  health_timeout_ms: number | null;
  command: string[] | null;
  entrypoint: string[] | null;
  host_config: {
    binds: string[];
    privileged: boolean;
    cap_add: string[];
    cap_drop: string[];
    devices: string[];
    group_add: Array<number | string>;
    extra_hosts: string[];
    shm_size: number | null;
    tmpfs: Record<string, string>;
    network_mode: string | null;
  };
}

export interface DeployService {
  id: number;
  name: string;
  /** Stable hostnames other containers on the deploy network resolve this service by. */
  internal_hosts?: string[];
  root_dir: string;
  dockerfile_path: string;
  branch: string;
  auto_deploy: boolean;
  container_port: number;
  cpu_nano_cpus: number;
  memory_bytes: number;
  desired_state: 'running' | 'stopped';
  status: 'idle' | 'deploying' | 'running' | 'stopped' | 'failed';
  current_deployment_id: number | null;
  last_failed_deployment_id: number | null;
  preserve_status_min: number;
  success_retention_hours: number;
  failure_retention_hours: number;
  runtime_options?: RuntimeOptions | null;
  created: number;
  updated: number;
  current?: DeploymentSummary | null;
  // Overview-only fields (dashboard):
  requests_24h?: number;
  alert?: boolean;
  live?: boolean;
  space?: string;
  repo_uid?: string;
  // Space-board-only fields:
  domains?: string[];
  tls_risk_domains?: string[];
  /** Attached but not yet proven — these are NOT routed by the proxy. */
  unverified_domains?: string[];
}

export interface DockerfileCandidate {
  path: string; // repo-relative
  file: string; // relative to the chosen root dir
}

export interface DeploymentRecord {
  id: number;
  ref: string;
  sha: string;
  short_sha: string;
  message: string;
  trigger: string;
  status: 'queued' | 'building' | 'releasing' | 'live' | 'superseded' | 'failed' | 'cancelled';
  error: string | null;
  started: number;
  finished: number | null;
  duration_ms: number | null;
  serving: boolean;
}

export interface DeploymentDetail extends DeploymentRecord {
  image_tag: string | null;
  build_log: string;
  // Container stdout/stderr captured when a release failed its health probe —
  // empty for a build failure (the reason is in build_log) and for viewers
  // without write access (logs can echo secrets).
  runtime_log?: string;
  logs_readable?: boolean;
}

export interface HttpLogRow {
  id: number;
  method: string;
  path: string;
  status_code: number | null;
  duration_ms: number | null;
  ts: number;
}

export interface HttpLogsResponse {
  logs: HttpLogRow[];
  counts_24h: Record<string, number>;
  preserve: {
    preserve_status_min: number;
    success_retention_hours: number;
    failure_retention_hours: number;
  };
}

export interface UptimeBucket {
  start: number;
  state: 'up' | 'down' | 'empty';
  latency_ms: number | null;
}

export interface UptimeResponse {
  range: string;
  bucket_ms: number;
  buckets: UptimeBucket[];
  uptime_pct: number | null;
  checks_total: number;
}

export interface MetricSample {
  ts: number;
  cpuPctOfLimit: number;
  memUsedBytes: number;
  memPctOfLimit: number;
}

export interface StatsSnapshot {
  limits: { cpu_nano_cpus: number; memory_bytes: number };
  latest: MetricSample | null;
  series: MetricSample[];
}

export interface DomainGuidanceDns {
  type: string;
  name: string;
  target: string;
  proxied?: boolean;
  note?: string;
}

export interface DomainDnsStatus {
  auto: boolean;
  status: 'created' | 'failed' | 'pending' | 'manual';
  target?: string;
  zone?: string;
  existed?: boolean;
  error?: string;
}

export interface DomainEntry {
  id: number;
  kind: 'caddy' | 'tunnel';
  domain: string;
  created: number;
  tls_risk?: boolean;
  dns?: DomainDnsStatus;
  // Ownership gate: an unverified domain is attached but NOT routed. The
  // proxy skips it entirely, so the UI must be explicit that attaching a
  // hostname does not make it live.
  verified?: boolean;
  verification?: {
    verified: boolean;
    method?: 'txt' | 'admin';
    note?: string;
    record?: { type: 'TXT'; name: string; value: string };
  };
  guidance: {
    dns: DomainGuidanceDns[];
    notes: string[];
    caddy_snippet?: string;
    nginx_snippet?: string;
    cloudflared_ingress?: { hostname: string; service: string }[];
  };
}

export interface EnvVarInfo {
  key: string;
  updated: number;
}
