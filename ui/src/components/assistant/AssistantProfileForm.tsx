import React, { useEffect, useId, useState } from 'react';
import {
  Check,
  Bot,
  Loader2,
  RefreshCw,
  AlertTriangle,
  Zap,
  Plus,
  Trash2,
  Star,
  Search,
  Pencil,
} from 'lucide-react';
import {
  listAiProviders,
  createAiProvider,
  updateAiProvider,
  deleteAiProvider,
  fetchProviderModels,
  isLocalKind,
  LOCAL_MODEL,
  modelLabel,
  type AiProvider,
} from '../../lib/aiApi';
import { PluginConfigForm } from '../PluginConfigForm';
import { getPlugin } from '../../lib/plugins';
import { defaultRepoProfile, getRepoProfile, setRepoProfile, type AssistantRepoProfile } from '../../lib/assistantProfiles';

interface AssistantProfileFormProps {
  mode?: 'full' | 'provider';
  repoPath?: string;
  onClose?: () => void;
}

const PROVIDER_KINDS: { id: string; label: string; hint?: string }[] = [
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'ollama', label: 'Ollama (local)', hint: 'no key needed on localhost' },
  { id: 'custom', label: 'Custom (OpenAI-compatible)', hint: 'base URL required' },
];

const inputCls =
  'w-full px-3 py-2 rounded-md bg-surface-base border border-border-subtle text-txt-primary text-xs font-mono focus:border-brand transition outline-none';

/** Filter the model list by a text query and an enabled/disabled/all status. */
export function filterModels(
  models: string[],
  enabled: string[],
  query: string,
  filter: 'all' | 'enabled' | 'disabled',
): string[] {
  const q = query.trim().toLowerCase();
  return models.filter(m => {
    const on = enabled.includes(m);
    if (filter === 'enabled' && !on) return false;
    if (filter === 'disabled' && on) return false;
    if (q && !m.toLowerCase().includes(q)) return false;
    return true;
  });
}

/**
 * Multi-provider manager: add several AI providers (each validated + model-
 * fetched server-side), pick which models are enabled for chat, and choose
 * the active provider. Keys are encrypted at rest and never returned.
 */
