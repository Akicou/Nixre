# `nixre` CLI — the deployment API from a terminal

`cli/nixre.mjs` in this repo is a single-file, zero-dependency Node (≥18) CLI over
the same JSON API described in [deploy-api.md](deploy-api.md). It reads and
writes with a personal access token; nothing needs a browser.

Install — one file, Node 18+ (built-in fetch), no npm, no build. Put it **on
PATH** (e.g. `~/.local/bin` or `/usr/local/bin`) so `nixre` is globally
available from any directory / later session — not in the current directory:

```bash
node --version                                   # must be v18+
mkdir -p ~/.local/bin
curl -fsSL https://nixre.dev/nixre.mjs -o ~/.local/bin/nixre
chmod +x ~/.local/bin/nixre
# make sure ~/.local/bin is on PATH (idempotent; add ~/.zshrc / ~/.profile if used):
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc; export PATH="$HOME/.local/bin:$PATH";; esac
# system-wide alternative: sudo install -m 755 ~/.local/bin/nixre /usr/local/bin/nixre
cd / && nixre --version && nixre --help         # verify from a fresh shell, elsewhere
```

Alternatives: `wget -qO …`; from the repo
`https://raw.githubusercontent.com/Akicou/Nixre/main/cli/nixre.mjs`; copy to any
dir on PATH; no install at all → save to `/tmp/nixre.mjs` and call
`node /tmp/nixre.mjs …`; Windows: `irm https://nixre.dev/nixre.mjs -OutFile
"$env:USERPROFILE\nixre.mjs"` then `node "$env:USERPROFILE\nixre.mjs" …`.

## Authenticate

A personal access token (`nxp_…`) comes from **Settings → Access Tokens** in
the UI (or `POST /api/v1/user/tokens`). Agents should use the non-interactive
form (or env vars) — never hard-code a token in a skill or command history.

```bash
nixre login --url https://git.<your-domain> --token nxp_...   # verified, then saved (0600)
# or: export NIXRE_URL=https://git.<your-domain> NIXRE_TOKEN=nxp_...
nixre whoami
nixre doctor                                  # URL, token, /user, /spaces, overview
nixre config                                  # config path + masked token
```

Plain `nixre login --url …` prompts for the token (hidden input).

| Source (highest first) | URL | Token |
|---|---|---|
| CLI flag | `--url` | `--token` |
| Environment | `NIXRE_URL` | `NIXRE_TOKEN` |
| Config file (`~/.config/nixre/config.json`, 0600; `NIXRE_CONFIG` overrides) | `url` | `token` |

## Inside the Nixre Assistant sandbox

You don't need to install or log in there. The sandbox image has `nixre` on
PATH and core pre-authenticates it with a restricted `agent_api` token
(`NIXRE_CONFIG=/workspace/.nixre-cli.json`). That token is never admin and
can't reveal env values or touch credentials, membership or webhooks. See
`ai-assistant.md`. Inside the sandbox clone, `<space>/<repo>` is inferred
from the push URL.

## Command map (API path → CLI)

