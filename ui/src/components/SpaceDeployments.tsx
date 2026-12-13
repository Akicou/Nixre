// SpaceDeployments — Railway-style organization deployments board: one card
// per service (status icon, last deploy "X ago via <trigger>", domains) laid
// out on a dotted canvas, plus a live Activity feed of recent deployments
// across the space.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Check,
  CircleDot,
  Loader2,
  Rocket,
  Square,
  X,
} from 'lucide-react';
import { api, DeployActivityEntry, DeployService } from '../lib/api';

function timeAgo(ts: number): string {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function triggerLabel(trigger: string): string {
  switch (trigger) {
    case 'push': return 'via git push';
    case 'manual': return 'via manual deploy';
    case 'boot': return 'via boot reconcile';
    case 'rollback': return 'via rollback';
    case 'redeploy': return 'via redeploy';
    default: return `via ${trigger}`;
  }
}

// Poll cadence: quick while something is mid-deploy, relaxed otherwise.
const BUSY_POLL_MS = 3_000;
const IDLE_POLL_MS = 15_000;
const isBusy = (svc: DeployService) => ['deploying', 'queued', 'building', 'releasing'].includes(svc.status);

const StatusIcon: React.FC<{ svc: DeployService }> = ({ svc }) => {
  if (svc.alert) return <X className="w-4 h-4 text-red-400 shrink-0" />;
  if (isBusy(svc))
    return <Loader2 className="w-4 h-4 text-amber-400 animate-spin shrink-0" />;
  if (svc.status === 'running' && svc.current?.status === 'live')
    return <Check className="w-4 h-4 text-green-500 shrink-0" />;
  if (svc.status === 'stopped')
    return <Square className="w-3.5 h-3.5 text-txt-tertiary shrink-0" />;
  return <CircleDot className="w-4 h-4 text-txt-tertiary shrink-0" />;
};

const statusLine = (svc: DeployService): { text: string; cls: string } => {
  if (svc.alert) return { text: 'last release failed — serving previous', cls: 'text-red-400' };
  if (isBusy(svc))
    return { text: `Deploying ${svc.current?.ref ? `(${svc.current.ref})` : ''}`.trim(), cls: 'text-amber-400' };
  if (svc.current) {
    return {
      text: `Deployed ${timeAgo(svc.current.finished || svc.current.started)} ${triggerLabel(svc.current.trigger)}`,
      cls: 'text-green-500',
    };
  }
  if (svc.status === 'stopped') return { text: 'Stopped', cls: 'text-txt-tertiary' };
  return { text: 'Not deployed yet', cls: 'text-txt-tertiary' };
};

const activityIcon = (status: string): React.ReactNode => {
  if (status === 'live') return <Check className="w-3.5 h-3.5 text-green-500" />;
  if (status === 'failed') return <X className="w-3.5 h-3.5 text-red-400" />;
  if (['deploying', 'queued', 'building', 'releasing'].includes(status))
    return <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin" />;
  return <CircleDot className="w-3.5 h-3.5 text-txt-tertiary" />;
};

const activityVerb = (status: string): string => {
  switch (status) {
    case 'live': return 'Deployed';
    case 'superseded': return 'Replaced';
    case 'failed': return 'Deploy failed';
    case 'building': return 'Building';
    case 'releasing': return 'Releasing';
    case 'queued': return 'Queued';
    case 'cancelled': return 'Cancelled';
    default: return status;
  }
};

export const SpaceDeployments: React.FC<{ spaceUid: string }> = ({ spaceUid }) => {
  const [board, setBoard] = useState<{ services: DeployService[]; activity: DeployActivityEntry[] } | null>(null);
  const [error, setError] = useState('');
  const hasBoard = useRef(false);

  const load = useCallback(() => {
    api
      .spaceDeployments(spaceUid)
      .then(b => {
        hasBoard.current = true;
        setBoard(b);
        setError('');
      })
      .catch(e => {
        // A failed background refresh keeps the last good board on screen.
        if (!hasBoard.current) setError(e.message || 'Failed to load deployments.');
      });
  }, [spaceUid]);
  useEffect(load, [load]);

  // Live refresh while the board is visible: one polled request for the
  // whole space. This used to open an SSE stream per service and re-open all
  // of them on every board update — the stream's hello frame triggered a
  // reload, which replaced the board, which re-subscribed, forever. Per-service
  // streams also exhaust the browser's ~6 HTTP/1.1 connections per host once a
  // space has a handful of services, stalling the board fetch itself.
  const loaded = board !== null;
  const busy = !!board?.services.some(isBusy);
  useEffect(() => {
    if (!loaded) return;
    const t = setInterval(() => {
      if (document.visibilityState !== 'hidden') load();
    }, busy ? BUSY_POLL_MS : IDLE_POLL_MS);
    return () => clearInterval(t);
  }, [loaded, busy, load]);

  if (error) return <p className="text-sm text-feedback-error-text">{error}</p>;
  if (!board)
    return (
      <div className="py-14 text-center text-txt-tertiary">
        <Loader2 className="w-5 h-5 animate-spin inline-block mr-2" /> Loading deployments…
      </div>
    );

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-6" data-testid="space-deployments-board">
      {/* Canvas: service cards */}
      <div className="rounded-xl border border-border-subtle bg-surface-canvas p-5 min-h-[320px]">
        {board.services.length === 0 ? (
          <div className="h-full min-h-[240px] flex flex-col items-center justify-center gap-2 text-center">
            <Rocket className="w-6 h-6 text-txt-tertiary" />
            <p className="text-sm text-txt-secondary">No deployment services in this space yet.</p>
            <p className="text-xs text-txt-tertiary">Open a repository and enable the Deployments panel to ship Docker apps.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {board.services.map(svc => {
              const line = statusLine(svc);
              const href = `/${spaceUid}/${svc.repo_uid}?deploys=1&svc=${svc.id}`;
              return (
                <Link
                  key={svc.id}
                  to={href}
                  data-testid={`board-card-${svc.name}`}
                  className={`border rounded-lg p-4 space-y-2.5 transition block ${
                    svc.alert
                      ? 'border-red-400/50 bg-red-400/[0.03] hover:bg-red-400/[0.06]'
                      : 'border-border-subtle bg-surface-canvas hover:bg-surface-subtle/40'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <StatusPillDot svc={svc} />
                    <span className="font-semibold text-sm text-txt-primary truncate">{svc.name}</span>
                    <span className="ml-auto text-[10px] font-mono uppercase text-txt-tertiary border border-border-subtle rounded px-1.5 py-0.5 shrink-0">
                      {svc.status}
                    </span>
                  </div>
                  {svc.domains?.length ? (
                    <p
                      className="text-[11px] font-mono text-txt-brand truncate flex items-center gap-1"
                      title={svc.tls_risk_domains?.includes(svc.domains[0]) ? 'TLS likely broken on free Cloudflare plans (multi-level subdomain)' : undefined}
                    >
                      {svc.tls_risk_domains?.includes(svc.domains[0]) && (
                        <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                      )}
                      {svc.domains[0]}
                    </p>
                  ) : null}
                  {/* Attached but unproven domains are parked: say so rather than show a hostname that serves nothing. */}
                  {svc.unverified_domains?.length ? (
                    <p
                      className="text-[10px] text-amber-400 truncate flex items-center gap-1"
                      data-testid="space-unverified-domains"
                      title={`Not routed until ownership is proven: ${svc.unverified_domains.join(', ')}`}
                    >
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      {svc.unverified_domains.length} domain
                      {svc.unverified_domains.length === 1 ? '' : 's'} awaiting verification
                    </p>
                  ) : null}
                  {!svc.domains?.length ? (
                    <p className="text-[11px] font-mono text-txt-tertiary truncate">
                      {svc.repo_uid} · {svc.branch}
                    </p>
                  ) : null}
                  <p className={`text-xs flex items-center gap-1.5 ${line.cls}`}>
                    <StatusIcon svc={svc} />
                    {line.text}
                  </p>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      {/* Activity feed */}
      <aside className="border border-border-subtle rounded-xl bg-surface-canvas overflow-hidden self-start" data-testid="board-activity">
        <div className="px-4 py-3 border-b border-border-subtle flex items-center gap-2">
          <Activity className="w-4 h-4 text-brand" />
          <span className="text-sm font-semibold text-txt-primary">Activity</span>
        </div>
        <ul className="divide-y divide-border-subtle max-h-[560px] overflow-y-auto">
          {board.activity.length === 0 && (
            <li className="px-4 py-6 text-xs text-txt-tertiary text-center">No deployments yet.</li>
          )}
          {board.activity.map(a => (
            <li key={a.id} className="px-4 py-3">
              <p className="text-xs font-medium text-txt-primary truncate">{a.service_name}</p>
              <p className="text-xs text-txt-secondary flex items-center gap-1.5 mt-0.5">
                {activityIcon(a.status)}
                <span>{activityVerb(a.status)}{a.ref ? ` · ${a.ref}` : ''}</span>
              </p>
              <p className="text-[11px] text-txt-tertiary mt-0.5">{timeAgo(a.started)} · {triggerLabel(a.trigger)}</p>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
};

const StatusPillDot: React.FC<{ svc: DeployService }> = ({ svc }) => (
  <span
    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
      svc.alert
        ? 'bg-red-400'
        : svc.current?.status === 'live'
        ? 'bg-green-500'
        : ['deploying', 'queued', 'building', 'releasing'].includes(svc.status)
        ? 'bg-amber-400 animate-pulse'
        : 'bg-txt-tertiary/50'
    }`}
  />
);
