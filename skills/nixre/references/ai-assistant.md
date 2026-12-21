# AI assistant — providers, models, usage

The "Nixre Assistant" is an agentic copilot. A **validated provider is required**; there is no offline fallback.

## Activation (two layers)

1. **Server gate** — the operator enables the plugin for the instance.
2. **User toggle** — each user enables it at **Plugins** (`/plugins`). Off by default.

Plugin state, assistant profiles, chat sessions, and passkey vaults are stored server-side in Postgres, so they follow the account across browsers/devices.

## Providers & models

- Add multiple providers (DeepSeek, OpenAI, Anthropic, Ollama, local/custom OpenAI-compatible endpoints). Each is validated against the live provider and its model list fetched automatically.
- In **Plugins → Configure → Edit**, rename an existing provider, change its base URL, or replace its API key. Leave the replacement key blank to retain the stored key. Connection changes are validated before saving; failed validation preserves the existing connection. Enabled models and the default are retained when still available on the updated connection.
- Provider settings use flat sections and divided model lists. Expand **Models** for search and selection; the editor supports saving, retrying after an error, and cancelling without changing the connection.
- Select which models are **enabled for chat** and which provider is **active**. API keys are encrypted server-side and never sent to the browser.
- The **model list picker** has a **search box** and an **all / enabled / disabled** filter, so long lists are easy to navigate.

### Model picking & reasoning

- **Reasoning Level**: none (`magnetar-chat`-type), low/medium/high (`o-series`, `gpt-5`), etc.
- **Interleaved thinking** can be enabled.
- Reasoning arrives under different keys across gateways: `thinking` (Ollama), `reasoning_content` (DeepSeek), `reasoning` (OpenRouter/most), `reasoning_details` (OpenRouter structured), or wrapped in `<think>` tags inside `content`.

> **Known bug (fixed):** some gateways send the same reasoning delta under **two fields in one chunk** (e.g. `reasoning` **and** `reasoning_details`, or `thinking` **and** `reasoning_content`). That made every reasoning token append twice in both the live UI *and* the saved transcript (interleaved "LetLet me solve..."). Fixed in `backend/src/lib/ai.js` (`extractReasoningTexts` now dedupes per source, and a stream-wide flag guards the final-`message` fallback). If you see doubled reasoning, ensure the running `nixre-core` includes this fix.

## Workspace selector

The assistant can work on:
- **Nixre-hosted repos** (cloned on the server), or
- **github.com repos** (via the user's stored GitHub PAT, cloned/mirrored automatically with direct-to-GitHub pushes), or
- an **Unrestricted free-form sandbox** mode.

## Chat modes & tools

- Main agent turns have no spending limit, task token/time budget, round ceiling, or tool-call count cap. Limits saved by earlier versions are ignored. Usage is still recorded. Specialist bounds and individual tool timeouts remain in effect. There is no task controls panel and no chat checkpointing.

- Agent execution runs on the server independently of browser focus. Returning to a tab, reconnecting to the network, or missing 45 seconds of stream activity replaces only the event subscription and reloads a server snapshot; it never resubmits a command.
- A task can be waiting for command/check approval while its run is active. The pending approval is part of the transcript and comes back with the server snapshot.
- Command approvals are streamed into the transcript and persisted with the tool call. The tool switches from a spinner to **Approval needed**, displays the full command with **Approve command / Deny command**, and raises an in-app notification. Background tabs also receive a desktop notification when browser permission is already granted. Approval reads and decisions check conversation ownership without provisioning or fetching the GitHub workspace. Stopping a pending approval is reported as cancellation, not as a user denial.

- Modes: **Ask, Plan, Agent, Debug** (streaming chat), configurable reasoning levels.
- The agent can **read files, search code, show images, run shell commands** in a clone of the target repo, and **search the web** — each gated by a **per-repo access profile**.
- Sits on the dashboard and per-repo. Per-repo access profile is configured at **Plugins → Repository Access Profile** (or `mode='full'` form with a repo path).

## `nixre` CLI inside the sandbox (pre-authenticated)

The sandbox image ships the `nixre` CLI at `/usr/local/bin/nixre`, baked from
`backend/agent-sandbox/nixre.mjs` (a CI-enforced copy of `cli/nixre.mjs`) at
image build time, so it matches the running backend. Agent and Debug mode prompts carry a `<nixre_cli>` block telling the
assistant it is there, already logged in, and what it may not do.

- **Auth:** when a sandbox starts, core mints a second short-lived PAT with
  scope `agent_api` (id `agent-api-<hash>`, next to the git push token
  `agent-sbx-<hash>`) and writes `{url, token}` to `/workspace/.nixre-cli.json`
  (0600, outside the repo checkout). `NIXRE_CONFIG` points there. The URL is
  core on the internal network (`http://nixre-core:3002`).
- **Lifetime:** both tokens use a TTL of idle + 15m, slide while the
  conversation is active, are re-minted if they lapse while the container
  keeps running, and are revoked when the sandbox goes idle or fails a
  policy check.
- **What `agent_api` can do:** it's an allowlist (`agentApiAllowed` in
  `backend/src/lib/auth.js`): `GET /user`, `/user/memberships`, `/users/*`,
  `/activity`, `/avatars/*`, `/deployments/overview`, plus everything under
  `/spaces` and `/repos` (repos, PRs, issues, Actions, deployments, env
  writes, domains).
- **What it cannot do (403):** it's never admin, even for an admin user.
  Blocked routes: `/user/tokens`, `/user/secrets`, emails, SSH keys, profile,
  passkeys, conversations, prefs, `/admin/*`, `/ai/*` (no recursive agents),
  `/internal/*`, reading deployment env values (`.../env/:key/reveal`),
  space membership changes, webhook create/delete, repo deletion, and
  space/repo settings PATCH (visibility). New routes outside `/spaces` and
  `/repos` stay closed until they're added to the allowlist on purpose.
- **Plan mode** also refuses the CLI's mutating verbs (`create`, `set`,
  `run`, `redeploy`, `rollback`, `cancel`, `add`, `verify`, `dns`, `rm`,
  `login`, `logout`).
- **Admin side effect:** because the agent token is never admin, admin-only
  deploy features (e.g. Cloudflare auto-DNS on `deploy domain add`) report
  `manual` when the assistant runs them. Do those yourself in the UI.

## Common API endpoints

`ai/providers`, `ai/providers/:id`, `ai/providers/:id/models`, `ai/profile`, `ai/chat`, `ai/tools`, `ai/jobs/:conversationId/events` (SSE), `.../queue`, `.../stop`, `ai/sandbox/touch`, `ai/github/repos`, `conversations`, `conversations/:id`.

> **NaN-style bug pattern:** the assistant run loop and jobs use SSE; a param-naming mismatch between a route (`:id`) and a helper (`req.params.serviceId`) has caused 500s. When a whole route 500s, compare the route param name to the body/helper that reads it.
