import { installAgentControlRoutes, ownedControlContext } from './agentControls.js';
import { taskController } from '../lib/agentControl.js';
// AI routes — multi-provider management, per-provider model lists, and a
// streaming chat proxy. Keys never leave the server.
//
// Model flow: each provider row caches the full live model list
// (`model_cache`, refreshed on demand) and the user enables a subset
// (`enabled_models`) that appears in chat pickers. Chat resolves the
// provider that owns the selected model.

import express from 'express';
import {
  PROVIDERS,
  listModels,
  streamChat,
  encryptSecret,
  decryptSecret,
  maskSecret,
  AuthError,
} from '../lib/ai.js';
import { TOOL_SCHEMAS, executeTool, assertWritableAgentPath } from '../lib/agentTools.js';
import { touchSandbox } from '../lib/agentSandbox.js';
import { transcribeAudio } from '../lib/stt.js';
import {
  startJob,
  stopJob,
  enqueue,
  dequeue,
  getOwnedConversation,
  subscribe,
  isJobLive,
} from '../lib/agentJobs.js';
import { listEnvFeedback } from '../lib/envFeedback.js';
import {
  parseWorkspacePath,
  resolveWorkspace,
} from '../lib/workspaces.js';
import { getDecryptedSecret } from '../lib/userSecrets.js';
import { assertPublicUrl } from '../lib/netGuard.js';
import { aiNetworkPolicy } from '../lib/aiNetwork.js';

const MODEL_CACHE_TTL = 10 * 60 * 1000; // 10 minutes
const MAX_MSG = 64_000;
const MAX_IMAGE_URL = 6 * 1024 * 1024; // ~4MB binary as a data URL
const ALLOWED_ROLES = new Set(['user', 'assistant', 'system', 'tool']);

function isAllowedImageUrl(url) {
  if (typeof url !== 'string' || url.length > MAX_IMAGE_URL) return false;
  return /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(url) || /^https?:\/\//i.test(url);
}

function isAllowedContent(content) {
  if (typeof content === 'string') return content.length <= MAX_MSG;
  if (!Array.isArray(content) || content.length === 0 || content.length > 8) return false;
  let chars = 0;
  for (const part of content) {
    if (!part || typeof part !== 'object') return false;
    if (part.type === 'text' && typeof part.text === 'string') {
      chars += part.text.length;
    } else if (part.type === 'image_url' && isAllowedImageUrl(part.image_url?.url)) {
      chars += String(part.image_url.url).length;
    } else {
      return false;
    }
  }
  return chars <= MAX_MSG + MAX_IMAGE_URL * 4;
}

function isAllowedChatMessage(m) {
  if (!m || !ALLOWED_ROLES.has(m.role) || !isAllowedContent(m.content)) return false;
  if (m.role === 'tool' && typeof m.tool_call_id !== 'string') return false;
  return true;
}

function rowToProvider(row) {
  const def = PROVIDERS[row.provider] ?? PROVIDERS.custom;
  const cache = Array.isArray(row.model_cache) ? row.model_cache : [];
  const enabled = Array.isArray(row.enabled_models) ? row.enabled_models : [];
  return {
    id: Number(row.id),
    label: row.label,
    provider: row.provider,
    providerLabel: def.label,
    baseUrl: row.base_url || def.defaultBase || '',
    keyConfigured: Boolean(row.api_key_enc) || def.local === true,
    keyMask: row.key_mask || null,
    validatedAt: row.validated_at == null ? null : Number(row.validated_at),
    defaultModel: row.default_model || '',
    models: cache,           // everything the provider offers (cached)
    enabledModels: enabled,  // the user's picked subset for chat
    isDefault: Boolean(row.is_default),
    created: Number(row.created),
    updated: Number(row.updated),
  };
}

// Sensible first selection for a new provider row: the default model plus
// the first few cached ones, deduped and capped.
function seedEnabled(defaultModel, cache) {
  return [defaultModel, ...(Array.isArray(cache) ? cache : [])]
    .filter(m => typeof m === 'string' && m)
    .filter((m, i, all) => all.indexOf(m) === i)
    .slice(0, 5);
}

