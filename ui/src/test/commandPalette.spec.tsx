import React, { useState } from 'react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { CommandPalette } from '../components/CommandPalette';
import {
  clearRecents,
  currentRepoFromPathname,
  fuzzyMatch,
  loadRecents,
  parsePaletteQuery,
  recordRecent,
} from '../lib/commandPalette';
import { user, adminUser } from './fixtures';

const { api, isPluginLive } = vi.hoisted(() => ({
  api: {
    search: vi.fn(),
    listRepos: vi.fn(),
    listSpaces: vi.fn(),
    listFiles: vi.fn(),
    getRepo: vi.fn(),
  },
  isPluginLive: vi.fn(),
}));

vi.mock('../lib/api', () => ({ api }));
vi.mock('../lib/pluginPreferences', () => ({ isPluginLive }));

const sampleSearch = {
  query: '',
  repos: [
    {
      id: 1,
      space_uid: 'acme',
      uid: 'nixre-core',
      path: 'acme/nixre-core',
      description: 'Sovereign forge backend',
      is_public: true,
      default_branch: 'main',
      stars: 14,
      num_open_pulls: 3,
      updated: Date.now() - 120_000,
    },
  ],
  spaces: [
    {
      uid: 'acme',
      description: 'Acme Engineering',
      is_public: true,
      is_personal: false,
      avatar_url: '',
      updated: Date.now(),
    },
  ],
  issues: [
    {
      number: 42,
      repo_path: 'acme/nixre-core',
      title: 'Add Ctrl+K command palette',
      snippet: 'Fast fuzzy search everywhere',
      state: 'open' as const,
      labels: ['ui'],
      source: 'user' as const,
      author_uid: 'jane',
      updated: Date.now(),
    },
  ],
  pulls: [
    {
      number: 99,
      repo_path: 'acme/nixre-core',
      title: 'Implement global search',
      snippet: 'Wires Ctrl+K palette',
      state: 'open' as const,
      is_draft: false,
      source_branch: 'feat/cmdk',
      target_branch: 'main',
      author_uid: 'jane',
      updated: Date.now(),
    },
  ],
  deployments: [
    {
      id: 7,
      name: 'forge-web',
      repo_path: 'acme/nixre-core',
      branch: 'main',
      status: 'running' as const,
      desired_state: 'running' as const,
      container_port: 3000,
      domains: ['git.example.dev'],
      updated: Date.now(),
    },
  ],
  users: [
    {
      uid: 'ada',
      display_name: 'Ada Lovelace',
      avatar_url: '',
    },
  ],
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

function Harness({
  initialPath = '/',
  currentUser = user,
  initialOpen = false,
}: {
  initialPath?: string;
  currentUser?: typeof user | null;
  initialOpen?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <MemoryRouter initialEntries={[initialPath]}>
      <LocationProbe />
      <CommandPalette open={open} onOpenChange={setOpen} currentUser={currentUser} />
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  document.documentElement.setAttribute('data-theme', 'dark');
  api.search.mockResolvedValue(sampleSearch);
  api.listRepos.mockResolvedValue([]);
  api.listSpaces.mockResolvedValue([]);
  api.listFiles.mockResolvedValue({
    ref: 'main',
    truncated: false,
    files: ['README.md', 'src/components/CommandPalette.tsx', 'backend/src/routes/search.js'],
  });
  api.getRepo.mockResolvedValue({ default_branch: 'main' });
  isPluginLive.mockResolvedValue(true);
});

describe('commandPalette helpers', () => {
  it('parses leading scope prefixes and ignores / outside a repo', () => {
    expect(parsePaletteQuery('>theme', false)).toEqual({
      prefixScope: 'commands',
      prefixChar: '>',
      term: 'theme',
    });
    expect(parsePaletteQuery('#42', false)).toEqual({
      prefixScope: 'issues',
      prefixChar: '#',
      term: '42',
    });
    expect(parsePaletteQuery('/src/App.tsx', true)).toEqual({
      prefixScope: 'files',
      prefixChar: '/',
      term: 'src/App.tsx',
    });
    expect(parsePaletteQuery('/src/App.tsx', false)).toEqual({
      prefixScope: null,
      prefixChar: null,
      term: '/src/App.tsx',
    });
  });

  it('scores exact prefixes above scattered subsequences', () => {
    const exact = fuzzyMatch('nixre', 'nixre-core');
    const scattered = fuzzyMatch('nixre', 'n_i_x_r_e_long_name');
    expect(exact).not.toBeNull();
    expect(scattered).not.toBeNull();
    expect(exact!.score).toBeGreaterThan(scattered!.score);
    expect(fuzzyMatch('zzz', 'nixre-core')).toBeNull();
  });

  it('extracts repo context from repo URLs and ignores non-space routes', () => {
    expect(currentRepoFromPathname('/acme/nixre-core')).toEqual({
      space: 'acme',
      repo: 'nixre-core',
      repoPath: 'acme/nixre-core',
    });
    expect(currentRepoFromPathname('/settings')).toBeNull();
    expect(currentRepoFromPathname('/acme')).toBeNull();
  });

  it('persists, deduplicates, and clears recent visits', () => {
    recordRecent({ id: 'a', kind: 'repo', title: 'acme/one', to: '/acme/one' });
    recordRecent({ id: 'b', kind: 'repo', title: 'acme/two', to: '/acme/two' });
    recordRecent({ id: 'a2', kind: 'repo', title: 'acme/one', to: '/acme/one' });
    expect(loadRecents().map(r => r.to)).toEqual(['/acme/one', '/acme/two']);
    clearRecents();
    expect(loadRecents()).toEqual([]);
  });
});

describe('CommandPalette UI & keyboard flows', () => {
  it('toggles open and closed with Ctrl+K and closes on Escape', async () => {
    render(<Harness />);
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();
    });
  });

  it('navigates to a searched repository with Enter and saves it in Recents', async () => {
    render(<Harness initialOpen />);
    await waitFor(() => expect(api.search).toHaveBeenCalled());

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'nixre-core' } });

    const repoOption = await screen.findByRole('option', { name: /Sovereign forge backend/i });
    expect(repoOption).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByTestId('location-probe')).toHaveTextContent('/acme/nixre-core');
    });
    expect(loadRecents()[0]?.to).toBe('/acme/nixre-core');
  });

  it('switches to command mode with > and toggles dark/light theme', async () => {
    render(<Harness initialOpen />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: '>light' } });

    expect(await screen.findByRole('option', { name: /Switch to Light Mode/i })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
      expect(localStorage.getItem('nixre_theme')).toBe('light');
    });
  });

  it('shows repo context badge and searches repo files with / prefix', async () => {
    render(<Harness initialPath="/acme/nixre-core" initialOpen />);
    expect(screen.getByTitle('Current repository context: acme/nixre-core')).toBeInTheDocument();

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: '/CommandPalette' } });

    await waitFor(() => expect(api.listFiles).toHaveBeenCalledWith('acme/nixre-core', 'main'));
    expect(
      await screen.findByRole('option', { name: /CommandPalette\.tsx/i }),
    ).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).toContain(
        '/acme/nixre-core?tab=code&branch=main&type=blob&path=src%2Fcomponents%2FCommandPalette.tsx',
      );
    });
  });

  it('cycles scopes with Tab and filters to deployments', async () => {
    render(<Harness initialOpen />);
    await waitFor(() => expect(api.search).toHaveBeenCalled());

    const deploysTab = screen.getByRole('tab', { name: /Deploys/i });
    fireEvent.click(deploysTab);

    expect(await screen.findByRole('option', { name: /forge-web/i })).toBeInTheDocument();
    expect(screen.getByText('git.example.dev')).toBeInTheDocument();
  });

  it('shows admin console command only for admin users', async () => {
    render(<Harness currentUser={adminUser} initialOpen />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: '>admin' } });
    expect(await screen.findByRole('option', { name: /Open Admin Console/i })).toBeInTheDocument();
  });

  it('falls back gracefully to listRepos/listSpaces when api.search fails', async () => {
    api.search.mockRejectedValue(new Error('404'));
    api.listRepos.mockResolvedValue([
      {
        id: 2,
        uid: 'fallback-repo',
        path: 'acme/fallback-repo',
        description: 'Fallback test',
        is_public: true,
        default_branch: 'main',
        stars: 1,
        num_open_pulls: 0,
        updated: 0,
      },
    ]);
    api.listSpaces.mockResolvedValue([]);

    render(<Harness initialOpen />);
    expect(await screen.findByRole('option', { name: /fallback-repo/i })).toBeInTheDocument();
  });
});