export const AssistantProfileForm: React.FC<AssistantProfileFormProps> = ({
  mode = 'full',
  repoPath,
  onClose,
}) => {
  const [loading, setLoading] = useState(true);
  const keyHelpId = useId();
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Add-provider draft
  const [adding, setAdding] = useState(false);
  const [draftKind, setDraftKind] = useState('deepseek');
  const [draftLabel, setDraftLabel] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [draftKey, setDraftKey] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<AiProvider | null>(null);

  const closeEditor = () => {
    setAdding(false);
    setEditing(null);
    setDraftLabel('');
    setDraftUrl('');
    setDraftKey('');
  };

  const editProvider = (p: AiProvider) => {
    setEditing(p);
    setAdding(true);
    setDraftKind(p.provider);
    setDraftLabel(p.label);
    setDraftUrl(p.baseUrl);
    setDraftKey('');
    setFeedback(null);
  };

  const [repoProfile, setRepoProfileState] = useState<AssistantRepoProfile>(() => defaultRepoProfile());

  // Shared model search and status filter across providers.
  const [modelQuery, setModelQuery] = useState('');
  const [modelFilter, setModelFilter] = useState<'all' | 'enabled' | 'disabled'>('all');

  const reload = async () => {
    try {
      setProviders(await listAiProviders());
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err.message || 'Could not load providers.' });
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await reload();
      if (repoPath) {
        const repo = await getRepoProfile(repoPath).catch(() => undefined);
        if (repo && !cancelled) setRepoProfileState(repo);
      }
    })().finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [repoPath]);

  const handleAdd = async () => {
    setCreating(true);
    setFeedback(null);
    try {
      if (editing) {
        const updated = await updateAiProvider(editing.id, {
          label: draftLabel.trim(),
          ...(draftUrl.trim() !== editing.baseUrl ? { baseUrl: draftUrl.trim() } : {}),
          ...(draftKey.trim() ? { apiKey: draftKey.trim() } : {}),
        });
        setProviders(prev => prev.map(p => p.id === updated.id ? updated : p));
        setFeedback({ kind: 'ok', text: `${updated.label} updated. ${draftKey.trim() ? 'New API key validated and saved.' : 'Existing API key kept.'}` });
        closeEditor();
        return;
      }
      const kind = PROVIDER_KINDS.find(p => p.id === draftKind)!;
      const created = await createAiProvider({
        label: draftLabel.trim() || kind.label,
        provider: draftKind,
        baseUrl: draftUrl.trim() || undefined,
        apiKey: draftKey.trim(),
      });
      setProviders(prev => [...prev, created]);
      setFeedback({
        kind: 'ok',
        text: `${created.label} validated — ${created.models.length} models fetched, first ${created.enabledModels.length} enabled for chat.`,
      });
      closeEditor();
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err.message || 'Saving the provider failed.' });
    } finally {
      setCreating(false);
    }
  };

  const refreshModels = async (p: AiProvider) => {
    setBusyId(p.id);
    try {
      const { models } = await fetchProviderModels(p.id, true);
      setProviders(prev =>
        prev.map(x => (x.id === p.id ? { ...x, models, enabledModels: x.enabledModels.filter(m => models.includes(m)) } : x)),
      );
      setFeedback({ kind: 'ok', text: `${p.label}: ${models.length} models fetched.` });
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err.message || 'Fetching models failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const toggleModel = async (p: AiProvider, model: string) => {
    const enabled = p.enabledModels.includes(model)
      ? p.enabledModels.filter(m => m !== model)
      : [...p.enabledModels, model];
    // Keep a default model whenever possible.
    const defaultModel = enabled.includes(p.defaultModel) ? p.defaultModel : enabled[0] ?? '';
    setBusyId(p.id);
    try {
      const updated = await updateAiProvider(p.id, { enabledModels: enabled, defaultModel });
      setProviders(prev => prev.map(x => x.id === p.id ? updated : x));
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err.message || 'Saving the model selection failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const makeDefault = async (p: AiProvider) => {
    setBusyId(p.id);
    try {
      await updateAiProvider(p.id, { isDefault: true });
      setProviders(prev => prev.map(x => ({ ...x, isDefault: x.id === p.id })));
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err.message || 'Could not set the active provider.' });
    } finally {
      setBusyId(null);
    }
  };

  const removeProvider = async (p: AiProvider) => {
    setBusyId(p.id);
    try {
      await deleteAiProvider(p.id);
      await reload();
      setFeedback({ kind: 'ok', text: `${p.label} removed.` });
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err.message || 'Removing the provider failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const saveRepoProfile = async (next: AssistantRepoProfile = repoProfile) => {
    if (repoPath) await setRepoProfile(repoPath, next).catch(() => {});
  };

  if (loading) {
    return (
      <div role="status" className="py-6 flex items-center justify-center gap-2 text-xs text-txt-tertiary">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading assistant configuration…
      </div>
    );
  }

  return (
    <section className="space-y-6" aria-label="AI providers">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-2">
          <div className="text-txt-brand">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-txt-primary uppercase tracking-wider">Nixre Assistant</h2>
            <p className="text-xs text-txt-secondary mt-0.5">
              Manage connections and models. Edit a provider to change its endpoint or replace its API key.
            </p>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            disabled={creating}
            onClick={onClose}
            className="px-3 py-1.5 rounded text-xs font-medium text-txt-secondary hover:text-txt-primary hover:bg-surface-subtle transition"
          >
            Close
          </button>
        )}
      </div>

      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={`p-3 rounded border text-xs flex items-start gap-2 ${
            feedback.kind === 'ok'
              ? 'bg-feedback-success-bg border-feedback-success-border text-feedback-success-text'
              : 'bg-feedback-error-bg border-feedback-error-border text-feedback-error-text'
          }`}
        >
          {feedback.kind === 'ok' ? <Check className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Provider list */}
      <div className="divide-y divide-border-subtle">
        {providers.length === 0 && !adding && (
          <div className="py-8 text-center">
            <p className="text-xs text-txt-secondary">
              No AI providers yet. Add one — it gets validated against the live provider and its model list is fetched automatically.
            </p>
            <button
              onClick={() => setAdding(true)}
              className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-brand text-white text-xs font-medium hover:bg-brand-hover transition shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              Add provider
            </button>
          </div>
        )}

        {providers.map(p => (
          <section key={p.id} aria-label={p.label} className="py-5 space-y-3">
            {/* Provider header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  onClick={() => makeDefault(p)}
                  aria-label={`Make ${p.label} active`}
                  disabled={creating || busyId !== null}
                  title={p.isDefault ? 'Active provider' : 'Make active'}
                  className={`shrink-0 transition ${p.isDefault ? 'text-brand' : 'text-txt-tertiary hover:text-txt-secondary'}`}
                >
                  <Star className={`w-4 h-4 ${p.isDefault ? 'fill-current' : ''}`} />
                </button>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-txt-primary truncate">
                    {p.label}
                    <span className="ml-2 text-[10px] font-mono uppercase text-txt-tertiary">{p.provider}</span>
                    {p.isDefault && <span className="ml-2 text-[10px] font-mono text-brand">ACTIVE</span>}
                  </div>
                  <div className="text-[10px] text-txt-tertiary font-mono truncate">
                    {p.keyMask ? `key ${p.keyMask}` : 'no key'}
                    {p.validatedAt ? ` · validated ${new Date(p.validatedAt).toLocaleDateString()}` : ' · not validated'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => editProvider(p)}
                  disabled={creating || busyId !== null}
                  aria-label={`Edit ${p.label}`}
                  className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded text-xs text-txt-secondary hover:bg-surface-subtle disabled:opacity-50"
                >
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </button>
                <button
                  onClick={() => refreshModels(p)}
                  disabled={busyId !== null || creating}
                  aria-label={`Refresh models for ${p.label}`}
                  title="Fetch the live model list"
                  className="p-1.5 rounded hover:bg-surface-subtle text-txt-secondary transition disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busyId === p.id ? 'animate-spin' : ''}`} />
                </button>
                <button
                  onClick={() => removeProvider(p)}
                  disabled={creating || adding || busyId !== null}
                  aria-label={`Remove ${p.label}`}
                  title="Remove provider"
                  className="p-1.5 rounded hover:bg-feedback-error-bg text-txt-tertiary hover:text-feedback-error-text transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Model picker */}
            <details className="group" open={providers.length === 1}>
              <summary className="cursor-pointer text-xs text-txt-secondary py-1">Models · {p.enabledModels.length} enabled / {p.models.length} available</summary>
            <div className="py-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-semibold text-txt-tertiary uppercase tracking-wider">
                  Models — enable the ones you want to chat with
                </span>
                <span className="text-[10px] text-txt-tertiary font-mono">
                  {p.enabledModels.length}/{p.models.length} enabled
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <div className="relative flex-1 min-w-[140px]">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-txt-tertiary pointer-events-none" />
                  <input
                    value={modelQuery}
                    aria-label={`Search models for ${p.label}`}
                    onChange={e => setModelQuery(e.target.value)}
                    placeholder="Search models…"
                    className="w-full pl-7 pr-3 py-1.5 text-[11px] font-mono rounded-md bg-surface-base border border-border-subtle text-txt-primary placeholder:text-txt-tertiary focus:border-brand transition outline-none"
                  />
                </div>
                <div className="flex items-center rounded-md border border-border-subtle overflow-hidden text-[10px] font-mono shrink-0">
                  {(['all', 'enabled', 'disabled'] as const).map(f => (
                    <button
                      key={f}
                      onClick={() => setModelFilter(f)}
                      className={`px-2 py-1.5 transition ${modelFilter === f ? 'bg-brand/10 text-brand' : 'text-txt-tertiary hover:text-txt-primary'}`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              {(() => {
                // Local inference servers (llama.cpp, Unsloth, LM Studio…)
                // can serve "whatever is loaded right now" via the sentinel.
                const list = isLocalKind(p.provider)
                  ? [LOCAL_MODEL, ...p.models.filter(m => m !== LOCAL_MODEL)]
                  : p.models;
                const filtered = filterModels(list, p.enabledModels, modelQuery, modelFilter);
                const q = modelQuery.trim().toLowerCase();
                if (filtered.length === 0) {
                  return (
                    <p className="text-[11px] text-txt-tertiary italic">
                      {q || modelFilter !== 'all'
                        ? 'No models match this search/filter.'
                        : 'No models yet — hit the refresh button to fetch them from the provider.'}
                    </p>
                  );
                }
                return (
                  <div className="border border-border-subtle rounded-md divide-y divide-border-subtle max-h-64 overflow-y-auto">
                    {filtered.map(m => {
                      const on = p.enabledModels.includes(m);
                      const isSentinel = m === LOCAL_MODEL;
                      return (
                        <button
                          key={m}
                           onClick={() => toggleModel(p, m)}
                           aria-pressed={on}
                           disabled={creating || busyId !== null}
                          title={
                            isSentinel
                              ? 'Always answers with the model the server currently has loaded — no need to re-pick when you switch models server-side'
                              : m
                          }
                          className={`w-full flex items-center gap-2 text-left text-xs font-mono px-3 py-2 transition ${
                            on
                              ? 'bg-brand/5 text-txt-primary'
                              : 'text-txt-tertiary hover:text-txt-secondary hover:bg-surface-subtle'
                          }`}
                        >
                          <span
                            className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${
                              on ? 'bg-brand border-brand' : 'border-border-mid'
                            }`}
                          >
                            {on && <Check className="w-2.5 h-2.5 text-white" />}
                          </span>
                          <span className="truncate">
                            {isSentinel ? (
                              <>
                                <span className="not-italic font-semibold">{modelLabel(m)}</span>
                                <span className="text-txt-tertiary"> — follow the server</span>
                              </>
                            ) : (
                              m
                            )}
                          </span>
                          {p.defaultModel === m && <span className="ml-auto text-[9px] uppercase text-brand shrink-0">default</span>}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
            </details>
          </section>
        ))}

        {/* Add form */}
        {adding ? (
          <form aria-label={editing ? `Edit ${editing.label}` : 'Add a provider'} onSubmit={e => { e.preventDefault(); if (!creating) void handleAdd(); }} className="py-6 space-y-4">
            <h3 className="text-sm font-semibold text-txt-primary">{editing ? `Edit ${editing.label}` : 'Add a provider'}</h3>
            <fieldset disabled={creating} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1.5">
                <span className="text-[11px] text-txt-secondary">Kind</span>
                <select disabled={!!editing} value={draftKind} onChange={e => setDraftKind(e.target.value)} className={inputCls}>
                  {PROVIDER_KINDS.map(k => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1.5">
                <span className="text-[11px] text-txt-secondary">Name{!editing && ' (optional)'}</span>
                <input autoFocus required={!!editing} value={draftLabel} onChange={e => setDraftLabel(e.target.value)} placeholder="e.g. My DeepSeek" className={inputCls} />
              </label>
              <label className="space-y-1.5">
                <span className="text-[11px] text-txt-secondary">Base URL</span>
                <input type="url" required={draftKind === 'custom'} value={draftUrl} onChange={e => setDraftUrl(e.target.value)} placeholder="Provider default" className={inputCls} />
              </label>
            </div>
            <div className="space-y-1.5">
            <label className="block space-y-1.5">
              <span className="text-[11px] text-txt-secondary">
                {editing ? 'Replace API key' : 'API Key'}
              </span>
              <input
                type="password"
                aria-describedby={keyHelpId}
                value={draftKey}
                onChange={e => setDraftKey(e.target.value)}
                placeholder={editing ? 'Leave blank to keep the current key' : draftKind === 'ollama' ? 'not needed for local Ollama' : 'sk-…'}
                className={inputCls}
                autoComplete="off"
              />
            </label>
              <p id={keyHelpId} className="text-[11px] text-txt-tertiary">{editing ? `Current key: ${editing.keyMask || 'none'}. Leave blank to keep it. ` : ''}New keys are validated before saving and stored encrypted.</p>
            </div>
            <div className="flex items-center gap-2 justify-end">
              <button type="button" onClick={closeEditor} className="px-3 py-1.5 rounded text-xs text-txt-secondary hover:text-txt-primary hover:bg-surface-subtle transition">
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || (!editing && draftKind !== 'ollama' && !draftKey.trim()) || (!!editing && !draftLabel.trim()) || (draftKind === 'custom' && !draftUrl.trim())}
                className="px-4 py-1.5 rounded bg-brand text-white text-xs font-medium hover:bg-brand-hover disabled:opacity-50 transition shadow-sm flex items-center gap-1.5"
              >
                {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                {creating ? 'Saving…' : editing ? 'Save changes' : 'Validate & add'}
              </button>
            </div>
            </fieldset>
          </form>
        ) : (
          providers.length > 0 && (
            <button
              onClick={() => setAdding(true)}
              className="flex items-center gap-1.5 py-4 text-xs font-medium text-brand hover:text-brand-hover transition"
            >
              <Plus className="w-3.5 h-3.5" />
              Add another provider
            </button>
          )
        )}
      </div>

      {/* Per-repo access profile (full mode only) */}
      {mode === 'full' && repoPath && (
        <PluginConfigForm
          title="Repository Access Profile"
          description={`What the assistant may do in ${repoPath}.`}
          fields={getPlugin('nixre-assistant')?.accessFields ?? []}
          initial={repoProfile as unknown as Record<string, string | number | boolean>}
          onSubmit={values => {
            const next = values as unknown as AssistantRepoProfile;
            setRepoProfileState(next);
            void saveRepoProfile(next);
          }}
          onSubmitLabel="Save access profile"
        />
      )}
    </section>
  );
};