async function listRows(pool, uid) {
  const { rows } = await pool.query(
    'SELECT * FROM ai_providers WHERE user_uid = $1 ORDER BY created',
    [uid],
  );
  return rows;
}

// One-time migration from the 007 single-profile table.
async function migrateLegacy(pool, uid) {
  const existing = await pool.query(
    'SELECT count(*)::int AS n FROM ai_providers WHERE user_uid = $1',
    [uid],
  );
  if (existing.rows[0].n > 0) return;

  const { rows } = await pool.query(
    'SELECT * FROM ai_provider_profiles WHERE user_uid = $1',
    [uid],
  );
  const legacy = rows[0];
  if (!legacy || !legacy.api_key_enc) return;

  const def = PROVIDERS[legacy.provider] ?? PROVIDERS.custom;
  const cache = Array.isArray(legacy.model_cache) ? legacy.model_cache : [];
  const enabled = seedEnabled(legacy.model, cache);
  const now = Date.now();
  await pool.query(
    `INSERT INTO ai_providers
       (user_uid, label, provider, base_url, api_key_enc, key_mask, validated_at,
        default_model, model_cache, model_cache_at, enabled_models, is_default, created, updated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,TRUE,$12,$12)`,
    [
      uid,
      def.label || legacy.provider,
      legacy.provider,
      legacy.base_url,
      legacy.api_key_enc,
      legacy.key_mask,
      legacy.validated_at,
      legacy.model,
      JSON.stringify(cache),
      legacy.model_cache_at,
      JSON.stringify(enabled),
      now,
    ],
  );
}

// Resolve the provider row a chat request should use: the one whose enabled/
// default models contain the requested model, or just the active provider when
// no model is given. Returns { row } on success or { error } — a requested
// model that no provider enables must be rejected, not silently executed by
// whatever provider happens to be active.
async function resolveForChat(pool, uid, model) {
  const rows = await listRows(pool, uid);
  if (rows.length === 0) {
    return { error: 'No AI provider configured. Add one in Plugins.' };
  }
  if (!model) return { row: rows.find(r => r.is_default) ?? rows[0] };
  const owner = rows.find(
    r =>
      (Array.isArray(r.enabled_models) && r.enabled_models.includes(model)) ||
      r.default_model === model,
  );
  if (owner) return { row: owner };
  return { error: `'${model}' is not enabled on any AI provider. Enable it under Plugins → Nixre Assistant.` };
}

async function fetchAndCacheModels(pool, row, apiKey) {
  const models = await listModels(row.provider, apiKey, row.base_url);
  await pool.query(
    'UPDATE ai_providers SET model_cache = $2::jsonb, model_cache_at = $3, updated = $4 WHERE id = $1',
    [row.id, JSON.stringify(models), Date.now(), Date.now()],
  );
  return models;
}

