# Getting started

## Install

```bash
git clone https://github.com/Akicou/Nixre.git
cd Nixre
cp .env.example .env
# Fill in .env:
#   openssl rand -hex 32  -> NIXRE_INTERNAL_TOKEN
#   openssl rand -hex 32  -> NIXRE_AI_SECRET
#   POSTGRES_PASSWORD
(cd ui && npm ci && npm run build)
docker compose up -d
```

Open `http://localhost:3000` and register. The first account becomes admin.

- Compose refuses to start without those three values. Core refuses to boot on a published default for the first two, because `/api/v1/internal/*` is reachable through `/api/*`.
- Caddy serves `ui/dist`, which is gitignored. Build it once before the first `up`.
- Registration is **closed** by default and that blocks the first signup too. Set `NIXRE_REGISTRATION_CLOSED=false` in `.env` before first boot, register, then close it again in the admin console.
- Upgrading an existing install? Read [security-upgrade.md](security-upgrade.md) first.

## Services

| Service | Role |
| --- | --- |
| `nixre-web` | Caddy on :3000. Serves the SPA, proxies `/api/*` and `/git/*` to core. |
| `nixre-core` | Backend: API, auth, git Smart HTTP, PR merges, webhooks, deploys. |
| `nixre-ssh` | SSH git transport (keys resolved by core). |
| `nixre-db` | PostgreSQL: metadata only. Git objects live in `./data/repos`. |
| `nixre-agent-sandbox` | Build-only image for the assistant's `run_command`. |
| `nixre-tunnel` | Optional cloudflared: `docker compose --profile tunnels up -d`. |

Postgres sits on the internal `nixre-data` network and only core reaches it. Deployed apps and agent sandboxes run on other networks and cannot open a socket to it.

## Clone

HTTPS needs a token as the password. Account passwords are never accepted for git.

1. Create a token in **Settings → Access Tokens** (`nxp_…`, shown once, expires in 30 days by default).
2. `git clone https://<host>/git/<space>/<repo>.git` and enter any username plus the token, or embed it: `https://<user>:<token>@<host>/git/<space>/<repo>.git`.

`Authentication failed` usually means the token expired. Mint a new one.

SSH has no prompts and no expiry. Add a key in **Settings → SSH Keys**, then:

```bash
git clone ssh://git@<host>:3022/<space>/<repo>.git
```

Behind a Cloudflare Tunnel, see [self-hosting.md](self-hosting.md#ssh-clients).

Stale credentials: Windows Credential Manager → `git:https://<host>`; macOS `git credential-osxkeychain erase`.

## Webhooks

`POST /api/v1/repos/<space>/<repo>/+/webhooks` with `{url, events}`. The secret is returned once.

Deliveries carry `X-Nixre-Event` and `X-Nixre-Signature: sha256=…` (HMAC-SHA256 of the raw body). Up to 5 retries with backoff. History: `GET …/webhooks/<id>/deliveries`.

## Migrate from Gitness

```bash
node scripts/migrate-from-gitness.js http://old-gitness:3000 <admin-token>
```

Spaces and repos migrate with full history. Users re-register with the same uid. PRs and CI do not migrate.
