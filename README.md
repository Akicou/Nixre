# Nixre

A self-hosted Git forge with CI, an AI assistant and a Docker app deployer. Site: [nixre.dev](https://nixre.dev). Live instance: [git.nixre.dev](https://git.nixre.dev), a **personal instance** (registration closed, invited friends only).

Own backend (Node + PostgreSQL), own git storage, own auth (argon2, sessions, passkeys, PATs). No Gitness or other forge underneath.

## Features

- **Git** over HTTPS (token) and SSH (keys), public browsing, stars, ZIP/tar.gz downloads
- **Pull requests** with diffs, merge or squash, required checks
- **Actions**: `.nixre/workflows/*.yml` on push, PR, cron or manual run; throwaway containers, secrets, live logs; `uses: nixre/deploy@v1` ships a service once tests pass
- **Deployments**: any repo directory as a Docker service, blue/green, custom domains
- **Security scan** every 3 hours, files issues for CVEs
- **Assistant** plugin: Ask, Plan, Agent, Debug modes
- **Signed webhooks**, spaces, passkeys, SSH keys, file finder (`t`)

## Quick start

```bash
git clone https://github.com/Akicou/Nixre.git && cd Nixre
cp .env.example .env
# in .env: NIXRE_INTERNAL_TOKEN and NIXRE_AI_SECRET (each: openssl rand -hex 32),
#          POSTGRES_PASSWORD, and NIXRE_REGISTRATION_CLOSED=false for the first signup
(cd ui && npm ci && npm run build)   # Caddy serves ui/dist, which is not committed
docker compose up -d
```

Open `http://localhost:3000` and register. The first account becomes admin. Registration is closed by default, which blocks that first signup too, so set it to `false` first and close it again afterwards (admin console). Details: [getting-started](docs/getting-started.md).

## Docs

| Topic | Doc |
| --- | --- |
| Install, clone, webhooks, migration | [getting-started](docs/getting-started.md) |
| Tunnel or direct exposure | [self-hosting](docs/self-hosting.md) |
| Docker app deploys | [deployments](docs/deployments.md), [runtime](docs/deployments-runtime.md) |
| CI/CD | [actions](docs/actions.md) |
| Assistant and plugins | [plugins](docs/plugins.md), [agent controls](docs/agent-task-controls.md) |
| Security | [scan](docs/security-scan.md), [upgrade](docs/security-upgrade.md) |
| Updates | [instance-updates](docs/instance-updates.md) |
| Code layout, tests, API | [architecture](docs/architecture.md) |
| Contributing (agents and humans) | [AGENTS.md](AGENTS.md) |

## License

MIT © 2026 Nixre Contributors
