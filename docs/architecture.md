# Architecture

```
Nixre
 ├── ui/                              React + TypeScript + Tailwind SPA
 │    ├── src/lib/api.ts              REST client (nixre-core only)
 │    ├── src/lib/syncApi.ts          account state: prefs, chats, passkeys
 │    ├── src/lib/plugins.ts          plugin registry
 │    ├── src/lib/assistant*          assistant engine + profiles
 │    ├── src/components/, pages/     views and shared components
 │    └── dist/                       build output (gitignored)
 ├── backend/                         nixre-core
 │    ├── src/routes/                 auth, forge, pullreq, deployments, actions,
 │    │                               webhooks, updates, securityScan, agentControls, ...
 │    ├── src/git/                    git CLI wrappers + Smart HTTP
 │    ├── src/lib/                    auth.js (argon2, sessions, PATs), deploy*, actions, updater
 │    └── src/db/migrations/          SQL, applied on boot
 ├── ssh/                             nixre-ssh
 │    ├── nixre-git-shell             per-key ForcedCommand wrapper
 │    └── ssh-authorized-keys         AuthorizedKeysCommand shim
 ├── scripts/                         helpers and the Gitness migration
 ├── docker-compose.yml
 └── Caddyfile
```

## Tests

```bash
npm test                       # repo root: backend + UI
cd backend && npm test         # backend only
cd ui && npm ci && npm test    # UI only (must run from ui/)
```

Backend changes need a rebuild: `docker compose up -d --build nixre-core`. UI changes: `cd ui && npm run build`. Never commit `ui/dist` or `.env`. Full contributor rules: [AGENTS.md](../AGENTS.md).

## API surface

`/api/v1`: `login` `register` `logout` `user` `webauthn/login` `admin/users` `user/publickeys` `user/tokens` `user/memberships` `spaces` `repos` (with `content` `raw` `commits` `branches` `pullreq` `actions` `statuses` `star` `archive` `files` sub-resources) `prefs` `conversations` `passkeys`, plus `/git/{space}/{repo}.git` Smart HTTP.
