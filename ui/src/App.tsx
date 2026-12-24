import React, { useState, useEffect, Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Navbar } from './components/Navbar';
import { CommandPalette } from './components/CommandPalette';
import { Dashboard } from './pages/Dashboard';
import { RepoView } from './pages/RepoView';
import { NewRepo } from './pages/NewRepo';
import { NewSpace } from './pages/NewSpace';
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { api, User } from './lib/api';
import { migrateLegacyLocalStorage } from './lib/syncApi';
import { BrandMark } from './components/BrandMark';
import { UpdateProgressPage } from './components/InstanceUpdates';

const SpaceView = lazy(() => import('./pages/SpaceView').then(m => ({ default: m.SpaceView })));
const Settings = lazy(() => import('./pages/Settings').then(m => ({ default: m.Settings })));
const AdminView = lazy(() => import('./pages/AdminView').then(m => ({ default: m.AdminView })));
const Plugins = lazy(() => import('./pages/Plugins').then(m => ({ default: m.Plugins })));
const AgentWorkspace = lazy(() => import('./pages/AgentWorkspace').then(m => ({ default: m.AgentWorkspace })));


/** The per-repo assistant page was folded into the agent workspace. Old links land there, scoped to the same repo. */
export const AssistantRedirect: React.FC = () => {
  const { space, repo } = useParams<{ space: string; repo: string }>();
  return <Navigate replace to={`/agent?repo=${encodeURIComponent(`${space}/${repo}`)}`} />;
};

export const App: React.FC = () => window.location.pathname === '/update-progress'
  ? <UpdateProgressPage /> : <SessionApp />;

const SessionApp: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.currentUser()
      .then(user => {
        setCurrentUser(user);
        setLoading(false);
        // One-time upload of localStorage-era data to the sync backend.
        migrateLegacyLocalStorage().catch(() => {});
      })
      .catch(() => {
        setCurrentUser(null);
        setLoading(false);
      });
  }, []);

  const handleLogout = async () => {
    await api.logout();
    setCurrentUser(null);
    window.location.href = '/login';
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-surface-base flex flex-col items-center justify-center gap-3">
        <BrandMark size="md" />
        <p className="font-mono text-xs text-txt-tertiary">Initializing Nixre...</p>
      </div>
    );
  }

  return (
    <Router>
      <AppShell currentUser={currentUser} onLogout={handleLogout} setCurrentUser={setCurrentUser} />
    </Router>
  );
};

const AppShell: React.FC<{
  currentUser: User | null;
  onLogout: () => void;
  setCurrentUser: (u: User | null) => void;
}> = ({ currentUser, onLogout, setCurrentUser }) => {
  const location = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Agent workspace is an immersive surface — no site footer, main fills the viewport.
  const immersive = location.pathname === '/agent';

  useEffect(() => {
    const onOpen = () => setPaletteOpen(true);
    window.addEventListener('nixre:open-palette', onOpen);
    return () => window.removeEventListener('nixre:open-palette', onOpen);
  }, []);

  return (
    <div className="min-h-screen bg-surface-base flex flex-col font-sans overflow-x-clip max-w-[100vw]">
      <Navbar
        currentUser={currentUser}
        onLogout={onLogout}
        onOpenSearch={() => setPaletteOpen(true)}
      />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        currentUser={currentUser}
      />

      <main className={immersive ? 'flex-1 min-h-0 min-w-0 overflow-hidden' : 'flex-1 min-w-0 overflow-x-clip'}>
        {/* Without a boundary a single render error anywhere below unmounts the
            whole tree and leaves a blank page. Keyed by pathname so navigating
            away from a broken view resets the boundary instead of staying
            stuck on the error card. */}
        <ErrorBoundary key={location.pathname}>
        <Suspense fallback={<div className="p-8 text-center font-mono text-xs text-txt-tertiary">Loading…</div>}>
        <Routes>
          {/* Guests get the same page as a public explore view: public namespaces and repos only. */}
          <Route path="/" element={<Dashboard user={currentUser} />} />
          <Route path="/new-repo" element={currentUser ? <NewRepo /> : <Navigate to="/login" />} />
          <Route path="/new-space" element={currentUser ? <NewSpace /> : <Navigate to="/login" />} />
          <Route path="/settings" element={currentUser ? <Settings user={currentUser} onUserChange={setCurrentUser} /> : <Navigate to="/login" />} />
          <Route path="/admin" element={currentUser && currentUser.admin ? <AdminView /> : <Navigate to="/" />} />
          <Route path="/plugins" element={currentUser ? <Plugins /> : <Navigate to="/login" />} />
          <Route path="/agent" element={currentUser ? <AgentWorkspace /> : <Navigate to="/login" />} />
          <Route path="/:space/:repo/assistant" element={<AssistantRedirect />} />

          <Route path="/login" element={currentUser ? <Navigate to="/" /> : <Login onLoginSuccess={setCurrentUser} />} />
          <Route path="/register" element={currentUser ? <Navigate to="/" /> : <Register onRegisterSuccess={setCurrentUser} />} />

          <Route path="/:space" element={<SpaceView user={currentUser} />} />
          <Route path="/:space/:repo" element={<RepoView user={currentUser} />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
        </Suspense>
        </ErrorBoundary>
      </main>

      {!immersive && (
        <footer className="border-t border-border-subtle py-4 px-4 sm:px-6 text-center font-mono text-[11px] text-txt-tertiary overflow-x-clip">
          <span className="inline-block max-w-full break-words">Nixre • Sovereign Code Collaboration • <a href="https://nixre.dev" target="_blank" rel="noreferrer" className="hover:text-txt-brand underline">nixre.dev</a></span>
        </footer>
      )}
    </div>
  );
};
