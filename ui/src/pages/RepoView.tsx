import { SourceCode } from '../components/SourceCode';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import {
  GitBranch,
  GitCommit,
  GitPullRequest,
  File,
  History,
  Copy,
  Check,
  ChevronDown,
  Plus,
  Pencil,
  ArrowLeft,
  FileCode,
  LayoutGrid,
  Settings,
  PlayCircle,
  CircleDot,
  Search
} from 'lucide-react';
import { api, Repository, Commit, Branch, PullRequest, CommitDetail, User } from '../lib/api';
import { resolveNodeType } from '../lib/repoPath';
import { useOutsideClick } from '../lib/useOutsideClick';
import { PullRequestForm } from '../components/PullRequestForm';
import { PullRequestDetail } from '../components/PullRequestDetail';
import { RepoSettingsPanel } from '../components/RepoSettingsPanel';
import { FileEditor } from '../components/FileEditor';
import { Markdown, isMarkdownFile } from '../components/Markdown';
import { Avatar } from '../components/Avatar';
import { Divergence } from '../components/Divergence';
import { decodeBase64Patch, parsePatchLines } from '../lib/diff';
import { DeploymentsSection } from '../pages/DeploymentsPage';
import { RepositoryHeader } from '../components/RepositoryHeader';
import { ActionsPanel } from '../components/ActionsPanel';
import { IssuesPanel } from '../components/IssuesPanel';
import { FileFinder, isTypingTarget } from '../components/FileFinder';
import { RepositoryFileTree } from '../components/RepositoryFileTree';
import { createRepositoryTreeLoader } from '../lib/repositoryTree';
import { REPOSITORY_LAYOUTS, parseRepositoryLayout, useRepositoryLayout } from '../lib/repositoryLayout';
export const RepoView: React.FC<{ user?: User | null }> = ({ user = null }) => {
  // useParams values are `string | undefined`; the route only renders with
  // both segments present, so default them rather than casting away the type.
  const params = useParams();
  const space = params.space ?? '';
  const repoUid = params.repo ?? '';
  const [searchParams, setSearchParams] = useSearchParams();
  const repoPath = `${space}/${repoUid}`;

  // Legacy deployment links land in the same always-visible Code workspace.
  const tabParam = searchParams.get('tab') || 'code';
  const activeTab = tabParam === 'deployments' ? 'code' : tabParam;
  const currentPath = searchParams.get('path') || '';
  const currentNodeType = resolveNodeType(searchParams.get('type'));
  const prParam = searchParams.get('pr');
  const commitParam = searchParams.get('commit');
  const prNum = Number(prParam);
  const selectedPrNumber: number | 'new' | null =
    prParam === 'new' ? 'new' : Number.isInteger(prNum) && prNum > 0 ? prNum : null;
  const issueParam = searchParams.get('issue');
  const selectedIssue: number | 'new' | null = issueParam === 'new' ? 'new' : Number(issueParam) || null;
  const runParam = Number(searchParams.get('run')) || null;
  const [finderOpen, setFinderOpen] = useState(false);

  const [repo, setRepo] = useState<Repository | null>(null);
  const currentBranch = searchParams.get('branch') || repo?.default_branch || 'main';
  const [branches, setBranches] = useState<Branch[]>([]);
  const [fileBlob, setFileBlob] = useState<{ content: string; name: string; size: number } | null>(null);
  const [readmeContent, setReadmeContent] = useState<string | null>(null);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [commitDetail, setCommitDetail] = useState<CommitDetail | null>(null);
  const [latestCommit, setLatestCommit] = useState<Commit | null>(null);
  // Branch HEAD (not path-scoped): the editor's optimistic-concurrency base.
  const [branchHeadSha, setBranchHeadSha] = useState<string | undefined>(undefined);
  const [pullRequests, setPullRequests] = useState<PullRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [editor, setEditor] = useState<{ mode: 'edit' | 'create'; path: string; content: string } | null>(null);
  const branchMenuRef = useRef<HTMLDivElement>(null);
  const { layout, chooseLayout, error: layoutError, saving: layoutSaving } = useRepositoryLayout(user?.uid);
  const [deploymentsExpanded, setDeploymentsExpanded] = useState(false);
  const [treeVersion, setTreeVersion] = useState(0);
  const [codeLoading, setCodeLoading] = useState(false);
  const [codeError, setCodeError] = useState('');
  const loadTree = useMemo(() => createRepositoryTreeLoader(repoPath, currentBranch), [repoPath, currentBranch, treeVersion]);
  const goToNode = (path: string, type: 'tree' | 'blob', branch = currentBranch) => {
    setEditor(null);
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      next.set('tab', 'code'); next.set('branch', branch); next.set('type', type);
      if (path) next.set('path', path); else next.delete('path');
      next.delete('commit'); next.delete('pr');
      return next;
    });
  };

  useOutsideClick(branchMenuRef, () => setBranchDropdownOpen(false), branchDropdownOpen);

  // Load Repo Base Data
  useEffect(() => {
    if (!space || !repoUid) return;
    let alive = true;
    setError(''); setRepo(null); setEditor(null); setDeploymentsExpanded(false);
    setLoading(true);
    api.getRepo(repoPath)
      .then(r => {
        if (!alive) return [];
        setRepo(r);
        return api.getBranches(repoPath);
      })
      .then(b => {
        if (!alive) return;
        setBranches(b);
        setLoading(false);
      })
      .catch(err => {
        if (!alive) return;
        setError(err.message || 'Failed to load repository');
        setLoading(false);
      });
    return () => { alive = false; };
  }, [repoPath]);

  // Load Code / Tree / Blob
  useEffect(() => {
    if (!repo) return;
    let alive = true;

    if (activeTab === 'code') {
      setFileBlob(null); setReadmeContent(null); setCodeError(''); setCodeLoading(true);
      // Latest commit for the current path (repo/folder/file) — the
      // "who made this" line GitHub shows under the file list.
      api.getCommits(repoPath, currentBranch, 1, 1, currentPath || undefined)
        .then(res => { if (alive) setLatestCommit(res.commits[0] || null); })
        .catch(() => { if (alive) setLatestCommit(null); });
      api.getCommits(repoPath, currentBranch, 1, 1)
        .then(res => { if (alive) setBranchHeadSha(res.commits[0]?.sha); })
        .catch(() => { if (alive) setBranchHeadSha(undefined); });

      if (currentNodeType === 'blob') {
        // Fetch Blob
        api.getRawBlob(repoPath, currentBranch, currentPath)
          .then(blob => {
            if (alive) setFileBlob(blob);
          })
          .catch(err => { if (alive) setCodeError(err.message || 'Could not load this file.'); })
          .finally(() => { if (alive) setCodeLoading(false); });
      } else {
        // Fetch Tree
        setFileBlob(null);
        loadTree(currentPath)
          .then(async entries => {
            // Check for README
            const readmeEntry = entries.find(e => e.name.toLowerCase() === 'readme.md');
            if (readmeEntry) {
              const rPath = currentPath ? `${currentPath}/${readmeEntry.name}` : readmeEntry.name;
              const blob = await api.getRawBlob(repoPath, currentBranch, rPath);
              if (alive) setReadmeContent(blob.content);
            }
          })
          .catch(err => { if (alive) setCodeError(err.message || 'Could not load the README.'); })
          .finally(() => { if (alive) setCodeLoading(false); });
      }
    } else if (activeTab === 'commits') {
      if (commitParam) {
        // Commit detail view
        setCommitDetail(null);
        api.getCommit(repoPath, commitParam)
          .then(d => setCommitDetail(d))
          .catch(() => setCommitDetail(null));
      } else {
        // Commit list, optionally filtered to a file/folder (History).
        setCommitDetail(null);
        api.getCommits(repoPath, currentBranch, 1, 50, currentPath || undefined)
          .then(res => setCommits(res.commits))
          .catch(() => setCommits([]));
      }
    } else if (activeTab === 'pulls') {
      api.listPullRequests(repoPath)
        .then(prs => setPullRequests(prs))
        .catch(() => setPullRequests([]));
    }
    return () => { alive = false; };
  }, [repo, activeTab, currentBranch, currentPath, currentNodeType, commitParam, loadTree]);

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const goToCommit = (sha: string) => setSearchParams({ tab: 'commits', branch: currentBranch, commit: sha });
  const goToPathHistory = (path: string) => setSearchParams({ tab: 'commits', branch: currentBranch, path });

  const authorLink = (c: Commit) => {
    const actor = c.author;
    const name = actor.display_name || actor.identity.name;
    if (actor.linked && actor.uid) {
      return <Link to={`/${actor.uid}`} className="text-txt-brand hover:underline">{name}</Link>;
    }
    return <span>{name}</span>;
  };

  // "t" opens the file finder anywhere in the repo, like on GitHub.
  useEffect(() => {
    if (!repo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 't' || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
      e.preventDefault();
      setFinderOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [repo]);

  if (loading && !repo) {
    return <div className="max-w-7xl mx-auto px-4 py-16 text-center text-sm text-txt-tertiary">Loading repository...</div>;
  }

  if (error || !repo) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <h2 className="text-lg font-bold text-txt-primary">Repository not found</h2>
        <p className="text-sm text-txt-secondary">{error || 'Could not find repository.'}</p>
        {user ? (
          <Link to="/" className="inline-flex items-center gap-1.5 text-xs text-txt-brand hover:underline">
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Dashboard</span>
          </Link>
        ) : (
          <Link to="/login" className="inline-flex items-center gap-1.5 text-xs text-txt-brand hover:underline">
            <span>Sign in to see private content</span>
          </Link>
        )}
      </div>
    );
  }

  const pathParts = currentPath ? currentPath.split('/').filter(Boolean) : [];

  return (
    <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 w-full min-w-0">
      <RepositoryHeader repo={repo} space={space} branchCount={branches.length} signedIn={!!user} gitRef={currentBranch} />
      {finderOpen && (
        <FileFinder
          repoPath={repoPath}
          gitRef={currentBranch}
          onClose={() => setFinderOpen(false)}
          onPick={path => {
            setFinderOpen(false);
            goToNode(path, 'blob');
          }}
        />
      )}
      {/* Tabs — same pattern as user/org profile views */}
      <nav className="border-b border-border-subtle flex items-end gap-1 -mb-px overflow-x-auto">
        <button
          onClick={() => goToNode('', 'tree')}
          className={`px-4 py-3 text-sm font-medium border-b-2 transition shrink-0 inline-flex items-center gap-2 ${
            activeTab === 'code' ? 'border-brand text-txt-primary' : 'border-transparent text-txt-secondary hover:text-txt-primary'
          }`}
        >
          <FileCode className="w-4 h-4" />
          <span>Code</span>
        </button>

        <button
          onClick={() => { setSearchParams({ tab: 'commits', branch: currentBranch }); }}
          className={`px-4 py-3 text-sm font-medium border-b-2 transition shrink-0 inline-flex items-center gap-2 ${
            activeTab === 'commits' ? 'border-brand text-txt-primary' : 'border-transparent text-txt-secondary hover:text-txt-primary'
          }`}
        >
          <GitCommit className="w-4 h-4" />
          <span>Commits</span>
        </button>

        <button
          onClick={() => { setSearchParams({ tab: 'pulls' }); }}
          className={`px-4 py-3 text-sm font-medium border-b-2 transition shrink-0 inline-flex items-center gap-2 ${
            activeTab === 'pulls' ? 'border-brand text-txt-primary' : 'border-transparent text-txt-secondary hover:text-txt-primary'
          }`}
        >
          <GitPullRequest className="w-4 h-4" />
          <span>Pull Requests</span>
          {repo.num_open_pulls > 0 && (
            <span className="text-[11px] font-mono px-1.5 py-0.5 rounded-full bg-surface-open text-txt-open">
              {repo.num_open_pulls}
            </span>
          )}
        </button>

        <button
          onClick={() => { setSearchParams({ tab: 'issues' }); }}
          className={`px-4 py-3 text-sm font-medium border-b-2 transition shrink-0 inline-flex items-center gap-2 ${
            activeTab === 'issues' ? 'border-brand text-txt-primary' : 'border-transparent text-txt-secondary hover:text-txt-primary'
          }`}
        >
          <CircleDot className="w-4 h-4" />
          <span>Issues</span>
        </button>

        <button
          onClick={() => { setSearchParams({ tab: 'actions' }); }}
          className={`px-4 py-3 text-sm font-medium border-b-2 transition shrink-0 inline-flex items-center gap-2 ${
            activeTab === 'actions' ? 'border-brand text-txt-primary' : 'border-transparent text-txt-secondary hover:text-txt-primary'
          }`}
        >
          <PlayCircle className="w-4 h-4" />
          <span>Actions</span>
        </button>

        <button
          onClick={() => { setSearchParams({ tab: 'branches' }); }}
          className={`px-4 py-3 text-sm font-medium border-b-2 transition shrink-0 inline-flex items-center gap-2 ${
            activeTab === 'branches' ? 'border-brand text-txt-primary' : 'border-transparent text-txt-secondary hover:text-txt-primary'
          }`}
        >
          <GitBranch className="w-4 h-4" />
          <span>Branches</span>
          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded-full bg-surface-subtle text-txt-tertiary">
            {branches.length}
          </span>
        </button>

        {repo.can_write && (
        <button
          onClick={() => { setSearchParams({ tab: 'settings' }); }}
          className={`px-4 py-3 text-sm font-medium border-b-2 transition shrink-0 inline-flex items-center gap-2 ${
            activeTab === 'settings' ? 'border-brand text-txt-primary' : 'border-transparent text-txt-secondary hover:text-txt-primary'
          }`}
        >
          <Settings className="w-4 h-4" />
          <span>Settings</span>
        </button>
        )}
      </nav>

      <div className="py-6 min-w-0 space-y-6">

      {/* TAB CONTENT: CODE */}
      {activeTab === 'code' && (
        <div className="space-y-6 min-w-0">
          {/* Branch & Path Bar */}
          <div className="flex flex-wrap items-center justify-between gap-4 min-w-0">
            <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
              {/* Branch Picker */}
              <div className="relative" ref={branchMenuRef}>
                <button
                  onClick={() => setBranchDropdownOpen(!branchDropdownOpen)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-canvas border border-border-subtle text-xs font-mono font-medium text-txt-primary hover:bg-surface-subtle transition"
                >
                  <GitBranch className="w-3.5 h-3.5 text-txt-tertiary" />
                  <span>{currentBranch}</span>
                  <ChevronDown className="w-3 h-3 opacity-60 ml-1" />
                </button>

                {branchDropdownOpen && (
                  <div className="absolute left-0 mt-1.5 w-48 rounded-md bg-surface-canvas border border-border-mid shadow-lg py-1 z-50">
                    <div className="px-3 py-1 text-[10px] font-semibold text-txt-tertiary uppercase tracking-wider">
                      Branches
                    </div>
                    {branches.map(b => (
                      <button
                        key={b.name}
                        onClick={() => {
                          goToNode('', 'tree', b.name);
                          setBranchDropdownOpen(false);
                        }}
                        className="w-full text-left px-3 py-1.5 text-xs font-mono text-txt-primary hover:bg-surface-subtle transition flex items-center justify-between"
                      >
                        <span className="truncate">{b.name}</span>
                        {b.name === currentBranch && <Check className="w-3.5 h-3.5 text-brand" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Breadcrumb Path */}
              <div className="flex items-center gap-1.5 text-xs font-mono text-txt-secondary min-w-0 overflow-x-auto flex-nowrap scrollbar-thin max-w-full">
                <button
                  onClick={() => goToNode('', 'tree')}
                  className="hover:text-txt-brand transition"
                >
                  {repo.uid}
                </button>
                {pathParts.map((part, index) => {
                  const partPath = pathParts.slice(0, index + 1).join('/');
                  return (
                    <React.Fragment key={partPath}>
                      <span className="text-txt-tertiary">/</span>
                      <button
                        onClick={() => goToNode(partPath, index === pathParts.length - 1 ? currentNodeType : 'tree')}
                        className={`hover:text-txt-brand transition ${index === pathParts.length - 1 ? 'font-semibold text-txt-primary' : ''}`}
                      >
                        {part}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setFinderOpen(true)}
                title="Go to file (t)"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-canvas border border-border-subtle text-xs font-medium text-txt-primary hover:bg-surface-subtle transition shrink-0"
              >
                <Search className="w-3.5 h-3.5" />
                Go to file
                <kbd className="ml-1 text-[10px] font-mono text-txt-tertiary border border-border-subtle rounded px-1">t</kbd>
              </button>
              <label className="inline-flex items-center gap-2 text-xs text-txt-secondary">
                <LayoutGrid className="w-3.5 h-3.5" /><span>Layout</span>
                <select aria-label="Repository layout" aria-describedby="repository-layout-description" value={layout} onChange={e => { chooseLayout(parseRepositoryLayout(e.target.value)); setDeploymentsExpanded(false); }} className="rounded-md border border-border-subtle bg-surface-canvas px-2 py-1.5 text-txt-primary">
                  {REPOSITORY_LAYOUTS.map(option => <option key={option.id} value={option.id}>{option.label}{option.id === 'split' ? ' (default)' : ''}</option>)}
                </select>
              </label>
            {repo.can_write && currentNodeType !== 'blob' && (
              <button
                type="button"
                onClick={() => setEditor({
                  mode: 'create',
                  path: currentPath ? `${currentPath}/` : '',
                  content: '',
                })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-canvas border border-border-subtle text-xs font-medium text-txt-primary hover:bg-surface-subtle transition shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add file
              </button>
            )}
            </div>
          </div>

          <p id="repository-layout-description" className="text-xs text-txt-tertiary">{REPOSITORY_LAYOUTS.find(option => option.id === layout)?.description}</p>
          {layoutError && <p role="alert" className="text-xs text-feedback-error-text">{layoutError}</p>}
          {layoutSaving && <p role="status" className="text-xs text-txt-tertiary">Saving layout…</p>}
          <div className="repo-workspace-viewport" role="region" aria-label="Repository workspace" tabIndex={layout === 'columns' ? 0 : undefined}>
          <div className="repo-workspace" data-testid="repository-workspace" data-layout={layout} data-deployments-expanded={deploymentsExpanded}>
            <section className="repo-workspace-tree" aria-label="Repository structure">
              <div className="flex items-center justify-between border-b border-border-subtle pb-3 mb-2">
                <h2 className="text-sm font-semibold text-txt-primary">Files</h2>
                <button type="button" onClick={() => setTreeVersion(n => n + 1)} className="text-xs text-txt-secondary hover:text-brand">Refresh files</button>
              </div>
              <RepositoryFileTree key={`${repoPath}:${currentBranch}:${treeVersion}`} loadEntries={loadTree} selectedPath={currentPath} selectedType={currentNodeType} onSelect={goToNode} onHistory={goToPathHistory} />
            </section>
            <section className="repo-workspace-deployments" aria-label="Repository deployments">
              <DeploymentsSection key={repoPath} authenticated={!!user} canWrite={repo.can_write === true} compact expanded={deploymentsExpanded} onExpandedChange={layout === 'stacked' ? undefined : setDeploymentsExpanded} defaultBranchName={repo.default_branch} />
            </section>
            <section className="repo-workspace-preview space-y-4" aria-label="File preview">

          {/* Latest commit line — who made the most recent change here */}
          {latestCommit && (
            <div className="flex items-center gap-2 text-xs text-txt-tertiary font-mono">
              <GitCommit className="w-3.5 h-3.5 text-brand shrink-0" />
              <button
                onClick={() => goToCommit(latestCommit.sha)}
                className="text-txt-brand hover:underline shrink-0"
              >
                {latestCommit.sha.slice(0, 7)}
              </button>
              <span className="truncate min-w-0">{latestCommit.title}</span>
              <span className="shrink-0">· {latestCommit.author.display_name || latestCommit.author.identity.name}</span>
            </div>
          )}

          {/* If Single File Blob is active */}
          {editor ? (
            <FileEditor
              repoPath={repoPath}
              branch={currentBranch}
              path={editor.path}
              initialContent={editor.content}
              mode={editor.mode}
              baseSha={branchHeadSha}
              onCancel={() => setEditor(null)}
              onCommitted={({ branch, path }) => {
                setTreeVersion(n => n + 1);
                goToNode(path, 'blob', branch);
              }}
            />
          ) : codeLoading ? <p role="status" className="py-6 text-sm text-txt-tertiary">Loading preview…</p> : codeError ? <p role="alert" className="py-6 text-sm text-feedback-error-text">{codeError} <button type="button" onClick={() => setTreeVersion(n => n + 1)} className="underline">Retry preview</button></p> : fileBlob ? (
            <div className="border border-border-subtle rounded-lg bg-surface-canvas overflow-hidden">
              <div className="p-3 bg-surface-base border-b border-border-subtle flex items-center justify-between gap-2 text-xs font-mono min-w-0">
                <div className="flex items-center gap-2 text-txt-primary font-semibold min-w-0">
                  <File className="w-4 h-4 text-brand shrink-0" />
                  <span className="truncate">{fileBlob.name}</span>
                  <span className="text-txt-tertiary font-normal shrink-0">({fileBlob.size} bytes)</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => goToPathHistory(currentPath)}
                    className="p-1 rounded hover:bg-surface-subtle text-txt-secondary hover:text-txt-primary transition"
                    title="History of this file"
                  >
                    <History className="w-3.5 h-3.5" />
                  </button>
                    <button
                      onClick={() => copyToClipboard(fileBlob.content)}
                      className="p-1 rounded hover:bg-surface-subtle text-txt-secondary hover:text-txt-primary transition"
                      title="Copy raw file"
                    >
                      {copied ? <Check className="w-3.5 h-3.5 text-txt-open" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    {repo.can_write && (
                      <button
                        type="button"
                        onClick={() => setEditor({ mode: 'edit', path: currentPath, content: fileBlob.content })}
                        className="p-1 rounded hover:bg-surface-subtle text-txt-secondary hover:text-txt-primary transition"
                        title="Edit this file"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
              </div>
              {isMarkdownFile(fileBlob.name) ? (
                <div className="p-6">
                  <Markdown content={fileBlob.content} />
                </div>
              ) : (
                <div className="p-4 overflow-x-auto font-mono text-xs text-txt-primary leading-relaxed bg-surface-base/30">
                  <SourceCode content={fileBlob.content} filename={fileBlob.name} />
                </div>
              )}
            </div>
          ) : !readmeContent && <p className="py-6 text-sm text-txt-tertiary">Select a file from the tree to preview its contents.</p>}

          {/* README Rendered Box */}
          {readmeContent && !fileBlob && !editor && !codeLoading && (
            <div className="border border-border-subtle rounded-lg bg-surface-canvas overflow-hidden mt-6">
              <div className="p-3 bg-surface-base border-b border-border-subtle flex items-center gap-2 text-xs font-mono font-semibold text-txt-primary">
                <File className="w-4 h-4 text-brand" />
                <span>README.md</span>
              </div>
              <div className="p-6">
                <Markdown content={readmeContent} />
              </div>
            </div>
          )}
            </section>
          </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT: COMMITS */}
      {activeTab === 'commits' && (
        commitParam && commitDetail ? (
          <CommitDetailView
            detail={commitDetail}
            onBack={() => setSearchParams({ tab: 'commits', branch: currentBranch })}
            onSelectCommit={goToCommit}
          />
        ) : (
          <div className="space-y-4">
            {currentPath && (
              <div className="flex items-center justify-between gap-3 border border-border-subtle rounded-md bg-surface-base px-3 py-2 text-xs font-mono">
                <span className="flex items-center gap-2 text-txt-secondary min-w-0">
                  <History className="w-3.5 h-3.5 text-brand shrink-0" />
                  <span className="truncate">History for <span className="text-txt-primary font-semibold">{currentPath}</span></span>
                </span>
                <button
                  onClick={() => setSearchParams({ tab: 'commits', branch: currentBranch })}
                  className="text-txt-brand hover:underline shrink-0"
                >
                  Clear filter
                </button>
              </div>
            )}

            <div className="border border-border-subtle rounded-lg bg-surface-canvas divide-y divide-border-subtle overflow-hidden">
              {commits.length === 0 ? (
                <div className="p-8 text-center text-xs text-txt-tertiary font-mono">No commits found for this {currentPath ? 'path' : 'branch'}.</div>
              ) : (
                commits.map(c => (
                  <div key={c.sha} className="p-4 hover:bg-surface-subtle/50 transition flex items-center justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0">
                      <Avatar
                        name={c.author.display_name || c.author.identity.name}
                        url={c.author.avatar_url}
                        size={32}
                        className="border-border-subtle"
                      />
                      <div className="space-y-1 min-w-0">
                        <p className="text-sm font-semibold text-txt-primary">{c.title || c.message}</p>
                        <div className="flex items-center gap-3 text-xs text-txt-tertiary font-mono flex-wrap">
                          <span className="font-sans text-txt-secondary">{authorLink(c)}</span>
                          <span>{new Date(c.author.when).toLocaleDateString()}</span>
                          {c.committer.linked && c.committer.uid && c.author.uid !== c.committer.uid && (
                            <span className="font-sans">committed by&nbsp;
                              <Link to={`/${c.committer.uid}`} className="text-txt-brand hover:underline">{c.committer.display_name}</Link>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={() => goToCommit(c.sha)}
                      className="p-1.5 rounded bg-surface-base border border-border-subtle font-mono text-xs text-txt-brand hover:bg-surface-subtle transition shrink-0"
                    >
                      {c.sha.slice(0, 7)}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )
      )}

      {/* TAB CONTENT: PULL REQUESTS */}
      {activeTab === 'pulls' && (
        <>
          {selectedPrNumber === 'new' && repo.can_write ? (
            <PullRequestForm
              repoPath={repoPath}
              branches={branches}
              defaultBranch={repo.default_branch}
              onCreated={created => setSearchParams({ tab: 'pulls', pr: String(created.number) })}
              onCancel={() => setSearchParams({ tab: 'pulls' })}
            />
          ) : typeof selectedPrNumber === 'number' ? (
            <PullRequestDetail
              repoPath={repoPath}
              prNumber={selectedPrNumber}
              onBack={() => setSearchParams({ tab: 'pulls' })}
              canWrite={repo.can_write === true}
              signedIn={!!user}
            />
          ) : (
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <h3 className="text-xs font-semibold text-txt-tertiary uppercase tracking-wider">Pull Requests</h3>
                {repo.can_write && (
                <button
                  onClick={() => setSearchParams({ tab: 'pulls', pr: 'new' })}
                  className="px-3 py-1.5 rounded text-xs font-medium bg-brand text-white hover:bg-brand-hover transition shadow-sm flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Pull Request</span>
                </button>
                )}
              </div>
              <div className="border border-border-subtle rounded-lg bg-surface-canvas divide-y divide-border-subtle overflow-hidden">
                {pullRequests.length === 0 ? (
                  <div className="p-12 text-center text-xs text-txt-tertiary font-mono">
                    No pull requests found.
                  </div>
                ) : (
                  pullRequests.map(pr => (
                    <button
                      key={pr.number}
                      onClick={() => setSearchParams({ tab: 'pulls', pr: String(pr.number) })}
                      className="w-full p-4 hover:bg-surface-subtle/50 transition flex items-center justify-between gap-4 text-left"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <GitPullRequest className="w-4 h-4 text-txt-open" />
                          <span className="text-sm font-semibold text-txt-primary font-mono">#{pr.number}</span>
                          <span className="text-sm font-medium text-txt-primary">{pr.title}</span>
                        </div>
                        <div className="text-xs text-txt-tertiary font-mono">
                          <span>by {pr.author?.display_name || pr.author?.uid}</span>
                          <span className="mx-2">•</span>
                          <span>{pr.source_branch} → {pr.target_branch}</span>
                        </div>
                      </div>
                      <span className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded font-semibold ${
                        pr.state === 'open' ? 'bg-surface-open text-txt-open' : 'bg-surface-merged text-txt-merged'
                      }`}>
                        {pr.state}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* TAB CONTENT: BRANCHES */}
      {activeTab === 'branches' && (
        <div className="border border-border-subtle rounded-lg bg-surface-canvas divide-y divide-border-subtle overflow-hidden">
          {branches.map(b => (
            <div key={b.name} className="p-4 hover:bg-surface-subtle/50 transition flex items-center justify-between gap-4 font-mono text-xs">
              <div className="flex items-center gap-2 font-medium text-txt-primary">
                <GitBranch className="w-4 h-4 text-brand" />
                <span>{b.name}</span>
                {b.name === repo.default_branch && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-subtle text-txt-tertiary border border-border-subtle">
                    default
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <Divergence ahead={b.ahead} behind={b.behind} />
                <span className="text-txt-tertiary">{b.sha.slice(0, 7)}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB CONTENT: ISSUES */}
      {activeTab === 'issues' && (
        <IssuesPanel
          repoPath={repoPath}
          canWrite={repo.can_write === true}
          signedIn={!!user}
          selected={selectedIssue}
          onSelect={n => setSearchParams(n === null ? { tab: 'issues' } : { tab: 'issues', issue: String(n) })}
        />
      )}

      {/* TAB CONTENT: ACTIONS */}
      {activeTab === 'actions' && (
        <ActionsPanel
          repoPath={repoPath}
          defaultBranch={repo.default_branch}
          canWrite={repo.can_write === true}
          signedIn={!!user}
          selectedRun={runParam}
          onSelectRun={n => setSearchParams(n ? { tab: 'actions', run: String(n) } : { tab: 'actions' })}
        />
      )}

      {/* TAB CONTENT: SETTINGS */}
      {activeTab === 'settings' && space && repo.can_write && (
        <RepoSettingsPanel
          repo={repo}
          repoPath={repoPath}
          space={space}
          onUpdated={setRepo}
        />
      )}
      </div>
    </div>
  );
};

const diffLineClass: Record<string, string> = {
  hunk: 'bg-surface-subtle text-txt-brand',
  add: 'bg-feedback-success-bg text-feedback-success-text',
  del: 'bg-feedback-error-bg text-feedback-error-text',
  context: 'text-txt-secondary',
  meta: 'text-txt-tertiary',
};

// Single-commit detail view: message, author, date, parents, and the per-file
// diff of the commit (same base64 patch wire format as the PR diff).
const CommitDetailView: React.FC<{
  detail: CommitDetail;
  onBack: () => void;
  onSelectCommit?: (sha: string) => void;
}> = ({ detail, onBack, onSelectCommit }) => {
  const c = detail.commit;
  const body = c.message && c.message !== c.title ? c.message.slice(c.title.length).trim() : '';
  return (
    <div className="border border-border-subtle rounded-lg bg-surface-canvas overflow-hidden">
      <div className="p-4 border-b border-border-subtle space-y-3">
        <button onClick={onBack} className="inline-flex items-center gap-1 text-xs text-txt-secondary hover:text-txt-primary transition">
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>All commits</span>
        </button>
        <div className="flex items-start gap-3 min-w-0">
          <Avatar
            name={c.author.display_name || c.author.identity.name}
            url={c.author.avatar_url}
            size={36}
            className="border-border-subtle"
          />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-txt-primary">{c.title}</h3>
            <p className="text-[11px] font-mono text-txt-brand">{c.sha}</p>
            <p className="text-xs text-txt-tertiary font-mono">
              {c.author.display_name || c.author.identity.name} · {new Date(c.author.when).toLocaleString()}
            </p>
            {body && (
              <pre className="whitespace-pre-wrap text-xs font-mono text-txt-secondary pt-1">{body}</pre>
            )}
            {c.parents && c.parents.length > 0 && (
              <p className="text-[11px] font-mono text-txt-tertiary pt-1">
                <span>{c.parents.length > 1 ? 'parents' : 'parent'} </span>
                {c.parents.map((p, i) => (
                  <span key={p}>
                    {i > 0 && <span> · </span>}
                    <button
                      onClick={() => onSelectCommit?.(p)}
                      className="text-txt-brand hover:underline"
                    >
                      {p.slice(0, 7)}
                    </button>
                  </span>
                ))}
              </p>
            )}
          </div>
          <div className="ml-auto text-xs font-mono text-txt-secondary shrink-0">
            <span className="text-txt-open">+{detail.stats.additions}</span>
            <span className="mx-1 text-txt-tertiary">/</span>
            <span className="text-txt-merged">-{detail.stats.deletions}</span>
          </div>
        </div>
      </div>
      {detail.files.length === 0 ? (
        <div className="p-8 text-center text-xs text-txt-tertiary font-mono">No file changes in this commit.</div>
      ) : (
        <div className="divide-y divide-border-subtle">
          {detail.files.map(f => {
            const lines = parsePatchLines(decodeBase64Patch(f.patch));
            return (
              <div key={f.path}>
                <div className="flex items-center justify-between px-4 py-2 text-xs font-mono gap-3 bg-surface-base">
                  <span className="text-txt-primary truncate min-w-0">{f.path}</span>
                  <span className="text-txt-tertiary shrink-0">
                    <span className="text-txt-open">+{f.additions}</span>
                    <span className="mx-1">·</span>
                    <span className="text-txt-merged">-{f.deletions}</span>
                  </span>
                </div>
                {f.is_binary ? (
                  <div className="px-4 py-2 text-xs text-txt-tertiary font-mono">Binary file not shown.</div>
                ) : lines.length > 0 ? (
                  <pre className="overflow-x-auto text-[11px] font-mono leading-relaxed">
                    {lines.map((line, i) => (
                      <div key={i} className={`px-3 whitespace-pre ${diffLineClass[line.type]}`}>{line.content}</div>
                    ))}
                  </pre>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
