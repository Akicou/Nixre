import { describe, expect, it } from 'vitest';
import { classifyWorkspacePath, githubWorkspacePath, workspaceLabel } from './workspaces';

describe('workspace helpers', () => {
  it('builds the github/-prefixed repoPath from a full name', () => {
    expect(githubWorkspacePath('Akicou/Nixre')).toBe('github/Akicou/Nixre');
    expect(classifyWorkspacePath(githubWorkspacePath('Akicou/Nixre'))).toBe('github');
    // A bare owner/repo is a hosted repo: it must never come out of the picker.
    expect(classifyWorkspacePath('Akicou/Nixre')).toBe('nixre');
  });

  it('labels targets by their compact name', () => {
    expect(workspaceLabel('github/Akicou/Nixre')).toBe('Akicou/Nixre');
    expect(workspaceLabel('acme/website')).toBe('acme/website');
    expect(workspaceLabel('unrestricted')).toBe('Unrestricted');
    expect(workspaceLabel('')).toBe('Unrestricted');
  });
});