export function aiRoutes(pool, authenticate) {
  const api = express.Router();
  const auth = authenticate(true);

  // --- provider CRUD ----------------------------------------------------------

  // GET /ai/providers — all configured providers (no secrets).
  api.get('/ai/providers', auth, async (req, res) => {
    await migrateLegacy(pool, req.auth.user.uid);
    const rows = await listRows(pool, req.auth.user.uid);
    res.json(rows.map(rowToProvider));
  });

  // POST /ai/providers {label, provider, baseUrl?, apiKey, defaultModel?}
  // The key is validated against the live provider before storing; the
  // response carries the fetched model list.
  api.post('/ai/providers', auth, async (req, res) => {
    const uid = req.auth.user.uid;
    const label = String(req.body?.label || '').trim() || (PROVIDERS[String(req.body?.provider)]?.label ?? 'Provider');
    const provider = String(req.body?.provider || 'deepseek');
    const def = PROVIDERS[provider];
    if (!def) {
      res.status(400).json({ message: `Unknown provider '${provider}'` });
      return;
    }
    const baseUrl = String(req.body?.baseUrl || '').trim() || null;
    if (def.needsBaseUrl && !baseUrl) {
      res.status(400).json({ message: 'A base URL is required for custom providers' });
      return;
    }
    // SSRF guard: core fetches this URL on every chat and model request, so it
    // must resolve to a public address. Without it a user can add a "provider"
    // pointed at cloud metadata (169.254.169.254) or at core's docker peers and
    // read the response back through the model list / chat stream.
    if (baseUrl) {
      const urlCheck = await assertPublicUrl(baseUrl, aiNetworkPolicy());
      if (!urlCheck.ok) {
        res.status(400).json({ message: `Provider base URL rejected: ${urlCheck.message}` });
        return;
      }
    }
    const apiKey = String(req.body?.apiKey || '').trim();
    if (!apiKey && def.local !== true) {
      res.status(400).json({ message: 'An API key is required' });
      return;
    }

    const dup = await pool.query(
      'SELECT id FROM ai_providers WHERE user_uid = $1 AND lower(label) = lower($2)',
      [uid, label],
    );
    if (dup.rows.length > 0) {
      res.status(409).json({ message: `A provider named '${label}' already exists` });
      return;
    }

    // Validate + fetch models up front.
    let modelCache = [];
    let validatedAt = null;
    try {
      modelCache = await listModels(provider, apiKey || null, baseUrl);
      validatedAt = Date.now();
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(400).json({ message: `Validation failed: ${err.message}` });
        return;
      }
      res.status(502).json({ message: `Could not reach the provider: ${err.message}` });
      return;
    }

    const now = Date.now();
    const anyRows = await pool.query(
      'SELECT count(*)::int AS n FROM ai_providers WHERE user_uid = $1',
      [uid],
    );
    const isDefault = anyRows.rows[0].n === 0; // first provider becomes active

    const { rows } = await pool.query(
      `INSERT INTO ai_providers
         (user_uid, label, provider, base_url, api_key_enc, key_mask, validated_at,
          default_model, model_cache, model_cache_at, enabled_models, is_default, created, updated)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12,$13,$13) RETURNING *`,
      [
        uid, label, provider, baseUrl,
        apiKey ? encryptSecret(apiKey) : null,
        apiKey ? maskSecret(apiKey) : null,
        validatedAt,
        String(req.body?.defaultModel || modelCache[0] || ''),
        JSON.stringify(modelCache), now,
        JSON.stringify(seedEnabled(req.body?.defaultModel || modelCache[0], modelCache)),
        isDefault, now,
      ],
    );
    res.status(201).json(rowToProvider(rows[0]));
  });

  // PATCH /ai/providers/:id — update label / baseUrl / apiKey (re-validates)
  // / enabledModels / defaultModel / isDefault.
  api.patch('/ai/providers/:id', auth, async (req, res) => {
    const uid = req.auth.user.uid;
    const { rows } = await pool.query(
      'SELECT * FROM ai_providers WHERE id = $1 AND user_uid = $2',
      [Number(req.params.id), uid],
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ message: 'Provider not found' });
      return;
    }

    const label = req.body?.label !== undefined ? String(req.body.label).trim() : row.label;
    const baseUrl = req.body?.baseUrl !== undefined ? String(req.body.baseUrl).trim() || null : row.base_url;
    if (!label || (PROVIDERS[row.provider]?.needsBaseUrl && !baseUrl)) {
      res.status(400).json({ message: !label ? 'A provider name is required' : 'A base URL is required for custom providers' });
      return;
    }
    // Same guard as creation: a provider's endpoint is attacker-controlled and
    // core will fetch it.
    if (req.body?.baseUrl !== undefined && baseUrl) {
      const urlCheck = await assertPublicUrl(baseUrl, aiNetworkPolicy());
      if (!urlCheck.ok) {
        res.status(400).json({ message: `Provider base URL rejected: ${urlCheck.message}` });
        return;
      }
    }
    let enabledModels = Array.isArray(req.body?.enabledModels)
      ? req.body.enabledModels.filter(m => typeof m === 'string')
      : row.enabled_models;
    let defaultModel = req.body?.defaultModel !== undefined ? String(req.body.defaultModel) : row.default_model;
    const apiKey = typeof req.body?.apiKey === 'string' && req.body.apiKey.length > 0
      ? req.body.apiKey.trim()
      : null;

    let apiKeyEnc = row.api_key_enc;
    let keyMask = row.key_mask;
    let validatedAt = row.validated_at;
    let modelCache = row.model_cache;

    const endpointChanged = req.body?.baseUrl !== undefined && baseUrl !== row.base_url;
    let originChanged = false;
    if (endpointChanged) {
      try {
        const oldOrigin = row.base_url ? new URL(row.base_url).origin : null;
        const newOrigin = baseUrl ? new URL(baseUrl).origin : null;
        originChanged = Boolean(oldOrigin && newOrigin && oldOrigin !== newOrigin);
      } catch { originChanged = true; }
    }
    if (originChanged && !apiKey && row.api_key_enc) {
      res.status(400).json({ message: 'Provide a new API key when changing the provider origin' });
      return;
    }
    if (apiKey || endpointChanged) {
      const effectiveKey = apiKey ?? (row.api_key_enc ? decryptSecret(row.api_key_enc) : null);
      try {
        modelCache = await listModels(row.provider, effectiveKey, baseUrl);
        validatedAt = Date.now();
        enabledModels = enabledModels.filter(m => modelCache.includes(m) || (m === 'local-model' && (row.provider === 'custom' || row.provider === 'ollama')));
        if (!enabledModels.includes(defaultModel)) defaultModel = enabledModels[0] || '';
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(400).json({ message: `Validation failed: ${err.message}` });
          return;
        }
        res.status(502).json({ message: `Could not reach the provider: ${err.message}` });
        return;
      }
      if (apiKey) {
        apiKeyEnc = encryptSecret(apiKey);
        keyMask = maskSecret(apiKey);
      }
    }

    // Exactly-one-default invariant.
    const wantDefault = req.body?.isDefault === true;
    if (wantDefault && !row.is_default) {
      await pool.query('UPDATE ai_providers SET is_default = FALSE WHERE user_uid = $1', [uid]);
    }

    const { rows: updated } = await pool.query(
      `UPDATE ai_providers SET
         label = $2, base_url = $3, api_key_enc = $4, key_mask = $5, validated_at = $6,
         default_model = $7, enabled_models = $8::jsonb, is_default = $9, updated = $10,
         model_cache = $11::jsonb, model_cache_at = $12
       WHERE id = $1 RETURNING *`,
      [row.id, label, baseUrl, apiKeyEnc, keyMask, validatedAt, defaultModel,
        JSON.stringify(enabledModels), wantDefault ? true : row.is_default, Date.now(),
        JSON.stringify(modelCache), (apiKey || endpointChanged) ? validatedAt : row.model_cache_at],
    );
    res.json(rowToProvider(updated[0]));
  });

  api.delete('/ai/providers/:id', auth, async (req, res) => {
    const uid = req.auth.user.uid;
    const { rows } = await pool.query(
      'SELECT * FROM ai_providers WHERE id = $1 AND user_uid = $2',
      [Number(req.params.id), uid],
    );
    if (rows.length === 0) {
      res.status(404).json({ message: 'Provider not found' });
      return;
    }
    await pool.query('DELETE FROM ai_providers WHERE id = $1', [rows[0].id]);
    // Promote another provider if the default was deleted.
    if (rows[0].is_default) {
      await pool.query(
        `UPDATE ai_providers SET is_default = TRUE
         WHERE id = (SELECT id FROM ai_providers WHERE user_uid = $1 ORDER BY created LIMIT 1)`,
        [uid],
      );
    }
    res.json({ ok: true });
  });

  // GET /ai/providers/:id/models?refresh=1 — cached or live model list.
  api.get('/ai/providers/:id/models', auth, async (req, res) => {
    const { rows } = await pool.query(
      'SELECT * FROM ai_providers WHERE id = $1 AND user_uid = $2',
      [Number(req.params.id), req.auth.user.uid],
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ message: 'Provider not found' });
      return;
    }
    const fresh = row.model_cache_at && Date.now() - Number(row.model_cache_at) < MODEL_CACHE_TTL;
    if (!req.query.refresh && fresh && Array.isArray(row.model_cache) && row.model_cache.length > 0) {
      res.json({ models: row.model_cache, cached: true });
      return;
    }
    const key = row.api_key_enc ? decryptSecret(row.api_key_enc) : null;
    try {
      const models = await fetchAndCacheModels(pool, row, key);
      res.json({ models, cached: false });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(400).json({ message: err.message });
        return;
      }
      if (Array.isArray(row.model_cache) && row.model_cache.length > 0) {
        res.json({ models: row.model_cache, cached: true, stale: true });
        return;
      }
      res.status(502).json({ message: `Could not reach the provider: ${err.message}` });
    }
  });

  // --- derived profile (compat: pickers read this) ------------------------------

  // GET /ai/profile — the active provider, flattened into the old shape the
  // UI already consumes (models = the enabled subset).
  api.get('/ai/profile', auth, async (req, res) => {
    await migrateLegacy(pool, req.auth.user.uid);
    const rows = await listRows(pool, req.auth.user.uid);
    if (rows.length === 0) {
      res.json({
        provider: '', providerLabel: '', baseUrl: '',
        keyConfigured: false, keyMask: null, validatedAt: null,
        model: '', reasoningLevel: 'none', interleavedReasoning: false,
        models: [], providers: [], updatedAt: 0,
      });
      return;
    }
    const active = rows.find(r => r.is_default) ?? rows[0];
    const p = rowToProvider(active);
    res.json({
      ...p,
      model: p.defaultModel,
      reasoningLevel: p.reasoningLevel || 'medium',
      models: p.enabledModels,
      providers: rows.map(rowToProvider),
    });
  });

  // Legacy single-profile PUT still works: it routes to the active provider
  // (or creates the first one). Kept so older clients don't break.
  api.put('/ai/profile', auth, async (req, res) => {
    const uid = req.auth.user.uid;
    await migrateLegacy(pool, uid);
    const rows = await listRows(pool, uid);
    if (rows.length === 0) {
      // No provider yet — create the first one from the payload (validated
      // up front, same as POST /ai/providers).
      const label = String(req.body?.label || PROVIDERS[String(req.body?.provider)]?.label || 'Provider');
      const provider = String(req.body?.provider || 'deepseek');
      const baseUrl = String(req.body?.baseUrl || '').trim() || null;
      const def = PROVIDERS[provider];
      if (!def || (def.needsBaseUrl && !baseUrl)) {
        res.status(400).json({ message: !def ? 'Unknown provider' : 'A base URL is required for custom providers' });
        return;
      }
      const urlCheck = await assertPublicUrl(baseUrl || def.defaultBase, aiNetworkPolicy());
      if (!urlCheck.ok) {
        res.status(400).json({ message: `Provider base URL rejected: ${urlCheck.message}` });
        return;
      }
      const apiKey = String(req.body?.apiKey || '').trim();
      let modelCache;
      try {
        modelCache = await listModels(provider, apiKey || null, baseUrl);
      } catch (err) {
        res.status(err instanceof AuthError ? 400 : 502).json({
          message: err instanceof AuthError ? `Validation failed: ${err.message}` : `Could not reach the provider: ${err.message}`,
        });
        return;
      }
      const now = Date.now();
      const { rows: created } = await pool.query(
        `INSERT INTO ai_providers
           (user_uid, label, provider, base_url, api_key_enc, key_mask, validated_at,
            default_model, model_cache, model_cache_at, enabled_models, is_default, created, updated)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,TRUE,$12,$12) RETURNING *`,
        [uid, label, provider, baseUrl, apiKey ? encryptSecret(apiKey) : null,
          apiKey ? maskSecret(apiKey) : null, now,
          String(req.body?.model || modelCache[0] || ''),
          JSON.stringify(modelCache), now,
          JSON.stringify(Array.isArray(req.body?.models) && req.body.models.length > 0
            ? req.body.models.filter(m => typeof m === 'string')
            : seedEnabled(req.body?.model || modelCache[0], modelCache)),
          now],
      );
      const p = rowToProvider(created[0]);
      res.json({ ...p, model: p.defaultModel, models: p.enabledModels.length > 0 ? p.enabledModels : p.models, validated: p.validatedAt != null });
      return;
    }
    const target = rows.find(r => r.is_default) ?? rows[0];
    const { rows: updated } = await pool.query(
      `UPDATE ai_providers SET
         default_model = $2, updated = $3,
         enabled_models = COALESCE($4::jsonb, enabled_models)
       WHERE id = $1 RETURNING *`,
      [target.id,
        String(req.body?.model ?? target.default_model),
        Date.now(),
        Array.isArray(req.body?.models) && req.body.models.length > 0 ? JSON.stringify(req.body.models) : null],
    );
    const p = rowToProvider(updated[0]);
    res.json({
      ...p,
      model: p.defaultModel,
      models: p.enabledModels,
      validated: p.validatedAt != null,
    });
  });

  // --- chat (unchanged shape; resolves provider by model) ------------------------

  api.post('/ai/chat', auth, async (req, res) => {
    const uid = req.auth.user.uid;
    await migrateLegacy(pool, uid);
    const model = String(req.body?.model || '');
    const resolved = await resolveForChat(pool, uid, model);
    if (resolved.error) {
      res.status(400).json({ message: resolved.error });
      return;
    }
    const row = resolved.row;
    const key = row.api_key_enc ? decryptSecret(row.api_key_enc) : null;
    const def = PROVIDERS[row.provider];
    if (!key && def?.local !== true) {
      res.status(400).json({ message: 'No API key configured for the assistant provider.' });
      return;
    }
    const messages = Array.isArray(req.body?.messages)
      ? req.body.messages.filter(isAllowedChatMessage).slice(-60)
      : [];
    if (messages.length === 0) {
      res.status(400).json({ message: 'messages required' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = async evt => {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    const wantsTools = req.body?.tools === true;
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    try {
      await streamChat(
        {
          provider: row.provider,
          apiKey: key,
          baseUrl: row.base_url,
          model: model || row.default_model,
          messages,
          reasoningLevel: String(req.body?.reasoningLevel || 'none'),
          tools: wantsTools ? TOOL_SCHEMAS : null,
          signal: controller.signal,
        },
        send,
      );
      await send({ type: 'done' });
    } catch (err) {
      await send({ type: 'error', message: err.message });
    } finally {
      res.off('close', abort);
      res.end();
    }
  });

  // --- agent tool execution ---------------------------------------------------

  // POST /ai/tools {repoPath, tool, args, conversationId?} — runs one assistant
  // tool against the workspace target on disk (Nixre repo, GitHub mirror or a
  // free-form scratch in unrestricted mode). Read-only tools are available to
  // everyone; run_command is on by default and can be turned off in the
  // per-repo access profile. When conversationId is set, run_command uses the
  // Docker sandbox.
  api.post('/ai/tools', auth, async (req, res) => {
    const uid = req.auth.user.uid;
    const repoPath = String(req.body?.repoPath || '');
    const tool = String(req.body?.tool || '');
    const conversationId = String(req.body?.conversationId || '');
    const args = req.body?.args && typeof req.body.args === 'object' ? req.body.args : {};

    const info = parseWorkspacePath(repoPath);
    if (info.kind === 'invalid') {
      res.status(400).json({ message: 'repoPath must be space/repo, github/owner/repo or unrestricted' });
      return;
    }
    const space = info.space;
    const repo = info.repo;

    let workspace = null;
    try {
      // Passes the caller (not just the uid) so workspace resolution can
      // enforce repository visibility — see lib/workspaces.js.
      workspace = await resolveWorkspace(pool, req.auth.user, repoPath);
    } catch (err) {
      res.status(err.status || 400).json({ message: err.message });
      return;
    }

    let permissions = {};
    try {
      const { rows } = await pool.query(
        "SELECT value FROM prefs WHERE user_id = $1 AND key = 'assistant_profiles' LIMIT 1",
        [uid],
      );
      const profiles = rows[0]?.value?.repoProfiles;
      if (profiles && typeof profiles === 'object') permissions = profiles[repoPath] ?? {};
    } catch {
      // prefs unavailable → read-only defaults
    }

    try {
      if (!TOOL_SCHEMAS.some(t => t.name === tool)) throw new Error('Use task controls for this operation');
      if (!conversationId) throw new Error('A conversation is required for agent tools');
      const { context, row } = await ownedControlContext(pool, req.auth.user, conversationId);
      if (row.repo_path !== repoPath) throw new Error('Conversation workspace does not match');
      if (isJobLive(conversationId)) throw new Error('Use the active server-side job for this conversation');
      if (tool === 'write_file') assertWritableAgentPath(args.path, permissions);
      if (tool === 'run_command') throw new Error('Shell commands must run through an agent job with one-time approval');
      const control = taskController(pool, context);
      const output = await control.execute(tool, args, {}, async (name, toolArgs) => {
        const result = await executeTool(name, space, repo, toolArgs, permissions, context);
        return String(result.output ?? '');
      }, async () => { throw new Error('Specialists require a server-side job'); });
      const result = { output };
      res.json(result);
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  });

  // POST /ai/sandbox/touch — reset idle timer while the user is chatting.
  api.post('/ai/sandbox/touch', auth, async (req, res) => {
    const uid = req.auth.user.uid;
    const repoPath = String(req.body?.repoPath || '');
    const conversationId = String(req.body?.conversationId || '');
    if (!repoPath || !conversationId) {
      res.status(400).json({ message: 'repoPath and conversationId required' });
      return;
    }
    if (parseWorkspacePath(repoPath).kind === 'invalid') {
      res.status(400).json({ message: `Invalid workspace target '${repoPath}'` });
      return;
    }
    const info = parseWorkspacePath(repoPath);
    try {
      const workspace = await resolveWorkspace(pool, req.auth.user, repoPath);
      await touchSandbox({
        userId: uid,
        user: { uid, name: req.auth.user.display_name, email: req.auth.user.email },
        conversationId,
        repoPath,
        space: info.space,
        repo: info.repo,
        workspace,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(err.status || 400).json({ message: err.message });
    }
  });

  api.post('/ai/transcribe', auth, async (req, res) => {
    try {
      const result = await transcribeAudio(req.auth.user.uid, {
        audioB64: String(req.body?.audio || ''),
        format: String(req.body?.format || 'webm'),
      });
      res.json(result);
    } catch (err) {
      res.status(err.status || 502).json({ message: err.message || 'Transcription failed' });
    }
  });

  // --- github.com workspace targets ----------------------------------------------

  // GET /ai/github/repos — the authenticated user's repositories on github.com,
  // resolved via their stored PAT (Settings → GitHub). Always responds 200 with
  // an envelope so an invalid PAT never trips the client's global 401 handler:
  //   { configured, valid, repos: [{full_name, private, description, updated_at}], message? }
  api.get('/ai/github/repos', auth, async (req, res) => {
    const uid = req.auth.user.uid;
    const pat = await getDecryptedSecret(uid, 'github').catch(() => null);
    if (!pat) {
      res.json({
        configured: false,
        valid: false,
        repos: [],
        message: 'No GitHub personal access token configured. Add one under Settings → GitHub.',
      });
      return;
    }
    const headers = {
      Authorization: `Bearer ${pat}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Nixre-Agent',
    };
    try {
      const repos = [];
      for (let page = 1; page <= 5; page++) {
        const url = new URL('/user/repos', process.env.GITHUB_API_URL || 'https://api.github.com');
        url.searchParams.set('per_page', '100');
        url.searchParams.set('page', String(page));
        url.searchParams.set('sort', 'updated');
        url.searchParams.set('visibility', 'all');
        url.searchParams.set('affiliation', 'owner,collaborator,organization_member');
        const resp = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
        if (resp.status === 401 || resp.status === 403) {
          res.json({
            configured: true,
            valid: false,
            repos: [],
            message: 'The stored GitHub token was rejected or lacks repo access. Update it in Settings → GitHub.',
          });
          return;
        }
        if (!resp.ok) {
          throw new Error(`GitHub API ${resp.status}`);
        }
        const rows = await resp.json();
        for (const r of Array.isArray(rows) ? rows : []) {
          repos.push({
            full_name: r.full_name,
            private: Boolean(r.private),
            description: typeof r.description === 'string' ? r.description : '',
            updated_at: r.updated_at || '',
          });
        }
        if (!Array.isArray(rows) || rows.length < 100) break;
      }
      res.json({ configured: true, valid: true, repos });
    } catch (err) {
      console.error('[ai] github repo list failed:', err.message);
      res.status(502).json({ message: 'Could not reach github.com to list repositories.' });
    }
  });

  installAgentControlRoutes(api, pool, auth);

  // --- server-side agent jobs ------------------------------------------------

  api.post('/ai/jobs', auth, async (req, res) => {
    try {
      const extra = req.body?.extraContext
        ? typeof req.body.extraContext === 'string'
          ? req.body.extraContext
          : `${req.body.extraContext.label || ''}\n\n${req.body.extraContext.text || ''}`
        : '';
      const result = await startJob(pool, {
        user: req.auth.user,
        conversationId: req.body?.conversationId ? String(req.body.conversationId) : undefined,
        repoPath: String(req.body?.repoPath || ''),
        prompt: String(req.body?.prompt || ''),
        images: Array.isArray(req.body?.images) ? req.body.images : undefined,
        mode: String(req.body?.mode || 'agent'),
        model: String(req.body?.model || ''),
        reasoningLevel: String(req.body?.reasoningLevel || 'none'),
        extraContext: extra.trim(),
        kind: String(req.body?.kind || ''),
        taskSettings: req.body?.taskSettings,
      });
      res.json(result);
    } catch (err) {
      res.status(err.status || 400).json({ message: err.message });
    }
  });

  api.get('/ai/jobs/:conversationId/events', auth, async (req, res) => {
    const conv = await getOwnedConversation(pool, req.auth.user.uid, req.params.conversationId);
    if (!conv) {
      res.status(404).json({ message: 'Conversation not found' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = evt => {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };
    send({ type: 'snapshot', conversation: conv });
    const live = isJobLive(req.params.conversationId);
    if (!live) {
      send({ type: 'status', run_status: conv.run_status === 'running' || conv.run_status === 'stopping' ? 'idle' : (conv.run_status || 'idle') });
      send({ type: 'done' });
      res.end();
      return;
    }
    const close = () => {
      clearInterval(heartbeat);
      unsub();
    };
    const unsub = subscribe(req.params.conversationId, evt => {
      if (res.writableEnded) return;
      send(evt);
      if (evt?.type === 'done') {
        close();
        res.end();
      }
    });
    const heartbeat = setInterval(() => {
      if (res.writableEnded) {
        clearInterval(heartbeat);
        return;
      }
      try {
        send({ type: 'heartbeat' });
      } catch {
        clearInterval(heartbeat);
      }
    }, 15_000);
    req.on('close', close);
    res.on('close', close);
  });

  api.post('/ai/jobs/:conversationId/stop', auth, async (req, res) => {
    try {
      const result = await stopJob(pool, req.auth.user.uid, req.params.conversationId);
      res.json(result);
    } catch (err) {
      res.status(err.status || 400).json({ message: err.message });
    }
  });

  api.post('/ai/jobs/:conversationId/queue', auth, async (req, res) => {
    try {
      const result = await enqueue(pool, req.auth.user.uid, req.params.conversationId, {
        kind: String(req.body?.kind || ''),
        text: String(req.body?.text || ''),
        images: Array.isArray(req.body?.images) ? req.body.images : undefined,
        jobKind: String(req.body?.jobKind || ''),
      });
      res.json(result);
    } catch (err) {
      res.status(err.status || 400).json({ message: err.message });
    }
  });

  api.delete('/ai/jobs/:conversationId/queue/:itemId', auth, async (req, res) => {
    try {
      const result = await dequeue(
        pool,
        req.auth.user.uid,
        req.params.conversationId,
        req.params.itemId,
      );
      res.json(result);
    } catch (err) {
      res.status(err.status || 400).json({ message: err.message });
    }
  });

  api.get('/ai/env-feedback', auth, async (req, res) => {
    try {
      const rows = await listEnvFeedback(pool, {
        userId: req.auth.user.uid,
        admin: Boolean(req.auth.user.admin),
        limit: req.query?.limit,
      });
      res.json({ reports: rows });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  });

  return api;
}