| API call | CLI |
|---|---|
| `GET /spaces` | `nixre spaces ls` |
| `GET /spaces/{s}/repos` | `nixre repos ls [--space S]` |
| `POST /repos` | `nixre repo create <space>/<name> [--private] [--description …] [--readme]` |
| `GET /repos/{s}/{r}/+/raw/{path}` | `nixre cat <space>/<repo> <path> [--ref R]` |
| `GET /deployments/overview` | `nixre deploy ls [--space S]` |
| `GET …/services` + `/deployments` + `/domains` | `nixre deploy show <space>/<repo> <service>` |
| `POST …/services` | `nixre deploy create <space>/<repo> <name> --port N [--cpu N] [--memory MB] [--root-dir .] [--dockerfile Dockerfile] [--branch B] [--auto-deploy/--no-auto-deploy] [--health-path /healthz] [--health-timeout MS] [--env K=V]… [--env-file .env] [--deploy]` |
| `PATCH …/services/{id}` | `nixre deploy set <space>/<repo> <service> [--cpu N] [--memory MB] [--port N] [--branch B] [--root-dir D] [--dockerfile F] [--auto-deploy/--no-auto-deploy] [--desired-state running\|stopped] [--health-path P] [--health-timeout MS] [--env K=V]… [--env-file F] [--rm-env K]` |
| `DELETE …/services/{id}` | `nixre deploy rm <space>/<repo> <service> [--yes]` |
| `GET …/deployments/dockerfiles` | `nixre deploy dockerfiles <space>/<repo> [--root-dir D] [--ref R]` |
| `GET …/deployments?limit=N` | `nixre deploy history <space>/<repo> <service> [--limit N]` |
| `POST …/services/{id}/deploy` + SSE `/events` | `nixre deploy run <space>/<repo> <service> [--ref R] [--no-follow]` |
| `GET …/deployments/{dep}/log` / `GET …/logs` / SSE | `nixre deploy logs <space>/<repo> <service> [--deployment latest\|failed\|ID] [--stream build\|runtime\|all] [--tail N] [--follow]` |
| `POST …/deployments/{dep}/redeploy` | `nixre deploy redeploy <space>/<repo> <service> [deployment] [--follow]` |
| `POST …/deployments/{dep}/rollback` | `nixre deploy rollback <space>/<repo> <service> [deployment] [--follow]` |
| `POST …/deployments/{dep}/cancel` | `nixre deploy cancel <space>/<repo> <service> [deployment]` |
| `GET …/services/{id}/events` | `nixre deploy events <space>/<repo> <service>` |
| `GET/PUT/PATCH/DELETE …/env` | `nixre deploy env ls\|get\|set\|rm <space>/<repo> <service> …` |
| `GET/POST …/domains`, `…/verify`, `…/dns`, DELETE | `nixre deploy domain ls\|add\|verify\|dns\|rm <space>/<repo> <service> …` |

`<deployment>` accepts `latest` / `failed` / a numeric id — same as the API.

## Behaviour worth knowing

- **Partial env edits.** `deploy env set K=V --rm-env OLD` sends
  `PATCH …/services/{id} {"env":{"K":"V","OLD":null}}` — it never reads or
  replays other secrets. Values are never listed; `env get … --reveal` prints one.
- **`runtime_options` is a full replace in the API.** `deploy set
  --health-path/--health-timeout` merges them into the service's current
  `runtime_options` before PATCHing.
- **`deploy run` follows to completion.** It opens the service's SSE `/events`
  stream (buffered replay included), prints build lines, resolves on a terminal
  status, and returns exit code `0` for `live`, `2` for `failed`/`cancelled`
  (after printing the failure log tail). `--no-follow` just returns the new
  deployment id.
- **Repo context from git.** Inside a clone whose `origin` is
  `…/git/space/repo.git` or `ssh://git@…/space/repo.git` the `<space>/<repo>`
  argument can be omitted (`nixre deploy show serper`).
- **TLS depth gate.** `deploy domain add` turns `409 TLS_DEPTH_CONFIRMATION`
  into a hint; add `--confirm-tls-depth` to send `confirm: true`.
- **Output.** Colors only on TTY (`NO_COLOR=1` / `--no-color` off); `--json`
  prints the raw API payload for every command.

## Typical flows

```bash
# create + env + deploy + watch, from inside a clone
nixre deploy create Lyan/myapp web --port 3000 --memory 1024 --health-path /healthz \
  --env-file .env --deploy

# redeploy after a push (or rely on auto_deploy)
nixre deploy run Lyan/myapp web

# why did it fail?
nixre deploy logs Lyan/myapp web --deployment failed --stream all --tail 80

# roll back to the previous image without rebuilding
nixre deploy rollback Lyan/myapp web latest --follow

# attach a custom domain (Cloudflare auto-DNS when the instance has a token)
nixre deploy domain add Lyan/myapp web app.example.com --kind tunnel
```
